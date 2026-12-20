// 画面の入口：どの URL でどの画面を出すかと、ログインした人の情報をここで決める。main.tsx から呼ばれる。
// トークンと書きかけのコメントは、画面を移っても残るようにこの部品が持つ。保存していない入力は、期限切れの
// あとに同じ人がログインし直したときだけ戻す（ほかの画面へ移ったときは戻さない）。
// 開けるかどうかを決めるのは API。ここでするのは、リンクの出し分けと、401 のときにログイン画面へ戻すことだけ
import { useEffect, useRef, useState } from "react";
import {
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from "react-router";

import {
  ADMIN_ROLES,
  AUDIT_ROLES,
  homeOf,
  MASTER_ROLES,
  OEM_ROLES,
  type Session,
  setUnauthorizedHandler,
} from "./api";
import { AssessmentForm, type KeptInput } from "./AssessmentForm";
import { AuditLog } from "./AuditLog";
import { Comments } from "./Comments";
import { EcuList } from "./EcuList";
import { Login } from "./Login";
import { Master } from "./Master";
import { Matrix } from "./Matrix";
import { PasswordForm } from "./PasswordForm";
import { PendingTexts, usePendingTexts, useStore } from "./pendingTexts";
import { Users } from "./Users";

/** 保存していない入力（変えた行と、そのときの版）と、誰の・どの ECU の入力か */
type Draft = KeptInput & { email: string; ecuId: number };

const sameEmail = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** URL の番号。数字でなければ NaN */
const toEcuId = (text: string | undefined) =>
  /^\d{1,18}$/.test(text ?? "") ? Number(text) : NaN;

const isEcuId = (id: number) => Number.isSafeInteger(id) && id >= 1;

/** メーカー用のコメントの画面（/matrix/ecus/3）。入力の画面の API はサプライヤ用なので、別にする。
 * export はテストのためだけ（AssessmentPage と同じ） */
export const OemCommentsPage = ({
  token,
  role,
  pending,
}: {
  token: string;
  role: string;
  /** 書きかけのコメントの置き場 */
  pending?: PendingTexts;
}) => {
  const id = toEcuId(useParams().ecuId);
  return (
    <>
      <p>
        <Link to="/matrix">← 一括確認マトリクスへ</Link>
      </p>
      <h2>コメント</h2>
      {isEcuId(id) ? (
        <Comments
          key={`${token}:${id}`}
          token={token}
          ecuId={id}
          role={role}
          pending={pending}
        />
      ) : (
        <p role="alert">見つかりません</p>
      )}
    </>
  );
};

/** URL の ECU の番号（/ecus/3）を読む。数字でなければ API を呼ばずに「見つかりません」。
 * export はテスト（App.test.tsx の部品のテスト）のためだけ。画面からはログインの確かめを通る App の中でだけ使う */
export const AssessmentPage = ({
  token,
  email = "",
  role = "",
  kept = null,
  onRestored,
  onDraftChange,
  pending,
}: {
  token: string;
  email?: string;
  /** ログインした人の役割（承認フローのボタンの出し分け） */
  role?: string;
  /** 預かっている入力。同じ人・同じ ECU のときだけ入力の部品に渡す */
  kept?: Draft | null;
  onRestored?: () => void;
  onDraftChange?: (draft: Draft | null) => void;
  /** 書きかけのコメントの置き場 */
  pending?: PendingTexts;
}) => {
  const store = useStore(pending);
  const texts = usePendingTexts(store);
  const { ecuId } = useParams();
  const id = toEcuId(ecuId);
  // 承認するたびに増やし、コメントを読み直す
  const [approvals, setApprovals] = useState(0);
  const restore =
    kept !== null && kept.ecuId === id && sameEmail(kept.email, email)
      ? { base: kept.base, revision: kept.revision, rows: kept.rows }
      : undefined;
  return (
    <>
      <p>
        <Link to="/">← 自社 ECU 一覧へ</Link>
      </p>
      <h2>対策状況の入力</h2>
      {isEcuId(id) ? (
        <>
          <AssessmentForm
            key={`${token}:${id}`}
            token={token}
            ecuId={id}
            role={role}
            restore={restore}
            onRestored={onRestored}
            onApproved={() => setApprovals((n) => n + 1)}
            pendingAnswers={[...texts.values()]
              .filter(
                ({ slot, body }) =>
                  slot.kind === "answer" &&
                  slot.ecuId === id &&
                  body.trim() !== "",
              )
              .map(({ slot }) => slot.version)}
            onDraftChange={(input) =>
              onDraftChange?.(
                input === null ? null : { ...input, email, ecuId: id },
              )
            }
          />
          {/* 入力の部品の外に置く（コメントを送っても、保存していない入力は変わらない） */}
          {/* メーカーの人には出さない（入力の画面は 403。コメントは /matrix/ecus/番号 で読む） */}
          {!OEM_ROLES.has(role) && (
            <Comments
              key={`comments:${token}:${id}`}
              token={token}
              ecuId={id}
              role={role}
              refresh={approvals}
              pending={store}
            />
          )}
        </>
      ) : (
        <p role="alert">見つかりません</p>
      )}
    </>
  );
};

export const App = () => {
  // トークンはこの部品の状態（メモリー）だけに置く。sessionStorage・localStorage・Cookie には
  // 書かない（画面に XSS があっても、保存場所から盗まれない。代わりに再読み込みでログインし直す）
  const [session, setSession] = useState<Session | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // 401 でログイン画面に移ったときの元のページと、そのときの人。
  // 同じ人がログインし直したときだけ、そのページへ戻す（別の人に前の人のページを見せない）
  const [returnTo, setReturnTo] = useState<{
    email: string;
    path: string;
  } | null>(null);
  // 入力の画面の、保存していない入力（入力の部品が知らせる）。
  // 401 のときにだけ kept へ写し、同じ人がログインし直したら入力の部品に返す。
  // どちらもメモリーだけに置く（トークンと同じ理由で、ブラウザの保存場所には書かない）
  const liveDraft = useRef<Draft | null>(null);
  const [kept, setKept] = useState<Draft | null>(null);
  // 書きかけのコメントの置き場。401 では残し、同じ人がログインし直したら欄に戻る。
  // ログアウト・別の人のログインでは、置き場ごと作り直す
  const [pending, setPending] = useState(() => new PendingTexts());
  const navigate = useNavigate();
  const location = useLocation();
  const here = useRef(location.pathname);
  const current = useRef<Session | null>(null);
  useEffect(() => {
    here.current = location.pathname;
    current.current = session;
  }, [location.pathname, session]);

  useEffect(() => {
    // API が 401 を返したら（期限切れ・無効になった利用者など）、トークンを捨ててログインし直す。
    // ただし、ログインし直す前の古いトークンで送った要求の 401 なら何もしない
    // （遅れて届いた 401 で、新しくログインした人を追い出さない）
    setUnauthorizedHandler((sentToken) => {
      const now = current.current;
      if (now === null || now.token !== sentToken) return;
      setReturnTo(
        here.current === "/login"
          ? null
          : { email: now.email, path: here.current },
      );
      // 入力の画面が開いていなければ（liveDraft が null）、まだ戻していない同じ人の入力を残す
      // （ログインし直した直後にまた 401 になっても失わない）
      const draft = liveDraft.current;
      setKept((k) =>
        draft !== null && sameEmail(draft.email, now.email)
          ? draft
          : k !== null && sameEmail(k.email, now.email)
            ? k
            : null,
      );
      current.current = null;
      setSession(null);
      setNotice("ログインしてください");
      navigate("/login", { replace: true });
    });
    return () => setUnauthorizedHandler(null);
  }, [navigate]);

  // 画面の移動はしない：ログイン済みの画面で /login を開いている状態になり、下の
  // <Navigate> が移る先（元のページか、役割ごとの最初のページ）へ移す
  const onLogin = (next: Session) => {
    current.current = next;
    // 別の人がログインしたら、前の人の入力を捨てる（あとで前の人が戻っても返さない）
    setKept((k) => (k !== null && sameEmail(k.email, next.email) ? k : null));
    setPending((p) =>
      sameEmail(p.email, next.email) ? p : new PendingTexts(next.email),
    );
    setSession(next);
    setNotice(null);
  };

  const logout = () => {
    current.current = null;
    setSession(null);
    setNotice(null);
    setReturnTo(null);
    setKept(null);
    setPending(new PendingTexts());
    navigate("/login", { replace: true });
  };

  if (session === null)
    return (
      <>
        <header>
          <h1>ECU セキュリティ対策状況</h1>
        </header>
        <main>
          <Routes>
            <Route
              path="/login"
              element={<Login onLogin={onLogin} notice={notice} />}
            />
            {/* 未ログインでは、どのページもログイン画面へ（API を呼ばない） */}
            <Route path="*" element={<Navigate to="/login" replace />} />
          </Routes>
        </main>
      </>
    );

  const { token, email } = session;
  const sameUser = returnTo !== null && sameEmail(returnTo.email, email);
  const afterLogin = sameUser ? returnTo.path : homeOf(session.role);

  return (
    <>
      {/* 役割で出し分けるのはリンクだけ。開けるかどうかは API が決める */}
      <header>
        <h1>ECU セキュリティ対策状況</h1>
        <p>ログイン中：{email}</p>
        <nav>
          <Link to="/">自社 ECU 一覧</Link>
          {" ｜ "}
          <Link to="/matrix">一括確認マトリクス</Link>
          {" ｜ "}
          {ADMIN_ROLES.has(session.role) && (
            <>
              <Link to="/users">ユーザー管理</Link>
              {" ｜ "}
            </>
          )}
          {MASTER_ROLES.has(session.role) && (
            <>
              <Link to="/master">マスタ管理</Link>
              {" ｜ "}
            </>
          )}
          {AUDIT_ROLES.has(session.role) && (
            <>
              <Link to="/audit-logs">監査ログ</Link>
              {" ｜ "}
            </>
          )}
          <Link to="/password">パスワードの変更</Link>
          {" ｜ "}
          <button type="button" onClick={logout}>
            ログアウト
          </button>
        </nav>
      </header>
      <main>
        <Routes>
          {/* サプライヤ用：ECU の一覧と、対策状況の入力 */}
          <Route
            path="/"
            element={
              <>
                <h2>自社 ECU 一覧</h2>
                {/* ログインした人が変わったら部品を作り直す（前の人の表・絞り込みを残さない） */}
                <EcuList key={token} token={token} />
              </>
            }
          />
          <Route
            path="/ecus/:ecuId"
            element={
              <AssessmentPage
                token={token}
                email={email}
                role={session.role}
                kept={kept}
                onRestored={() => setKept(null)}
                onDraftChange={(draft) => {
                  liveDraft.current = draft;
                }}
                pending={pending}
              />
            }
          />
          {/* メーカー用：一括確認マトリクスと、そこから開くコメント */}
          <Route
            path="/matrix"
            element={
              <>
                <h2>一括確認マトリクス</h2>
                <Matrix
                  key={token}
                  token={token}
                  role={session.role}
                  pending={pending}
                />
              </>
            }
          />
          <Route
            path="/matrix/ecus/:ecuId"
            element={
              <OemCommentsPage
                token={token}
                role={session.role}
                pending={pending}
              />
            }
          />
          <Route
            path="/users"
            element={
              <>
                <h2>ユーザー管理</h2>
                {/* 管理者でない人が直接開いても、API が 403 を返し、中身は出ない */}
                <Users key={token} token={token} />
              </>
            }
          />
          <Route
            path="/master"
            element={
              <>
                <h2>マスタ管理</h2>
                {/* システム管理者でない人が直接開いても、API が 403 を返し、中身は出ない */}
                <Master key={token} token={token} />
              </>
            }
          />
          <Route
            path="/audit-logs"
            element={
              <>
                <h2>監査ログ</h2>
                {/* システム管理者でない人が直接開いても、API が 403 を返し、中身は出ない */}
                <AuditLog key={token} token={token} />
              </>
            }
          />
          <Route
            path="/password"
            element={
              <>
                <h2>パスワードの変更</h2>
                <PasswordForm key={token} token={token} />
              </>
            }
          />
          {/* ログイン済みで /login を開いたら、同じ人の 401 の前のページ、なければ役割ごとの最初のページへ */}
          <Route path="/login" element={<Navigate to={afterLogin} replace />} />
          <Route path="*" element={<p role="alert">見つかりません</p>} />
        </Routes>
      </main>
    </>
  );
};
