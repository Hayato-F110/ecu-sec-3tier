// 2つの版の差分の表。承認者が承認の前に見る（AssessmentForm.tsx）ときと、
// メーカーが最新の版と1つ前の版を比べる（Comments.tsx）ときに使う
import { useEffect, useState } from "react";

import { type EntryOut, getVersion, STATUS_LABELS } from "./api";
import { ErrorMessage } from "./ErrorMessage";

const textOf = (value: string | null) => value ?? "（なし）";
const statusOf = (status: EntryOut["status"]) =>
  status === null ? "（なし）" : STATUS_LABELS[status];

type Content = Pick<EntryOut, "status" | "evidence" | "planned_date">;

/** 「前」の版になかった項目の中身 */
const NO_ENTRY: Content = { status: null, evidence: null, planned_date: null };

const DiffRow = ({
  before,
  after,
}: {
  before: Content | undefined;
  after: EntryOut;
}) => {
  const b = before ?? NO_ENTRY;
  // 対応予定日も承認する中身（予定日だけの変更も見落とさない）
  const changed =
    b.status !== after.status ||
    b.evidence !== after.evidence ||
    b.planned_date !== after.planned_date;
  return (
    <tr>
      <th scope="row">{after.title}</th>
      <td>{statusOf(b.status)}</td>
      <td>{statusOf(after.status)}</td>
      <td className="comment-body">{textOf(b.evidence)}</td>
      <td className="comment-body">{textOf(after.evidence)}</td>
      <td>{textOf(b.planned_date)}</td>
      <td>{textOf(after.planned_date)}</td>
      <td>{changed ? <strong>変更あり</strong> : ""}</td>
    </tr>
  );
};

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
}) => (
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
      {after.map((a) => (
        <DiffRow
          key={a.item_id}
          before={before.find((e) => e.item_id === a.item_id)}
          after={a}
        />
      ))}
    </tbody>
  </table>
);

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
