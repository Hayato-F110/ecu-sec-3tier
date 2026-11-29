import { useEffect, useState } from "react";

import {
  addComment,
  COMMENT_LABELS,
  type CommentIn,
  type CommentOut,
  type CommentsView,
  getComments,
  markRead,
} from "./api";
import { ErrorMessage } from "./ErrorMessage";

/** API と同じ上限（backend/app/schemas.py の EVIDENCE_MAX）。最後の判断は API */
const BODY_MAX = 2000;

const allOf = (view: CommentsView): CommentOut[] =>
  view.threads.flatMap((t) => [t, ...t.answers]);

/** 1件のコメント。本文は文字のまま出す（HTML として読まない） */
const Item = ({ comment }: { comment: CommentOut }) => (
  <div>
    <p>
      {COMMENT_LABELS[comment.kind] ?? comment.kind}（{comment.company_name}、
      {new Date(comment.created_at).toLocaleString("ja-JP")}）
      {comment.unread && <strong>未読</strong>}
    </p>
    <p className="comment-body">{comment.body}</p>
  </div>
);

/** 書く欄。送れたら空に戻し、送れなかったら書いた文を残す */
const Writer = ({
  label,
  button,
  onSend,
}: {
  label: string;
  button: string;
  onSend: (body: string) => Promise<void>;
}) => {
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const send = async () => {
    setSending(true);
    setError(null);
    try {
      await onSend(body);
      setBody("");
    } catch (e: unknown) {
      setError(e);
    } finally {
      setSending(false);
    }
  };

  return (
    <div>
      <label>
        {label}
        <textarea
          value={body}
          maxLength={BODY_MAX}
          rows={2}
          disabled={sending}
          onChange={(e) => setBody(e.target.value)}
        />
      </label>
      <button
        type="button"
        disabled={sending || body.trim() === ""}
        onClick={() => void send()}
      >
        {button}
      </button>
      {error !== null && <ErrorMessage error={error} />}
    </div>
  );
};

/** ECU のコメント（質問・回答・修正依頼）。サプライヤとメーカーの両方が使う。
 *  どの ECU を見せるか・だれが書けるかは API が決める。画面は欄を出し分けるだけ。
 *  人・ECU が変わったら、呼ぶ側が key を変えて作り直す（前のコメントを残さない） */
export const Comments = ({
  token,
  ecuId,
  role,
}: {
  token: string;
  ecuId: number;
  role: string;
}) => {
  const [view, setView] = useState<CommentsView | null>(null);
  const [error, setError] = useState<unknown>(null);
  // 増えるたびに読み直す
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true; // 人・ECU が変わったとき、前の応答で上書きしない
    getComments(token, ecuId).then(
      (result) => {
        if (!active) return;
        setView(result);
        setError(null);
        const all = allOf(result);
        // 画面に出した一番大きい番号までを既読にする（見たあとに届いたものは未読のまま）。
        // 失敗しても、読むことの妨げにしない（未読の印が残るだけ）
        if (all.some((c) => c.unread))
          markRead(token, ecuId, Math.max(...all.map((c) => c.id))).catch(
            () => undefined,
          );
      },
      (e: unknown) => {
        if (!active) return;
        setView(null);
        setError(e);
      },
    );
    return () => {
      active = false;
    };
  }, [token, ecuId, reload]);

  if (error !== null) return <ErrorMessage error={error} />;
  if (view === null) return <p>コメントを読み込み中…</p>;
  if (view.version === null)
    return <p>承認済みの版がないため、コメントはありません</p>;
  const { version } = view;

  const send = async (comment: CommentIn) => {
    await addComment(token, ecuId, comment);
    setReload((n) => n + 1);
  };

  return (
    <section>
      <h3>{`版 ${version} のコメント`}</h3>
      {view.threads.length === 0 && <p>コメントはありません</p>}
      <ul>
        {view.threads.map((t) => (
          <li key={t.id}>
            <Item comment={t} />
            <ul>
              {t.answers.map((a) => (
                <li key={a.id}>
                  <Item comment={a} />
                </li>
              ))}
            </ul>
            {role === "approver" && t.kind === "question" && (
              <Writer
                label="回答"
                button="回答する"
                onSend={(body) =>
                  send({ kind: "answer", parent_id: t.id, body })
                }
              />
            )}
          </li>
        ))}
      </ul>
      {role === "reviewer" && (
        <Writer
          label="質問"
          button="質問する"
          onSend={(body) => send({ kind: "question", version, body })}
        />
      )}
    </section>
  );
};
