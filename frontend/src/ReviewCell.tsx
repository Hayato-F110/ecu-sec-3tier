// マトリクス（Matrix.tsx）の1行の中の、確認完了・修正依頼の操作。メーカーの確認者にだけ出す。
// 修正依頼の理由の書きかけは pendingTexts.ts の置き場に置く（表を読み直しても消えない）
import { useState } from "react";

import { isHidden, type ReviewIn, reviewEcu } from "./api";
import { ErrorMessage } from "./ErrorMessage";
import {
  type PendingTexts,
  type Slot,
  slotKey,
  usePendingTexts,
} from "./pendingTexts";

/** API と同じ上限（backend/app/schemas.py の EVIDENCE_MAX）。最後の判断は API */
const REASON_MAX = 2000;

/** 未確認の版の、確認完了・修正依頼（確認者だけに出す）。見ている版の番号を送り、記録する版は API が決める */
export const ReviewCell = ({
  token,
  ecuId,
  name,
  version,
  store,
  onDone,
  onGone,
}: {
  token: string;
  ecuId: number;
  /** 読み上げの名前（会社名 品番）。品番は会社ごとにしか重ならないため */
  name: string;
  version: number;
  /** 書きかけの理由の置き場（この行が消えても残る） */
  store: PendingTexts;
  onDone: () => void;
  /** 403・404 で断られた（この ECU は見られなくなった） */
  onGone: (error: unknown) => void;
}) => {
  const slot: Slot = { kind: "reason", ecuId, version };
  const reason = usePendingTexts(store).get(slotKey(slot))?.body ?? "";
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const send = async (body: ReviewIn) => {
    setSending(true);
    setError(null);
    try {
      await reviewEcu(token, ecuId, body);
      // 成功したら、押せないまま読み直しを待つ（もう一度押させない）。
      // 読み直しに失敗しても、送れたことは分かるようにする
      if (body.result === "change_requested") store.removeSent(slot, reason);
      setSent(true);
      onDone();
    } catch (e: unknown) {
      // 403 も 404 と同じく「見られなくなった」として扱う（読み直しと同じ）
      if (isHidden(e)) {
        onGone(e);
        return;
      }
      setError(e);
      setSending(false);
    }
  };

  return (
    <div>
      <button
        type="button"
        // 理由を書いたあとの押し間違いを防ぐ（確認は1つの版に1回だけで、取り消せない）
        disabled={sending || reason.trim() !== ""}
        aria-label={`確認完了：${name}`}
        onClick={() => void send({ result: "confirmed", version })}
      >
        確認完了
      </button>
      <textarea
        aria-label={`${name} の修正依頼の理由`}
        placeholder="修正依頼の理由"
        value={reason}
        maxLength={REASON_MAX}
        rows={2}
        disabled={sending}
        onChange={(e) => store.write(slot, e.target.value)}
      />
      <button
        type="button"
        disabled={sending || reason.trim() === ""}
        aria-label={`修正依頼：${name}`}
        onClick={() =>
          void send({ result: "change_requested", version, reason })
        }
      >
        修正依頼
      </button>
      {reason.trim() !== "" && (
        <p>確認完了にするときは、理由を消してください</p>
      )}
      {sent && <p role="status">送りました</p>}
      {error !== null && <ErrorMessage error={error} />}
    </div>
  );
};
