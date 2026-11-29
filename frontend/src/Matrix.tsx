import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";

import {
  getMatrix,
  isHidden,
  type MatrixView,
  REVIEW_LABELS,
  type ReviewStatus,
  STATUS_LABELS,
} from "./api";
import { ErrorMessage } from "./ErrorMessage";
import { ReviewCell } from "./ReviewCell";

/** 一括確認マトリクス（メーカー用）。どの版を見せるか・誰が見られるかは API が決める。
 *  画面は受け取った行を、サプライヤ・確認状況で絞って並べるだけ */
export const Matrix = ({
  token,
  role = "",
}: {
  token: string;
  /** ログインした人の役割。確認のボタンを出し分けるだけで、できるかどうかは API が決める */
  role?: string;
}) => {
  const [view, setView] = useState<MatrixView | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [supplier, setSupplier] = useState(""); // "" は「すべて」
  const [review, setReview] = useState<"" | ReviewStatus>("");
  // 増えるたびに読み直す（確認のあと）
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true; // ログインした人が変わったとき、前の応答で上書きしない
    getMatrix(token).then(
      (result) => {
        if (!active) return;
        setView(result);
        setError(null);
      },
      (e: unknown) => {
        if (!active) return;
        // 一時的な失敗では、前に読んだ表と書きかけの理由を残す
        if (isHidden(e)) setView(null);
        setError(e);
      },
    );
    return () => {
      active = false;
    };
  }, [token, reload]);

  // 選択肢のサプライヤは、応答の行から作る（重ねない）
  const suppliers = useMemo(() => {
    const byId = new Map<number, string>();
    for (const r of view?.rows ?? []) byId.set(r.supplier_id, r.supplier_name);
    return [...byId];
  }, [view]);

  // 失敗したときも読み直せるようにする（ブラウザの再読み込みはログアウトになるため）
  const retry = (
    <button type="button" onClick={() => setReload((n) => n + 1)}>
      最新の表を表示
    </button>
  );
  if (view === null && error !== null)
    return (
      <>
        {retry}
        <ErrorMessage error={error} />
      </>
    );
  if (view === null) return <p>読み込み中…</p>;

  // 確認状況で絞ると、承認済みの版がない行（確認状況が空）はどれにも当たらない
  const rows = view.rows.filter(
    (r) =>
      (supplier === "" || String(r.supplier_id) === supplier) &&
      (review === "" || r.review_status === review),
  );

  return (
    <>
      <div className="filters">
        <label>
          サプライヤ
          <select
            value={supplier}
            onChange={(e) => setSupplier(e.target.value)}
          >
            <option value="">すべて</option>
            {suppliers.map(([id, name]) => (
              <option key={id} value={String(id)}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          確認状況
          <select
            value={review}
            onChange={(e) => setReview(e.target.value as "" | ReviewStatus)}
          >
            <option value="">すべて</option>
            {Object.entries(REVIEW_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {retry}
      </div>
      {error !== null && <ErrorMessage error={error} />}
      {rows.length === 0 ? (
        <p>該当なし</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>サプライヤ</th>
              <th>品番</th>
              <th>ECU</th>
              <th>車種</th>
              <th>承認済みの版</th>
              <th>確認状況</th>
              <th>確認とコメント</th>
              {view.items.map((item) => (
                <th key={item.id}>{item.title}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.ecu_id}>
                <td>{r.supplier_name}</td>
                <td>{r.part_no}</td>
                <td>{r.ecu_name}</td>
                <td>{r.vehicle_model}</td>
                {r.version === null ? (
                  <td colSpan={3 + r.cells.length}>承認済みの版なし</td>
                ) : (
                  <>
                    <td>{`版 ${r.version}`}</td>
                    <td>
                      {r.review_status === null
                        ? ""
                        : (REVIEW_LABELS[r.review_status] ?? r.review_status)}
                    </td>
                    <td>
                      <Link to={`/matrix/ecus/${r.ecu_id}`}>
                        {r.unread_count > 0
                          ? `コメント（未読 ${r.unread_count}）`
                          : "コメント"}
                      </Link>
                      {role === "reviewer" &&
                        r.review_status === "unreviewed" && (
                          // 版が変わったら作り直す（前の版に書いた理由を、新しい版に送らない）
                          <ReviewCell
                            key={`${r.ecu_id}:${r.version}`}
                            token={token}
                            ecuId={r.ecu_id}
                            partNo={r.part_no}
                            version={r.version}
                            onDone={() => setReload((n) => n + 1)}
                          />
                        )}
                    </td>
                    {r.cells.map((c) => (
                      <td key={c.item_id}>
                        {c.status === null
                          ? "未入力"
                          : (STATUS_LABELS[c.status] ?? c.status)}
                      </td>
                    ))}
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
};
