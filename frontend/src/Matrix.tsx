// 一括確認マトリクスの画面（/matrix。メーカー用）：全サプライヤの承認済みの版を、行が ECU・列が対策項目の表で見る。
// App.tsx から呼ばれる。絞り込み・CSV の出力もここ。行の中の確認の操作は ReviewCell.tsx、
// 送れなくなった書きかけの理由は LeftTexts.tsx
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
import { LeftTexts } from "./LeftTexts";
import { type PendingTexts, useStore } from "./pendingTexts";
import { ReviewCell } from "./ReviewCell";

/** 一括確認マトリクス（メーカー用）。どの版を見せるか・誰が見られるか・どの行が条件に
 *  当たるかは API が決める（決まりを API の1か所に持つ）。画面は条件を送り、
 *  受け取った行をそのまま並べるだけ */
export const Matrix = ({
  token,
  role = "",
  pending,
}: {
  token: string;
  /** ログインした人の役割。確認のボタンを出し分けるだけで、できるかどうかは API が決める */
  role?: string;
  /** 書きかけの理由の置き場。上の部品が持つ（絞り込み・ページの移動・期限切れでも残る） */
  pending?: PendingTexts;
}) => {
  const store = useStore(pending);
  const [supplier, setSupplier] = useState(""); // "" は「すべて」
  const [review, setReview] = useState<"" | ReviewStatus>("");
  const [item, setItem] = useState<"" | EntryStatus>("");
  // 読んだ表と失敗は、どのログイン・条件のものかと一緒に持つ。今の条件と違う表は出さない
  // （条件を変えた取り直しの間や失敗のときに、前の条件の行を新しい条件の下に出さない）
  const key = JSON.stringify([token, supplier, review, item]);
  const [loaded, setLoaded] = useState<{
    key: string;
    view: MatrixView;
  } | null>(null);
  const [failed, setFailed] = useState<{ key: string; error: unknown } | null>(
    null,
  );
  // 増えるたびに読み直す（確認のあと）
  const [reload, setReload] = useState(0);
  // 選択肢のサプライヤ。絞った応答で減らさない（ほかの会社へ切り替えられるように）。
  // ログインが変わったら作り直す（前の人の応答から作った選択肢を使わない）
  const [suppliers, setSuppliers] = useState<{
    token: string;
    list: [number, string][];
  }>({ token, list: [] });
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<unknown>(null);
  // 確認が 404 で断られた理由。その行は消えるので、表の上に出す
  const [goneError, setGoneError] = useState<unknown>(null);

  useEffect(() => {
    let active = true; // ログインした人・条件が変わったとき、前の応答で上書きしない
    getMatrix(token, {
      supplierId: supplier,
      reviewStatus: review,
      itemStatus: item,
    }).then(
      (result) => {
        if (!active) return;
        setLoaded({ key, view: result });
        setFailed(null);
        setSuppliers((known) => {
          const byId = new Map(known.token === token ? known.list : []);
          for (const r of result.rows) byId.set(r.supplier_id, r.supplier_name);
          return known.token === token && byId.size === known.list.length
            ? known
            : { token, list: [...byId] };
        });
      },
      (e: unknown) => {
        if (!active) return;
        // 同じ条件の一時的な失敗では、前に読んだ表と書きかけの理由を残す。
        // 403・404 で消すのは、同じ条件の表だけ（ほかの条件の表は、今の条件の下にもともと出さない。
        // 全部消すと条件の欄も消え、ほかの条件に戻せない）
        if (isHidden(e)) setLoaded((prev) => (prev?.key === key ? null : prev));
        setFailed({ key, error: e });
      },
    );
    return () => {
      active = false;
    };
  }, [token, reload, supplier, review, item, key]);

  const view = loaded?.view ?? null;
  const fresh = loaded?.key === key; // 表が今のログイン・条件のものか
  const error = failed?.key === key ? failed.error : null;
  const supplierList = suppliers.token === token ? suppliers.list : [];
  // 条件を変えたら、前の CSV の失敗の表示を消す
  const changeFilter = (apply: () => void) => {
    setExportError(null);
    setGoneError(null);
    apply();
  };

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

  // 読み直す。前の 404 の理由は消す
  const refresh = () => {
    setGoneError(null);
    setReload((n) => n + 1);
  };
  // 見られなくなった ECU の行を先に消してから読み直す（読み直しに失敗しても、行を残さない）
  const onGone = (ecuId: number, e: unknown) => {
    refresh();
    setGoneError(e);
    setLoaded(
      (prev) =>
        prev && {
          ...prev,
          view: {
            ...prev.view,
            rows: prev.view.rows.filter((r) => r.ecu_id !== ecuId),
          },
        },
    );
  };

  // 失敗したときも読み直せるようにする（ブラウザの再読み込みはログアウトになるため）
  const retry = (
    <button type="button" onClick={refresh}>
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

  const rows = fresh ? view.rows : [];

  return (
    <>
      {/* 絞り込みの条件。変えるたびに API から読み直す */}
      <div className="filters">
        <label>
          サプライヤ
          <select
            value={supplier}
            onChange={(e) => {
              const value = e.target.value;
              changeFilter(() => setSupplier(value));
            }}
          >
            <option value="">すべて</option>
            {supplierList.map(([id, name]) => (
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
            onChange={(e) => {
              const value = e.target.value as "" | ReviewStatus;
              changeFilter(() => setReview(value));
            }}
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
            onChange={(e) => {
              const value = e.target.value as "" | EntryStatus;
              changeFilter(() => setItem(value));
            }}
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
      {goneError !== null && <ErrorMessage error={goneError} />}
      {!fresh ? (
        // 今の条件の表をまだ読めていない（取り直しの間・失敗）。前の条件の行は出さない
        error === null && <p>読み込み中…</p>
      ) : rows.length === 0 ? (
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
              {/* ここから右は、対策項目ごとの列。下の行の cells と同じ並び */}
              {view.items.map((item) => (
                <th key={item.id}>{item.title}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const comments =
                r.unread_count > 0
                  ? `コメント（未読 ${r.unread_count}）`
                  : "コメント";
              const canReview =
                role === "reviewer" && r.review_status === "unreviewed";
              return (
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
                        <Link
                          to={`/matrix/ecus/${r.ecu_id}`}
                          aria-label={`${comments}：${r.supplier_name} ${r.part_no}`}
                        >
                          {comments}
                        </Link>
                        {canReview && (
                          // 版が変わったら作り直す（前の版に書いた理由を、新しい版に送らない）
                          <ReviewCell
                            key={`${r.ecu_id}:${r.version}`}
                            token={token}
                            ecuId={r.ecu_id}
                            name={`${r.supplier_name} ${r.part_no}`}
                            version={r.version}
                            store={store}
                            onDone={refresh}
                            onGone={(e) => onGone(r.ecu_id, e)}
                          />
                        )}
                        <LeftTexts
                          store={store}
                          latest={r.version}
                          isLeft={({ slot }) =>
                            slot.kind === "reason" &&
                            slot.ecuId === r.ecu_id &&
                            !(canReview && slot.version === r.version)
                          }
                        />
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
              );
            })}
          </tbody>
        </table>
      )}
    </>
  );
};
