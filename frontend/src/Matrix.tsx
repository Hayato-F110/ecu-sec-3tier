import { useEffect, useState } from "react";
import { Link } from "react-router";

import {
  downloadMatrixCsv,
  type EntryStatus,
  getMatrix,
  isHidden,
  type MatrixView,
  REVIEW_LABELS,
  type ReviewStatus,
  STATUS_LABELS,
} from "./api";
import { ErrorMessage } from "./ErrorMessage";
import { ReviewCell } from "./ReviewCell";

/** 一括確認マトリクス（メーカー用）。どの版を見せるか・誰が見られるか・どの行が条件に
 *  当たるかは API が決める（SC3-17。決まりを API の1か所に持つ）。画面は条件を送り、
 *  受け取った行をそのまま並べるだけ */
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
  const [item, setItem] = useState<"" | EntryStatus>("");
  // 増えるたびに読み直す（確認のあと）
  const [reload, setReload] = useState(0);
  // 選択肢のサプライヤ。絞った応答で減らさない（ほかの会社へ切り替えられるように）
  const [suppliers, setSuppliers] = useState<[number, string][]>([]);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<unknown>(null);

  useEffect(() => {
    let active = true; // ログインした人・条件が変わったとき、前の応答で上書きしない
    getMatrix(token, {
      supplierId: supplier,
      reviewStatus: review,
      itemStatus: item,
    }).then(
      (result) => {
        if (!active) return;
        setView(result);
        setError(null);
        setSuppliers((known) => {
          const byId = new Map(known);
          for (const r of result.rows) byId.set(r.supplier_id, r.supplier_name);
          return byId.size === known.length ? known : [...byId];
        });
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
  }, [token, reload, supplier, review, item]);

  // 今の条件の CSV。送っている間は押せない（重ねて送らない）。失敗しても表は残す
  const exportCsv = () => {
    setExporting(true);
    setExportError(null);
    downloadMatrixCsv(token, {
      supplierId: supplier,
      reviewStatus: review,
      itemStatus: item,
    })
      .catch((e: unknown) => setExportError(e))
      .finally(() => setExporting(false));
  };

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

  const rows = view.rows;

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
        <label>
          状態
          <select
            value={item}
            onChange={(e) => setItem(e.target.value as "" | EntryStatus)}
          >
            <option value="">すべて</option>
            {Object.entries(STATUS_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {retry}
        <button type="button" onClick={exportCsv} disabled={exporting}>
          CSV を出力
        </button>
      </div>
      {error !== null && <ErrorMessage error={error} />}
      {exportError !== null && <ErrorMessage error={exportError} />}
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
