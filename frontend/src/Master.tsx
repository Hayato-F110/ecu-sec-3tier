// マスタ管理の画面（/master。システム管理者だけ）：会社・ECU・対策項目の一覧と登録。App.tsx から呼ばれる。
// 登録の欄は3つの部品に分け、送る・待つ・失敗を出す流れは useRegister に1つだけ書く。変更・削除はない
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import {
  createCompany,
  createEcu,
  createMeasureItem,
  getMaster,
  isHidden,
  type MasterView,
  ReloadError,
} from "./api";
import { ErrorMessage } from "./ErrorMessage";

/** 1つの登録の欄。送っている間は押せない。失敗しても入力は残し、成功したら空にする */
const useRegister = (
  send: () => Promise<unknown>,
  onDone: () => Promise<void>,
  onError: (error: unknown) => void,
  clear: () => void,
  ask?: () => boolean,
) => {
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || (ask !== undefined && !ask())) return;
    setBusy(true);
    onError(null);
    try {
      await send();
      clear();
      await onDone();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };
  return { busy, submit };
};

/** 見出しと入力の欄の組。欄の id は、この部品が作って中身に渡す */
const Field = ({
  label,
  children,
}: {
  label: string;
  children: (id: string) => ReactNode;
}) => {
  // 見出しの文字から作ると空白が入り、HTML の id の決まり（空白を含まない）に反するので、React に作らせる
  const id = useId();
  return (
    <p>
      <label htmlFor={id}>{label}</label> {children(id)}
    </p>
  );
};

type FormProps = {
  token: string;
  onDone: () => Promise<void>;
  onError: (error: unknown) => void;
};

/** 会社の登録。名前だけを送る（種類は API がサプライヤに決める） */
const AddCompany = ({ token, onDone, onError }: FormProps) => {
  const [name, setName] = useState("");
  const { busy, submit } = useRegister(
    () => createCompany(token, { name }),
    onDone,
    onError,
    () => setName(""),
  );
  return (
    <form onSubmit={submit}>
      <h4>会社の登録</h4>
      <Field label="会社の名前">
        {(id) => (
          <input
            id={id}
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <small>
        登録できるのはサプライヤの会社だけ（メーカーの会社は増やせない）
      </small>
      <p>
        <button type="submit" disabled={busy}>
          会社を登録
        </button>
      </p>
    </form>
  );
};

/** ECU の登録。会社は、登録済みのサプライヤから選ぶ */
const AddEcu = ({
  token,
  onDone,
  onError,
  suppliers,
}: FormProps & { suppliers: MasterView["companies"] }) => {
  const [chosen, setChosen] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [partNo, setPartNo] = useState("");
  const [model, setModel] = useState("");
  // 選んだ会社が一覧からなくなったら、最初の会社にする
  const supplierId = suppliers.some((c) => c.id === chosen)
    ? chosen
    : (suppliers[0]?.id ?? null);
  const { busy, submit } = useRegister(
    () =>
      createEcu(token, {
        supplier_id: supplierId ?? 0,
        name,
        part_no: partNo,
        vehicle_model: model,
      }),
    onDone,
    onError,
    () => {
      setName("");
      setPartNo("");
      setModel("");
    },
  );
  // サプライヤが1社もないときは、登録のボタンを押せない
  return (
    <form onSubmit={submit}>
      <h4>ECU の登録</h4>
      <Field label="ECU の会社">
        {(id) => (
          <select
            id={id}
            value={supplierId ?? ""}
            onChange={(e) => setChosen(Number(e.target.value))}
          >
            {suppliers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="ECU の名前">
        {(id) => (
          <input
            id={id}
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <Field label="品番">
        {(id) => (
          <input
            id={id}
            required
            value={partNo}
            onChange={(e) => setPartNo(e.target.value)}
          />
        )}
      </Field>
      <Field label="車種">
        {(id) => (
          <input
            id={id}
            required
            value={model}
            onChange={(e) => setModel(e.target.value)}
          />
        )}
      </Field>
      <p>
        <button type="submit" disabled={busy || supplierId === null}>
          ECU を登録
        </button>
      </p>
    </form>
  );
};

/** 対策項目の登録。取り消せないので、送る前に確かめる */
const AddItem = ({ token, onDone, onError }: FormProps) => {
  const [code, setCode] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [sortOrder, setSortOrder] = useState("");
  const { busy, submit } = useRegister(
    () =>
      createMeasureItem(token, {
        code,
        title,
        description,
        sort_order: Number(sortOrder),
      }),
    onDone,
    onError,
    () => {
      setCode("");
      setTitle("");
      setDescription("");
      setSortOrder("");
    },
    // 取り消し・変更の API はない。登録すると、すべての ECU の次の申請・承認でこの項目が要る
    () =>
      window.confirm(
        `対策項目「${title}」を登録します。登録すると取り消せず、すべての ECU の次の申請・承認で、この項目の入力が必要になります。よいですか`,
      ),
  );
  return (
    <form onSubmit={submit}>
      <h4>対策項目の登録</h4>
      <Field label="対策項目の番号">
        {(id) => (
          <input
            id={id}
            required
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        )}
      </Field>
      <Field label="対策項目の名前">
        {(id) => (
          <input
            id={id}
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        )}
      </Field>
      <Field label="対策項目の説明">
        {(id) => (
          <textarea
            id={id}
            required
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        )}
      </Field>
      <Field label="並びの番号">
        {(id) => (
          <input
            id={id}
            type="number"
            min={0}
            max={100000}
            step={1}
            required
            value={sortOrder}
            onChange={(e) => setSortOrder(e.target.value)}
          />
        )}
      </Field>
      <p>
        <button type="submit" disabled={busy}>
          対策項目を登録
        </button>
      </p>
    </form>
  );
};

/** マスタ管理（システム管理者だけ）。だれが見られるかは API が決める（画面では絞らない） */
export const Master = ({ token }: { token: string }) => {
  const [view, setView] = useState<MasterView | null>(null);
  const [error, setError] = useState<unknown>(null);

  // 見る権限がなくなったら、前に読んだ一覧を残さない
  const fail = useCallback((e: unknown) => {
    if (isHidden(e instanceof ReloadError ? e.reason : e)) setView(null);
    setError(e);
  }, []);

  useEffect(() => {
    let active = true; // ログインした人が変わったとき、前の応答で上書きしない
    getMaster(token).then(
      (v) => active && setView(v),
      (e: unknown) => active && fail(e),
    );
    return () => {
      active = false;
    };
  }, [token, fail]);

  // 重なった読み直しは、最後に始めたものだけを表示する（古い一覧で上書きしない）
  const started = useRef(0);
  const reload = async () => {
    const mine = ++started.current;
    try {
      const latest = await getMaster(token);
      if (mine === started.current) setView(latest);
    } catch (e) {
      if (mine === started.current) throw new ReloadError(e);
    }
  };

  if (view === null)
    return error === null ? <p>読み込み中…</p> : <ErrorMessage error={error} />;

  const forms = {
    token,
    onDone: reload,
    onError: (e: unknown) => (e === null ? setError(null) : fail(e)),
  };
  return (
    <>
      {error !== null && <ErrorMessage error={error} />}
      {/* 会社・ECU・対策項目の順に、今ある一覧と登録の欄を並べる */}
      <h3>会社</h3>
      <table>
        <thead>
          <tr>
            <th>名前</th>
            <th>種類</th>
          </tr>
        </thead>
        <tbody>
          {view.companies.map((c) => (
            <tr key={c.id}>
              <td>{c.name}</td>
              <td>{c.type === "oem" ? "メーカー" : "サプライヤ"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <AddCompany {...forms} />

      <h3>ECU</h3>
      <table>
        <thead>
          <tr>
            <th>会社</th>
            <th>品番</th>
            <th>名前</th>
            <th>車種</th>
          </tr>
        </thead>
        <tbody>
          {view.ecus.map((e) => (
            <tr key={e.id}>
              <td>{e.supplier_name}</td>
              <td>{e.part_no}</td>
              <td>{e.name}</td>
              <td>{e.vehicle_model}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {/* ECU を持てるのはサプライヤだけなので、メーカーの会社は選択肢に出さない */}
      <AddEcu
        {...forms}
        suppliers={view.companies.filter((c) => c.type === "supplier")}
      />

      <h3>対策項目</h3>
      <table>
        <thead>
          <tr>
            <th>並び</th>
            <th>番号</th>
            <th>名前</th>
            <th>説明</th>
          </tr>
        </thead>
        <tbody>
          {view.items.map((i) => (
            <tr key={i.id}>
              <td>{i.sort_order}</td>
              <td>{i.code}</td>
              <td>{i.title}</td>
              <td style={{ whiteSpace: "pre-wrap" }}>{i.description}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <AddItem {...forms} />
    </>
  );
};
