// 対策状況の入力の行：API の応答からの組み立て、送る形への変換、預かった入力の重ね合わせ。
// 画面の部品を含まない計算だけを置く
import {
  type AssessmentView,
  type EntryIn,
  type EntryStatus,
  STATUS_LABELS,
} from "./api";

/** API と同じ上限（backend/app/schemas.py の EVIDENCE_MAX）。画面の制限は使いやすさのためで、最後の判断は API */
export const EVIDENCE_MAX = 2000;

/** 対応予定日を入れられる状態（API の決まりと同じ） */
export const needsPlannedDate = (status: EntryStatus | "") =>
  status === "in_progress" || status === "not_done";

export type Row = {
  item_id: number;
  title: string;
  status: EntryStatus | "";
  /** 保存済みの状態がある。API は送らなかった項目を前の値のまま残すので、（未選択）に戻しても消えない */
  saved: boolean;
  evidence: string;
  planned_date: string;
};

/** 保存していない入力。ログインの期限が切れたときに上の部品が預かり、同じ人が戻ったら返す */
export type DraftRow = Pick<
  Row,
  "item_id" | "status" | "evidence" | "planned_date"
>;

/** 上の部品に預ける入力：自分が変えた行だけと、そのときの版（触っていない行まで戻すと、ほかの人が先に保存した値を古い値で上書きするため） */
export type KeptInput = {
  base: AssessmentView["assessment"];
  /** 入力を始めた時の、中身の印。戻したあとの保存で送り、間の保存に気づく */
  revision: string;
  rows: DraftRow[];
};

/** 預かったときと今で、同じ版か（番号・版の番号・状態がすべて同じ） */
export const sameBase = (a: KeptInput["base"], b: KeptInput["base"]) =>
  a === null || b === null
    ? a === b
    : a.id === b.id && a.version === b.version && a.status === b.status;

export const toDraftRow = (r: Row): DraftRow => ({
  item_id: r.item_id,
  status: r.status,
  evidence: r.evidence,
  planned_date: r.planned_date,
});

/** サーバーの行に、預かった入力を重ねる。サーバーにない項目の入力は捨てる。
 * 預かった状態が（未選択）で、サーバーに保存済みの状態があるときは、サーバーの状態を使う
 * （保存済みの行は（未選択）に戻せない画面の決まりのため） */
export const restoreInto = (rows: Row[], kept: DraftRow[]): Row[] =>
  rows.map((r) => {
    const k = kept.find((d) => d.item_id === r.item_id);
    if (k === undefined) return r;
    return {
      ...r,
      status: k.status === "" && r.saved ? r.status : k.status,
      evidence: k.evidence,
      planned_date: k.planned_date,
    };
  });

export const rowsOf = (view: AssessmentView): Row[] =>
  view.entries.map((e) => ({
    item_id: e.item_id,
    title: e.title,
    status: e.status ?? "",
    saved: e.status !== null,
    evidence: e.evidence ?? "",
    planned_date: e.planned_date ?? "",
  }));

/** 状態を選んだ項目だけを、API の形にする。予定日は、入れられない状態なら空（null）にする */
export const entriesOf = (rows: Row[]): EntryIn[] =>
  rows.flatMap((r) =>
    r.status === ""
      ? []
      : [
          {
            item_id: r.item_id,
            status: r.status,
            evidence: r.evidence,
            planned_date:
              needsPlannedDate(r.status) && r.planned_date !== ""
                ? r.planned_date
                : null,
          },
        ],
  );

/** 1行を1つの文にする（保存の 409 のあとの知らせ） */
export const describeRow = (r: Row): string =>
  `${r.title}：${[
    r.status === "" ? "（未選択）" : STATUS_LABELS[r.status],
    r.evidence,
    needsPlannedDate(r.status) ? r.planned_date : "",
  ]
    .filter((text) => text !== "")
    .join("／")}`;

/** 保存の 409 のあとの知らせ。
 * kept：自分の入力は欄に残した（rows は、ほかの人も変えた行の今の値）。known は、入力を始めた時の
 *   値が分かるか（預かった入力を戻したあとは分からないので、「ほかの人も変えた」と言い切らない）。
 * lost：承認待ちになった・版が変わったので欄に残せない（rows は、保存できなかった自分の入力） */
export type Conflict =
  | { kind: "kept"; known: boolean; rows: string[] }
  | { kind: "lost"; rows: string[] };

type Assessment = AssessmentView["assessment"];

/** 保存の 409 のあと、自分の入力を続けて使える版か：同じ版のまま、または保存で下書きができただけ
 * （承認済み・版なしから下書き、差し戻しから同じ版の下書き）。申請・承認で版が変わっていたら、
 * 古い版に打った入力を新しい版に書かない（預かった入力を戻すときの sameBase と同じ考え）。
 * 承認済み・版なしからの下書きは、版の番号が1つだけ進んだときだけ続きとみなす（間にほかの版の
 * 申請・承認があれば、読んでいない版なので。新しい版は「いちばん大きい版＋1」） */
const canContinue = (before: Assessment, after: Assessment): boolean => {
  if (after?.status === "pending") return false;
  if (sameBase(before, after)) return true;
  if (after?.status !== "draft") return false;
  if (before === null) return after.version === 1;
  if (before.status === "approved") return after.version === before.version + 1;
  return before.status === "rejected" && before.id === after.id;
};

/** 保存の 409 のあとに画面に出す行・自分が変えた行の番号・知らせ。自分が変えた行は捨てない。
 * 画面の今の値（view・rows・changed・revision）と、読み直した版（latest）から決める */
export const afterConflict = (
  shown: {
    view: AssessmentView;
    rows: Row[];
    changed: ReadonlySet<number>;
    revision: string;
  },
  latest: AssessmentView,
): { rows: Row[]; changed: number[]; conflict: Conflict | null } => {
  const { view, revision } = shown;
  const mine = shown.rows.filter((r) => shown.changed.has(r.item_id));
  const now = rowsOf(latest);
  // 自分の入力がない：409 の理由（保存のエラー）だけで足りる
  if (mine.length === 0) return { rows: now, changed: [], conflict: null };
  // 書けない・別の版なので、欄は今の値にし、自分の入力は写せるように文で出す
  if (!canContinue(view.assessment, latest.assessment))
    return {
      rows: now,
      changed: [],
      conflict: { kind: "lost", rows: mine.map(describeRow) },
    };
  // ほかの人も変えた行：今の値が、自分の入力とも、入力を始めた時の値とも違う。
  // 戻した入力（預かった時の印のまま）では始めた時の値が分からないので、自分の入力と違えば出す
  const known = revision === view.revision;
  const start = known ? rowsOf(view) : [];
  const textOf = (from: Row[], id: number) =>
    from.filter((r) => r.item_id === id).map(describeRow)[0];
  const othersChanged = mine.flatMap((m) => {
    const text = textOf(now, m.item_id);
    const seen = [describeRow(m), textOf(start, m.item_id)];
    return text === undefined || seen.includes(text) ? [] : [text];
  });
  return {
    rows: restoreInto(now, mine.map(toDraftRow)),
    changed: mine.map((r) => r.item_id),
    conflict: { kind: "kept", known, rows: othersChanged },
  };
};

/** 役割と版の状態から、出すボタンと知らせを決める。できるかどうかの最後の判断は API */
export const rightsOf = (role: string, view: AssessmentView) => {
  const status = view.assessment?.status;
  const isEditor = role === "editor";
  // 承認者が承認待ちの版を見ている（前の承認済みの版との差分を出す）
  const reviewing = role === "approver" && status === "pending";
  const canReject = role === "approver" && view.can_reject === true;
  return {
    isEditor,
    reviewing,
    // 保存できるのは入力者だけで、承認待ちの版は保存できない（API の決まりと同じ）。役割が分からない
    // ときも読むだけにする（安全な側）。欄は消さずに出す（承認者が中身を読むため）
    editable: isEditor && status !== "pending",
    canSubmit: isEditor && status === "draft",
    canApprove: role === "approver" && view.can_approve === true,
    canReject,
    // 承認待ちなのに、API が差し戻しもできないと言う（自分が申請・保存した版）
    cannotReview: reviewing && !canReject,
  };
};

export type Rights = ReturnType<typeof rightsOf>;

/** いちばん新しい承認済みの版の番号。なければ null */
export const lastApprovedOf = (view: AssessmentView): number | null => {
  const approved = view.approved_versions ?? [];
  return approved.length === 0 ? null : Math.max(...approved);
};
