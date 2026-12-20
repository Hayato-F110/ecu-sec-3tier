// ユーザー管理の画面（/users。管理者だけ）：利用者の一覧・追加・役割の変更・無効化・ログインの止めの解除。
// App.tsx から呼ばれる。サプライヤの管理者には自社の人だけ、システム管理者には全社の人が出る（絞るのは API）
import {
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import {
  ApiError,
  createUser,
  isHidden,
  listUsers,
  patchUser,
  ReloadError,
  type Role,
  ROLE_LABELS,
  ROLES_OF,
  unlockLogin,
  type UserRow,
  type UsersView,
} from "./api";
import { ErrorMessage } from "./ErrorMessage";

/** 利用者の追加。どの会社に作れるかは API が決める（サプライヤ管理者の会社は1つだけなので選ばせない） */
const AddUser = ({
  token,
  companies,
  busy,
  setBusy,
  onDone,
  onError,
}: {
  token: string;
  companies: UsersView["companies"];
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onDone: () => Promise<void>;
  onError: (error: unknown) => void;
}) => {
  const [companyId, setCompanyId] = useState(companies[0]?.id);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<Role | null>(null);
  // システム管理者の一覧には、メーカーの会社が入っている
  const chooses = companies.some((c) => c.type === "oem");
  const company = companies.find((c) => c.id === companyId);
  const roles = company === undefined ? [] : ROLES_OF[company.type];
  // 会社を変えて選べなくなった役割は、その会社の最初の役割にする
  const selected = role !== null && roles.includes(role) ? role : roles[0];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (selected === undefined || companyId === undefined || busy) return;
    setBusy(true);
    onError(null);
    try {
      await createUser(token, {
        email: email.trim(), // 貼り付けた前後の空白は、画面では見えない
        password,
        role: selected,
        ...(chooses ? { company_id: companyId } : {}),
      });
      setEmail("");
      await onDone();
    } catch (err) {
      onError(err);
    } finally {
      setPassword(""); // 成功でも失敗でも、パスワードを画面に残さない
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <h3>利用者の追加</h3>
      {/* 会社を選べるのは、ほかの会社にも追加できる人だけ */}
      {chooses && (
        <p>
          <label>
            会社
            <select
              value={companyId}
              onChange={(e) => setCompanyId(Number(e.target.value))}
            >
              {companies.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        </p>
      )}
      <p>
        <label>
          メールアドレス
          <input
            type="text"
            inputMode="email"
            autoComplete="off"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
      </p>
      <p>
        <label>
          初めのパスワード
          <input
            type="password"
            autoComplete="new-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <small>15文字以上。本人に伝え、ログインのあとに変えてもらう</small>
      </p>
      {/* 選んだ会社の種類で使える役割だけを出す */}
      <p>
        <label>
          役割
          <select
            value={selected}
            onChange={(e) => setRole(e.target.value as Role)}
          >
            {roles.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </select>
        </label>
      </p>
      <button type="submit" disabled={busy}>
        追加
      </button>
    </form>
  );
};

/** ユーザー管理。どの利用者が見えるか・操作できるかは API が決める（画面では絞らない） */
export const Users = ({ token }: { token: string }) => {
  const [view, setView] = useState<UsersView | null>(null);
  const [error, setError] = useState<unknown>(null);
  // 追加と表の操作で1つ（重なると、片方の失敗の文をもう片方が消すため）
  const [busy, setBusy] = useState(false);
  // 終わった操作の知らせ（次の操作を始めたら消す）。ログインした人が変わったら出さない
  const [done, setDone] = useState<{ token: string; text: string } | null>(
    null,
  );

  // 見る権限がなくなったら、前に読んだ一覧を残さない。1人への操作の 404（その人がいない）では残す
  const fail = useCallback((e: unknown) => {
    const lost =
      e instanceof ReloadError
        ? isHidden(e.reason)
        : e instanceof ApiError && e.status === 403;
    if (lost) setView(null);
    setError(e);
  }, []);

  const started = useRef(0);
  useEffect(() => {
    let active = true; // ログインした人が変わったとき、前の応答で上書きしない
    started.current += 1; // 前の人の操作のあとの読み直しも捨てる
    listUsers(token).then(
      (v) => active && setView(v),
      (e: unknown) => {
        if (!active) return;
        if (isHidden(e)) setView(null);
        setError(e);
      },
    );
    return () => {
      active = false;
    };
  }, [token, fail]);

  // 読み直しは、最後に始めたものだけを表示する（古い一覧で上書きしない）
  const reload = async () => {
    const mine = ++started.current;
    try {
      const latest = await listUsers(token);
      if (mine === started.current) setView(latest);
    } catch (e) {
      if (mine === started.current) throw new ReloadError(e);
    }
  };

  /** 確かめてから操作し、一覧を読み直す。message は、操作が終わったことの知らせ */
  const run = async (
    question: string,
    operate: () => Promise<unknown>,
    message: string | null = null,
  ) => {
    if (busy || !window.confirm(question)) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await operate();
      await reload();
      if (message !== null) setDone({ token, text: message });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const change = (
    user: UserRow,
    body: Parameters<typeof patchUser>[2],
    what: string,
  ) =>
    run(`${user.email} を${what}。よいですか`, () =>
      patchUser(token, user.id, body),
    );

  const unlock = (user: UserRow) =>
    run(
      `${user.email} のログインの止めを解きます。よいですか`,
      () => unlockLogin(token, user.id),
      `${user.email} のログインの止めを解きました`,
    );

  if (view === null)
    return error === null ? <p>読み込み中…</p> : <ErrorMessage error={error} />;

  // 選べる役割は、会社の種類（メーカー・サプライヤ）で決まる
  const typeOf = new Map(view.companies.map((c) => [c.id, c.type]));
  const rolesOf = (u: UserRow) =>
    ROLES_OF[typeOf.get(u.company_id) ?? "supplier"];
  return (
    <>
      {error !== null && <ErrorMessage error={error} />}
      {done?.token === token && <p role="status">{done.text}</p>}
      <table>
        <thead>
          <tr>
            <th>会社</th>
            <th>メールアドレス</th>
            <th>役割</th>
            <th>状態</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          {view.users.map((u) => (
            <tr key={u.id}>
              <td>{u.company_name}</td>
              <td>{u.email}</td>
              <td>
                {u.is_me ? (
                  ROLE_LABELS[u.role]
                ) : (
                  <select
                    aria-label={`${u.email} の役割`}
                    value={u.role}
                    disabled={busy}
                    onChange={(e) => {
                      const role = e.target.value as Role;
                      void change(
                        u,
                        { role },
                        `${ROLE_LABELS[role]}に変えます`,
                      );
                    }}
                  >
                    {/* 会社の種類と合わない役割は、今の役割として見せるだけ（選べない） */}
                    {!rolesOf(u).includes(u.role) && (
                      <option value={u.role} disabled>
                        {ROLE_LABELS[u.role]}
                      </option>
                    )}
                    {rolesOf(u).map((r) => (
                      <option key={r} value={r}>
                        {ROLE_LABELS[r]}
                      </option>
                    ))}
                  </select>
                )}
              </td>
              <td>
                <span>{u.is_active ? "有効" : "無効"}</span>
                {u.login_locked && <span>・ログイン停止中</span>}
              </td>
              <td>
                {u.is_me ? (
                  "（自分）"
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void change(
                        u,
                        { is_active: !u.is_active },
                        u.is_active ? "無効にします" : "有効にします",
                      )
                    }
                  >
                    {u.is_active ? "無効にする" : "有効にする"}
                  </button>
                )}
                {/* 自分の止めも解ける（止まる前に受け取ったトークンが使える間） */}
                {u.login_locked && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void unlock(u)}
                  >
                    止めを解く
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <AddUser
        token={token}
        companies={view.companies}
        busy={busy}
        setBusy={(b) => {
          if (b) setDone(null);
          setBusy(b);
        }}
        onDone={reload}
        onError={(e) => (e === null ? setError(null) : fail(e))}
      />
    </>
  );
};
