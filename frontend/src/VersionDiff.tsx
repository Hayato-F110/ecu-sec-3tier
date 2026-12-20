// 2つの版の差分の表。承認者が承認の前に見る（AssessmentForm.tsx）ときと、
// メーカーが最新の版と1つ前の版を比べる（Comments.tsx）ときに使う
import { useEffect, useState } from "react";

import { type EntryOut, getVersion, STATUS_LABELS } from "./api";
import { ErrorMessage } from "./ErrorMessage";

/** 2つの版の、対策項目ごとの状態と根拠の文を並べる。差分は画面で作る
 *  （2つの版の中身を比べるだけで、決まりがないため）。
 *  行は「後」の版の項目の並び。「前」の版になかった項目は（なし） */
const DiffTable = ({
  caption,
  before,
  after,
}: {
  caption: string;
  before: EntryOut[];
  after: EntryOut[];
}) => {
  const text = (value: string | null) => value ?? "（なし）";
  const status = (e: EntryOut | undefined) =>
    e?.status == null ? "（なし）" : STATUS_LABELS[e.status];
  return (
    <table>
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th>対策項目</th>
          <th>前の状態</th>
          <th>今の状態</th>
          <th>前の根拠</th>
          <th>今の根拠</th>
          <th>前の予定日</th>
          <th>今の予定日</th>
          <th>変更</th>
        </tr>
      </thead>
      <tbody>
        {after.map((a) => {
          const b = before.find((e) => e.item_id === a.item_id);
          // 対応予定日も承認する中身（予定日だけの変更も見落とさない）
          const changed =
            (b?.status ?? null) !== a.status ||
            (b?.evidence ?? null) !== a.evidence ||
            (b?.planned_date ?? null) !== a.planned_date;
          return (
            <tr key={a.item_id}>
              <th scope="row">{a.title}</th>
              <td>{status(b)}</td>
              <td>{status(a)}</td>
              <td className="comment-body">{text(b?.evidence ?? null)}</td>
              <td className="comment-body">{text(a.evidence)}</td>
              <td>{text(b?.planned_date ?? null)}</td>
              <td>{text(a.planned_date)}</td>
              <td>{changed ? <strong>変更あり</strong> : ""}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
};

type Side = number | EntryOut[];

/** 版 before（承認済みの版の番号）と after（番号か、手元にある中身）の差分。
 *  before が null なら初めての承認。読めなければ理由を出すだけで、ほかの操作は妨げない */
export const VersionDiff = ({
  token,
  ecuId,
  before,
  after,
  caption,
}: {
  token: string;
  ecuId: number;
  before: number | null;
  after: Side;
  caption: string;
}) => {
  const [loaded, setLoaded] = useState<{
    key: string;
    before: EntryOut[];
    after: EntryOut[];
  } | null>(null);
  const [failed, setFailed] = useState<{ key: string; error: unknown } | null>(
    null,
  );
  // 増えるたびに読み直す（失敗のあとの「読み直す」）
  const [reload, setReload] = useState(0);
  const afterKey = typeof after === "number" ? String(after) : "local";
  const key = `${token}:${ecuId}:${before}:${afterKey}:${reload}`;

  useEffect(() => {
    if (before === null) return;
    let active = true; // 人・ECU・版が変わったとき、前の応答で上書きしない
    const read = (side: Side) =>
      typeof side === "number"
        ? getVersion(token, ecuId, side).then((v) => v.entries)
        : Promise.resolve(side);
    Promise.all([read(before), read(after)]).then(
      ([b, a]) => {
        if (!active) return;
        setLoaded({ key, before: b, after: a });
        setFailed(null);
      },
      (error: unknown) => {
        if (active) setFailed({ key, error });
      },
    );
    return () => {
      active = false;
    };
    // after が中身のときは、同じ版のあいだは読み直さない（key に入れた番号だけを見る）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (before === null)
    return <p>初めての承認です（前の承認済みの版はありません）</p>;
  if (failed !== null && failed.key === key)
    return (
      <div>
        <p>前の承認済みの版を読めませんでした</p>
        <ErrorMessage error={failed.error} />
        <button type="button" onClick={() => setReload((n) => n + 1)}>
          読み直す
        </button>
      </div>
    );
  if (loaded === null || loaded.key !== key) return <p>差分を読み込み中…</p>;
  return (
    <DiffTable caption={caption} before={loaded.before} after={loaded.after} />
  );
};
