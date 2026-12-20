// 対策状況の入力の画面の、見た目だけの部品。状態は持たず、渡された値を出す
import { type AssessmentView, STATUS_LABELS, versionLabel } from "./api";
import {
  type Conflict,
  EVIDENCE_MAX,
  needsPlannedDate,
  type Rights,
  type Row,
} from "./assessmentRows";
import { ErrorMessage } from "./ErrorMessage";

/** 版の状態ごとの説明。保存してよいかは API が決める（画面は知らせるだけ） */
const Notice = ({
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

/** 今の版の説明と、読む人の役割に合わせた知らせ */
export const VersionNotes = ({
  view,
  isEditor,
}: {
  view: AssessmentView;
  isEditor: boolean;
}) => {
  const a = view.assessment;
  return (
    <>
      {a !== null && <p>{versionLabel(a.version, a.status)}</p>}
      <Notice view={view} canSave={isEditor} />
      {!isEditor && (
        <p>入力者だけが入力・保存できます（この画面は読むだけです）</p>
      )}
      {a?.status === "rejected" && a.reject_reason && (
        <p>差し戻しの理由：{a.reject_reason}</p>
      )}
    </>
  );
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
const ConflictNotice = ({ conflict }: { conflict: Conflict }) => (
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

/** 保存のボタンと結果：成功の知らせ、断られた理由、409 のあとの知らせ。error は失敗がなければ null */
export const SaveArea = ({
  empty,
  locked,
  saved,
  error,
  conflict,
}: {
  /** 送る項目がない */
  empty: boolean;
  locked: boolean;
  saved: boolean;
  error: unknown;
  conflict: Conflict | null;
}) => (
  <>
    <button type="submit" disabled={empty || locked}>
      下書きを保存
    </button>
    {saved && <p role="status">保存しました</p>}
    {error !== null && <ErrorMessage error={error} />}
    {conflict !== null && <ConflictNotice conflict={conflict} />}
  </>
);

/** 承認フローの操作：申請（入力者）、承認・差し戻し（承認者）と、その知らせ */
export const WorkflowActions = ({
  rights,
  busy,
  unsaved,
  unsentAnswerTo,
  reason,
  onReason,
  onSubmit,
  onApprove,
  onReject,
}: {
  rights: Rights;
  busy: boolean;
  /** 保存していない入力があって、操作を止めた */
  unsaved: boolean;
  /** 書きかけの回答があって承認を止めたときの、その版の番号。なければ null */
  unsentAnswerTo: number | null;
  reason: string;
  onReason: (reason: string) => void;
  onSubmit: () => void;
  onApprove: () => void;
  onReject: () => void;
}) => (
  <>
    {rights.canSubmit && (
      <p>
        <button type="button" onClick={onSubmit} disabled={busy}>
          承認申請
        </button>
      </p>
    )}
    {unsaved && (
      <p role="status">
        保存していない入力があります。先に下書きを保存してください
      </p>
    )}
    {unsentAnswerTo !== null && (
      // どの版のコメントかを示す。古い版のコメントを表示していると、書きかけが画面にないため
      <p role="status">
        版 {unsentAnswerTo} のコメントに書きかけの回答があります。コメントで版{" "}
        {unsentAnswerTo} を表示して、先に送るか、消してください
      </p>
    )}
    {/* 未入力の項目があるときは、差し戻しだけができる */}
    {rights.canReject && (
      <div>
        {rights.canApprove ? (
          <button type="button" onClick={onApprove} disabled={busy}>
            承認
          </button>
        ) : (
          <p>未入力の項目があるため、承認できません。差し戻してください</p>
        )}
        <label>
          差し戻しの理由
          <textarea
            value={reason}
            maxLength={EVIDENCE_MAX}
            rows={2}
            onChange={(e) => onReason(e.target.value)}
            disabled={busy}
          />
        </label>
        <button
          type="button"
          onClick={onReject}
          disabled={busy || reason.trim() === ""}
        >
          差し戻し
        </button>
      </div>
    )}
    {rights.cannotReview && (
      <p>この版は承認・差し戻しできません（自分が申請・保存した版など）</p>
    )}
  </>
);
