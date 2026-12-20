// 対策状況の入力の画面の、見た目だけの部品。状態は持たず、渡された値を出す
import { type AssessmentView, STATUS_LABELS } from "./api";
import {
  type Conflict,
  EVIDENCE_MAX,
  needsPlannedDate,
  type Row,
} from "./assessmentRows";

/** 版の状態ごとの説明。保存してよいかは API が決める（画面は知らせるだけ） */
export const Notice = ({
  view,
  canSave,
}: {
  view: AssessmentView;
  /** 入力者か。保存できない人には、保存したときの説明を出さない */
  canSave: boolean;
}) => {
  const a = view.assessment;
  if (a === null) return <p>まだ入力がありません</p>;
  // 保存できない人には、承認待ちの「あとに入力できます」も出さない（読むだけの知らせと食い違うため）
  if (!canSave) return null;
  if (a.status === "pending")
    return (
      <p>承認待ちの版は保存できません（承認か差し戻しのあとに入力できます）</p>
    );
  if (a.status === "approved")
    return <p>保存すると新しい版（版 {a.version + 1}）の下書きになります</p>;
  if (a.status === "rejected")
    return <p>差し戻された版です。保存すると下書きに戻ります</p>;
  return null;
};

/** 対策項目ごとの入力欄。locked の間は読むだけ（中身は見せる） */
export const EntryTable = ({
  rows,
  locked,
  onChange,
}: {
  rows: Row[];
  locked: boolean;
  onChange: (itemId: number, change: Partial<Row>) => void;
}) => (
  <table>
    <thead>
      <tr>
        <th>対策項目</th>
        <th>状態</th>
        <th>根拠</th>
        <th>対応予定日</th>
      </tr>
    </thead>
    <tbody>
      {rows.map((r) => (
        <tr key={r.item_id}>
          <th scope="row">{r.title}</th>
          <td>
            <select
              aria-label={`${r.title} の状態`}
              value={r.status}
              disabled={locked}
              onChange={(e) =>
                onChange(r.item_id, {
                  status: e.target.value as Row["status"],
                })
              }
            >
              {/* 一度保存した項目は、未選択に戻せない */}
              <option value="" disabled={r.saved}>
                （未選択）
              </option>
              {Object.entries(STATUS_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </td>
          <td>
            <textarea
              aria-label={`${r.title} の根拠`}
              value={r.evidence}
              disabled={locked}
              maxLength={EVIDENCE_MAX}
              rows={2}
              onChange={(e) =>
                onChange(r.item_id, { evidence: e.target.value })
              }
            />
          </td>
          <td>
            {/* 予定日が要らない状態では、値があっても見せず、入力もさせない */}
            <input
              type="date"
              aria-label={`${r.title} の対応予定日`}
              value={needsPlannedDate(r.status) ? r.planned_date : ""}
              disabled={locked || !needsPlannedDate(r.status)}
              onChange={(e) =>
                onChange(r.item_id, { planned_date: e.target.value })
              }
            />
          </td>
        </tr>
      ))}
    </tbody>
  </table>
);

/** 保存が 409 で断られたあとの知らせ（ほかの人が先に保存・申請した） */
export const ConflictNotice = ({ conflict }: { conflict: Conflict }) => (
  <div role="status">
    {conflict.kind === "lost" ? (
      <p>
        保存できなかった入力（承認待ちになった、または版が変わったため、欄は今の値です）
      </p>
    ) : (
      <p>
        今の内容を読み直しました。あなたの入力は残しています（まだ保存していません）
      </p>
    )}
    {conflict.kind === "kept" && conflict.rows.length > 0 && (
      <p>
        {conflict.known
          ? "ほかの人も変えた項目の、今保存されている値"
          : "今保存されている値が、あなたの入力と違う項目"}
        （保存すると、あなたの入力に変わります）
      </p>
    )}
    <ul>
      {conflict.rows.map((text) => (
        <li key={text}>{text}</li>
      ))}
    </ul>
  </div>
);
