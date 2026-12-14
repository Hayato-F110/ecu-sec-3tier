import {
  type PendingText,
  type PendingTexts,
  type Slot,
  slotKey,
  usePendingTexts,
} from "./pendingTexts";

const LABELS: Record<Slot["kind"], string> = {
  question: "質問",
  answer: "回答",
  reason: "修正依頼の理由",
};

/** もう送れない書きかけの文（SC3-62 の D4）。別の版に間違えて送らないように欄には入れず、
 *  写せるように読むだけで出す。どの文を出すかは、呼ぶ側が isLeft で決める */
export const LeftTexts = ({
  store,
  latest,
  isLeft,
}: {
  store: PendingTexts;
  /** 最新の承認済みの版 */
  latest: number;
  isLeft: (text: PendingText) => boolean;
}) => {
  const texts = usePendingTexts(store);
  return [...texts.values()]
    .filter((t) => t.body.trim() !== "" && isLeft(t))
    .map(({ slot, body }) => {
      const name = `版 ${slot.version} の${LABELS[slot.kind]}`;
      return (
        <div key={slotKey(slot)}>
          <p>
            {slot.version === latest
              ? `送れなくなった文（${name}）`
              : `前の版に書きかけた文（${name}）`}
          </p>
          <p className="comment-body">{body}</p>
          <button
            type="button"
            aria-label={`消す：${name}`}
            onClick={() => store.write(slot, "")}
          >
            消す
          </button>
        </div>
      );
    });
};
