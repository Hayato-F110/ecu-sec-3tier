// ECU のコメントの部品：質問・回答・修正依頼の一覧と、書く欄。App.tsx から呼ばれ、サプライヤは入力の画面の下、
// メーカーは /matrix/ecus/番号 で使う。書きかけの文は pendingTexts.ts の置き場に置き、画面を移っても失わない。
// もう送れない書きかけは、LeftTexts.tsx が読むだけの文で出す
import { type ReactNode, useEffect, useState } from "react";

import {
  addComment,
  COMMENT_LABELS,
  type CommentIn,
  type CommentOut,
  type CommentsView,
  getComments,
  isHidden,
  markRead,
  OEM_ROLES,
} from "./api";
import { ErrorMessage } from "./ErrorMessage";
import { LeftTexts } from "./LeftTexts";
import {
  type PendingTexts,
  type Slot,
  slotKey,
  usePendingTexts,
  useStore,
} from "./pendingTexts";
import { VersionDiff } from "./VersionDiff";

/** API と同じ上限（backend/app/schemas.py の EVIDENCE_MAX）。最後の判断は API */
const BODY_MAX = 2000;

const allOf = (view: CommentsView): CommentOut[] =>
  view.threads.flatMap((t) => [t, ...t.answers]);

/** 1件のコメント。本文は文字のまま出す（HTML として読まない）。target は質問の対象 */
const Item = ({
  comment,
  target,
}: {
  comment: CommentOut;
  target?: string;
}) => (
  <div>
    <p>
      {COMMENT_LABELS[comment.kind] ?? comment.kind}（{comment.company_name}、
      {new Date(comment.created_at).toLocaleString("ja-JP")}）
      {comment.unread && <strong>未読</strong>}
    </p>
    {target !== undefined && <p>{`対象：${target}`}</p>}
    <p className="comment-body">{comment.body}</p>
  </div>
);

const WHOLE_ECU = "ECU 全体";

/** 読み上げの名前に足す、質問の先頭20文字（改行は空白にする） */
const headOf = (body: string) =>
  [...body.replace(/\s+/g, " ").trim()].slice(0, 20).join("");

/** 書く欄。送れたら空に戻し、送れなかったら書いた文を残す。items があれば、質問の対象を選べる。
 *  書いた文は置き場（store）に置く。この部品が消えても、同じ slot の欄を出せば戻る */
const Writer = ({
  store,
  slot,
  label,
  button,
  about,
  items,
  onSend,
}: {
  store: PendingTexts;
  slot: Slot;
  label: string;
  button: string;
  /** 同じ名前の欄が並ぶとき、読み上げソフトで区別するために足す名前 */
  about?: string;
  items?: CommentsView["items"];
  onSend: (body: string, itemId: number | null) => Promise<void>;
}) => {
  // item の "" は ECU 全体
  const { body, item } = usePendingTexts(store).get(slotKey(slot)) ?? {
    body: "",
    item: "",
  };
  const [sending, setSending] = useState(false);
  // 送れたことは、あとの読み直しの結果とは別に知らせる（送れたか分からず、2回送らないように）
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const write = (nextBody: string, nextItem: string) => {
    setSent(false);
    store.write(slot, nextBody, nextItem);
  };

  // 失敗したら文を残す。成功のときも、送った文のままのときだけ消す
  const send = async () => {
    setSending(true);
    setError(null);
    try {
      await onSend(body, item === "" ? null : Number(item));
      store.removeSent(slot, body);
      setSent(true);
    } catch (e: unknown) {
      setError(e);
    } finally {
      setSending(false);
    }
  };

  return (
    <div>
      {/* 質問のときだけ、対象（ECU 全体か、対策項目の1つ）を選ぶ */}
      {items !== undefined && (
        <select
          aria-label={`${label}の対象`}
          value={item}
          disabled={sending}
          onChange={(e) => write(body, e.target.value)}
        >
          <option value="">{WHOLE_ECU}</option>
          {items.map((i) => (
            <option key={i.id} value={String(i.id)}>
              {i.title}
            </option>
          ))}
        </select>
      )}
      <label>
        {label}
        <textarea
          aria-label={about && `${label}：${about}`}
          value={body}
          maxLength={BODY_MAX}
          rows={2}
          disabled={sending}
          onChange={(e) => write(e.target.value, item)}
        />
      </label>
      <button
        type="button"
        aria-label={about && `${button}：${about}`}
        disabled={sending || body.trim() === ""}
        onClick={() => void send()}
      >
        {button}
      </button>
      {sent && <p role="status">送りました</p>}
      {error !== null && <ErrorMessage error={error} />}
    </div>
  );
};

/** 承認済みの版の番号と、最新・1つ前の番号。version は出ている応答の版 */
const versionsOf = (view: CommentsView, version: number) => {
  const approved = view.approved_versions ?? [];
  return {
    approved,
    latest: approved.length === 0 ? version : Math.max(...approved),
    previous: approved.length < 2 ? null : approved[approved.length - 2]!,
  };
};

/** 読む版を選ぶ欄。最新を選んだら undefined を渡す */
const VersionSelect = ({
  approved,
  version,
  latest,
  onSelect,
}: {
  approved: number[];
  version: number;
  latest: number;
  onSelect: (version: number | undefined) => void;
}) => (
  <label>
    版
    <select
      aria-label="版"
      value={String(version)}
      onChange={(e) => {
        const n = Number(e.target.value);
        onSelect(n === latest ? undefined : n);
      }}
    >
      {approved.map((n) => (
        <option key={n} value={String(n)}>
          {n === latest ? `版 ${n}（最新）` : `版 ${n}`}
        </option>
      ))}
    </select>
  </label>
);

/** 読み終えた1つの版のコメントと、書く欄 */
const VersionComments = ({
  token,
  ecuId,
  role,
  store,
  view,
  version,
  old,
  ecu,
  retry,
  onSelect,
  send,
}: {
  token: string;
  ecuId: number;
  role: string;
  store: PendingTexts;
  view: CommentsView;
  version: number;
  /** 前の版。読むだけ（書く欄を出さない） */
  old: boolean;
  /** どの ECU のコメントか */
  ecu: ReactNode;
  /** 読み直すボタンと、失敗の理由 */
  retry: ReactNode;
  onSelect: (version: number | undefined) => void;
  send: (comment: CommentIn) => Promise<void>;
}) => {
  const { items } = view;
  // 書けるのは最新の承認済みの版だけなので、ほかの版の書きかけは欄に入れない
  const { approved, latest, previous } = versionsOf(view, version);
  const targetOf = (c: CommentOut) => {
    if (c.kind !== "question") return undefined;
    if (c.item_id === null) return WHOLE_ECU;
    return items.find((i) => i.id === c.item_id)?.title ?? "不明な対策項目";
  };

  const questions = view.threads.filter((t) => t.kind === "question");

  return (
    <section>
      <h3>{`版 ${version} のコメント`}</h3>
      {ecu}
      {approved.length > 1 && (
        <VersionSelect
          approved={approved}
          version={version}
          latest={latest}
          onSelect={onSelect}
        />
      )}
      {old && <p>前の版は読むだけです（コメントは最新の版に書きます）</p>}
      {/* メーカーには、最新の版と1つ前の版の差分も出す */}
      {OEM_ROLES.has(role) && previous !== null && (
        <VersionDiff
          token={token}
          ecuId={ecuId}
          before={previous}
          after={latest}
          caption={`版 ${previous} と版 ${latest} の差分`}
        />
      )}
      {retry}
      {view.threads.length === 0 && <p>コメントはありません</p>}
      <ul>
        {view.threads.map((t) => (
          <li key={t.id}>
            <Item comment={t} target={targetOf(t)} />
            <ul>
              {t.answers.map((a) => (
                <li key={a.id}>
                  <Item comment={a} />
                </li>
              ))}
            </ul>
            {!old && role === "approver" && t.kind === "question" && (
              <Writer
                store={store}
                slot={{ kind: "answer", ecuId, version, questionId: t.id }}
                label="回答"
                button="回答する"
                about={`質問${questions.indexOf(t) + 1}「${headOf(t.body)}」`}
                onSend={(body) =>
                  send({ kind: "answer", parent_id: t.id, body })
                }
              />
            )}
          </li>
        ))}
      </ul>
      {!old && role === "reviewer" && (
        // 版が変わったら作り直す（前の版について書いた質問を、新しい版に送らない）
        <Writer
          key={version}
          store={store}
          slot={{ kind: "question", ecuId, version }}
          label="質問"
          button="質問する"
          items={items}
          onSend={(body, itemId) =>
            send({
              kind: "question",
              version,
              body,
              ...(itemId === null ? {} : { item_id: itemId }),
            })
          }
        />
      )}
      <LeftTexts
        store={store}
        latest={latest}
        isLeft={({ slot }) =>
          slot.ecuId === ecuId &&
          slot.kind !== "reason" &&
          slot.version !== latest
        }
      />
    </section>
  );
};

/** ECU のコメント（質問・回答・修正依頼）。サプライヤとメーカーの両方が使う。
 *  どの ECU を見せるか・だれが書けるかは API が決める。画面は欄を出し分けるだけ。
 *  人・ECU が変わったら、呼ぶ側が key を変えて作り直す（前のコメントを残さない） */
export const Comments = ({
  token,
  ecuId,
  role,
  refresh = 0,
  pending,
}: {
  token: string;
  ecuId: number;
  role: string;
  /** 上の部品が増やすと読み直す（同じ画面で版を承認したときなど） */
  refresh?: number;
  /** 書きかけの置き場。上の部品が持つ（この部品が消えても残る） */
  pending?: PendingTexts;
}) => {
  const store = useStore(pending);
  const [view, setView] = useState<CommentsView | null>(null);
  const [error, setError] = useState<unknown>(null);
  // 増えるたびに読み直す
  const [reload, setReload] = useState(0);
  // 選んだ前の承認済みの版。undefined は最新の版（書けるのは最新の版だけ）
  const [selected, setSelected] = useState<number | undefined>(undefined);
  // 画面に出ている応答を読んだときの選び方（undefined は最新）。読むだけかどうかはこれで決める
  // （切り替えの読み込みが遅い・失敗したとき、出ている版と食い違わないように）
  const [shown, setShown] = useState<number | undefined>(undefined);

  useEffect(() => {
    let active = true; // 人・ECU・版が変わったとき、前の応答で上書きしない
    getComments(token, ecuId, selected).then(
      (result) => {
        if (!active) return;
        setView(result);
        setShown(selected);
        setError(null);
        const all = allOf(result);
        // 画面に出した一番大きい番号までを既読にする（見たあとに届いたものは未読のまま）。
        // 失敗しても、読むことの妨げにしない（未読の印が残るだけ）。
        // 前の版では既読を作らない（未読は最新の版だけ）
        if (selected === undefined && all.some((c) => c.unread))
          markRead(token, ecuId, Math.max(...all.map((c) => c.id))).catch(
            () => undefined,
          );
      },
      (e: unknown) => {
        if (!active) return;
        // 一時的な失敗では、前に読んだ内容と書きかけを残す
        if (isHidden(e)) setView(null);
        setError(e);
      },
    );
    return () => {
      active = false;
    };
  }, [token, ecuId, reload, refresh, selected]);

  // どの場合も、失敗の理由と読み直すボタンを出す（ブラウザの再読み込みはログアウトになるため）
  const retry = (
    <>
      <button
        type="button"
        onClick={() => {
          // 名前のとおり最新の版を読む（前の版を選んでいても）
          setSelected(undefined);
          setReload((n) => n + 1);
        }}
      >
        最新のコメントを表示
      </button>
      {error !== null && <ErrorMessage error={error} />}
    </>
  );
  if (view === null && error !== null) return retry;
  if (view === null) return <p>コメントを読み込み中…</p>;
  // どの ECU のコメントか（マトリクスの行を間違えて開いても気づけるように）
  const ecu = <p>{`${view.ecu_name}（${view.part_no}）`}</p>;
  if (view.version === null)
    return (
      <section>
        {ecu}
        <p>承認済みの版がないため、コメントはありません</p>
        {retry}
      </section>
    );

  const send = async (comment: CommentIn) => {
    try {
      await addComment(token, ecuId, comment);
    } catch (e: unknown) {
      // 見られなくなった ECU の内容を画面に残さない（読み直しの 403・404 と同じ）
      if (isHidden(e)) {
        setView(null);
        setError(e);
      }
      throw e;
    }
    setReload((n) => n + 1);
  };

  return (
    <VersionComments
      token={token}
      ecuId={ecuId}
      role={role}
      store={store}
      view={view}
      version={view.version}
      // 選んだ版ではなく、出ている応答の選び方で決める
      old={shown !== undefined}
      ecu={ecu}
      retry={retry}
      onSelect={setSelected}
      send={send}
    />
  );
};
