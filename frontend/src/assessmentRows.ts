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
