// 監査ログの画面（/audit-logs。システム管理者だけ）：新しい順に出し、「続きを読む」で古いものを足す。
// App.tsx から呼ばれる。操作の日本語の名前は api.ts の auditActionLabel にある
import { useEffect, useState } from "react";

import {
  type AuditLogRow,
  auditActionLabel,
  getAuditLogs,
  isHidden,
} from "./api";
import { ErrorMessage } from "./ErrorMessage";

/** 日時は日本時間で出す（API は時差つきの UTC で返す） */
const toJst = (iso: string) =>
  new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });

const actorOf = (user: AuditLogRow["user"]) =>
  user === null
    ? "（なし）"
    : user.company_name === null
      ? user.email
      : `${user.email}（${user.company_name}）`;

/** 監査ログ（システム管理者だけ。読むだけ）。だれが見られるかは API が決める（画面では絞らない） */
export const AuditLog = ({ token }: { token: string }) => {
  const [rows, setRows] = useState<AuditLogRow[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  // 最初の読み込みをやり直した回数（増やすと読み直す）
  const [attempt, setAttempt] = useState(0);

  // 見る権限がなくなったら、前に読んだ行を残さない
  const fail = (e: unknown) => {
    if (isHidden(e)) {
      setRows(null);
      setNext(null);
    }
    setError(e);
  };

  useEffect(() => {
    let active = true; // ログインした人が変わったとき、前の応答で上書きしない
    getAuditLogs(token).then(
      (page) => {
        if (!active) return;
        setRows(page.items);
        setNext(page.next_before_id);
        setError(null);
      },
      (e: unknown) => {
        if (active) fail(e);
      },
    );
    return () => {
      active = false;
    };
  }, [token, attempt]);

  const retry = () => {
    setError(null);
    setAttempt((n) => n + 1);
  };

  const readMore = async () => {
    // 読んでいる間は、ボタンを押せなくして2回読まない（disabled）
    if (next === null) return;
    setBusy(true);
    try {
      const page = await getAuditLogs(token, next);
      setRows((r) => [...(r ?? []), ...page.items]);
      setNext(page.next_before_id);
      setError(null);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  if (rows === null) {
    if (error === null) return <p>読み込み中…</p>;
    return (
      <>
        <ErrorMessage error={error} />
        {/* 通信の失敗などは読み直せる。見る権限がない（403・404）ときは出さない */}
        {!isHidden(error) && (
          <button type="button" onClick={retry}>
            読み直す
          </button>
        )}
      </>
    );
  }

  return (
    <>
      {error !== null && <ErrorMessage error={error} />}
      {rows.length === 0 ? (
        <p>監査ログはまだありません</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>日時（日本時間）</th>
              <th>した人</th>
              <th>操作</th>
              <th>対象</th>
              <th>IP</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{toJst(r.created_at)}</td>
                <td>{actorOf(r.user)}</td>
                <td>{auditActionLabel(r.action)}</td>
                <td>{r.target}</td>
                <td>{r.ip ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {/* 次のページがある間だけ出す */}
      {next !== null && (
        <button type="button" onClick={readMore} disabled={busy}>
          続きを読む
        </button>
      )}
    </>
  );
};
