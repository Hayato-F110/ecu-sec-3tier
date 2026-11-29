import { useState } from "react";

import { type ReviewIn, reviewEcu } from "./api";
import { ErrorMessage } from "./ErrorMessage";

/** API と同じ上限（backend/app/schemas.py の EVIDENCE_MAX）。最後の判断は API */
const REASON_MAX = 2000;

/** 未確認の版の、確認完了・修正依頼（確認者だけに出す）。見ている版の番号を送り、記録する版は API が決める */
export const ReviewCell = ({
  token,
  ecuId,
  partNo,
  version,
  onDone,
}: {
  token: string;
  ecuId: number;
  partNo: string;
  version: number;
  onDone: () => void;
}) => {
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const send = async (body: ReviewIn) => {
    setSending(true);
    setError(null);
    try {
      await reviewEcu(token, ecuId, body);
      // 成功したら、押せないまま読み直しを待つ（もう一度押させない）
      onDone();
    } catch (e: unknown) {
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
        onClick={() => void send({ result: "confirmed", version })}
      >
        確認完了
      </button>
      <textarea
        aria-label={`${partNo} の修正依頼の理由`}
        placeholder="修正依頼の理由"
        value={reason}
        maxLength={REASON_MAX}
        rows={2}
        disabled={sending}
        onChange={(e) => setReason(e.target.value)}
      />
      <button
        type="button"
        disabled={sending || reason.trim() === ""}
        onClick={() =>
          void send({ result: "change_requested", version, reason })
        }
      >
        修正依頼
      </button>
      {reason.trim() !== "" && (
        <p>確認完了にするときは、理由を消してください</p>
      )}
      {error !== null && <ErrorMessage error={error} />}
    </div>
  );
};
