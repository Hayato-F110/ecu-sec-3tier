// 対策状況の入力の画面（/ecus/番号）：読み込み・保存・申請・承認・差し戻しの流れ。App.tsx から呼ばれる。
// 見た目の部品は AssessmentParts.tsx、行の計算は assessmentRows.ts、前の版との差分は VersionDiff.tsx。
// 保存・承認のときに、読んだ時の「中身の印」（revision）を一緒に送る。先にほかの人が変えていたら
// API が 409 で断るので、今の版を読み直し、自分の入力を残して知らせる
import { type FormEvent, useEffect, useRef, useState } from "react";

import {
  ApiError,
  type AssessmentView,
  approveAssessment,
  getAssessment,
  rejectAssessment,
  saveDraft,
  submitAssessment,
} from "./api";
import {
  EntryTable,
  SaveArea,
  VersionNotes,
  WorkflowActions,
} from "./AssessmentParts";
import {
  afterConflict,
  type Conflict,
  type DraftRow,
  entriesOf,
  type KeptInput,
  lastApprovedOf,
  restoreInto,
  rightsOf,
  type Row,
  rowsOf,
  sameBase,
  toDraftRow,
} from "./assessmentRows";
import { ErrorMessage } from "./ErrorMessage";
import { VersionDiff } from "./VersionDiff";

export type { DraftRow, KeptInput };

/** 保存・申請などの失敗。どのユーザー・ECU のものか（target）と組で持つ */
type Failure = { target: string; error: unknown } | null;

/** 今のユーザー・ECU の失敗だけを出す。なければ null */
const errorFor = (failure: Failure, target: string): unknown =>
  failure?.target === target ? failure.error : null;

const FailureMessage = ({ error }: { error: unknown }) =>
  error === null ? null : <ErrorMessage error={error} />;

/** 承認者が見る、承認待ちの版と、前の承認済みの版（previous）との差分 */
const ReviewDiff = ({
  show,
  token,
  ecuId,
  view,
  previous,
}: {
  show: boolean;
  token: string;
  ecuId: number;
  view: AssessmentView;
  previous: number | null;
}) =>
  show && (
    <VersionDiff
      // 中身が変わったら作り直す（差分の表は、同じ目印の間は読んだ中身のまま）
      key={view.revision}
      token={token}
      ecuId={ecuId}
      before={previous}
      after={view.entries}
      caption={`前の承認済みの版（版 ${previous}）との差分`}
    />
  );

/** 戻した・戻さなかった入力の知らせ */
const RestoreNotes = ({
  restored,
  skipped,
}: {
  restored: boolean;
  skipped: boolean;
}) => (
  <>
    {restored && (
      <p>ログインし直す前の入力を戻しました（まだ保存していません）</p>
    )}
    {skipped && (
      <p>ログインし直す間に版が変わったため、前の入力は戻していません</p>
    )}
  </>
);

/** 対策状況の入力。項目ごとに状態・根拠・対応予定日を入れ、下書きとして保存する */
export const AssessmentForm = ({
  token,
  ecuId,
  role = "",
  restore,
  onRestored,
  onDraftChange,
  onApproved,
  pendingAnswers = [],
}: {
  token: string;
  ecuId: number;
  /** ログインした人の役割。ボタンを出し分けるだけで、できるかどうかは API が決める */
  role?: string;
  /** 戻す入力（ログインし直す前の同じ人・同じ ECU の入力）。最初の読み込みのときだけ使う */
  restore?: KeptInput;
  /** 戻す入力を使い終えたら呼ぶ（戻した・版が変わって戻さなかった・読み込みに失敗した。
   * 上の部品は預かった入力を捨てる。戻すのは1回だけ） */
  onRestored?: () => void;
  /** 保存していない入力が変わるたびに呼ぶ。入力がない・保存したら null */
  onDraftChange?: (input: KeptInput | null) => void;
  /** 版を承認したら呼ぶ（同じ画面のコメントを、新しい版のものにするため） */
  onApproved?: () => void;
  /** 書きかけの回答がある版の番号 */
  pendingAnswers?: number[];
}) => {
  const [view, setView] = useState<AssessmentView | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  // 保存のときに送る印。入力を始めた時のもの（戻した入力では、預かった時のもの）
  const [revision, setRevision] = useState("");
  const [conflict, setConflict] = useState<Conflict | null>(null);
  // 自分が変えた行の項目の番号（入力した行と、戻した行）。保存していない入力があるかもこれで決める
  const [changed, setChanged] = useState<ReadonlySet<number>>(new Set());
  const [restored, setRestored] = useState(false);
  // ログインし直す間に版が変わったので、預かった入力を戻さなかった
  const [skipped, setSkipped] = useState(false);
  // 最初の読み込みのときの値だけを使う（読み込みの途中で props が変わっても読み直さない）
  const restoreAtMount = useRef(restore);
  // 入力を戻してよいか（入力者だけ）。戻すのは最初の読み込みのときだけなので、そのときの役割で決める
  const editorAtMount = useRef(role === "editor");
  const onRestoredRef = useRef(onRestored);
  const onDraftChangeRef = useRef(onDraftChange);
  useEffect(() => {
    onRestoredRef.current = onRestored;
    onDraftChangeRef.current = onDraftChange;
  }, [onRestored, onDraftChange]);
  useEffect(() => {
    onDraftChangeRef.current?.(
      view === null || changed.size === 0
        ? null
        : {
            base: view.assessment,
            revision,
            rows: rows.filter((r) => changed.has(r.item_id)).map(toDraftRow),
          },
    );
  }, [view, changed, rows, revision]);
  // 部品が消えたら（ほかのページへ移った・人が替わった）、預かる入力もなくす
  useEffect(() => () => onDraftChangeRef.current?.(null), []);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  // 保存の結果は「どのユーザー・ECU の保存か」と組で持ち、今の組と同じときだけ出す
  const target = `${token}:${ecuId}`;
  const [savedFor, setSavedFor] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<Failure>(null);
  // 保存の応答が届いたときの組。送ったときと違えば（途中でユーザー ID を変えた）、応答を捨てる
  const currentTarget = useRef(target);
  useEffect(() => {
    currentTarget.current = target;
  }, [target]);
  // 承認フロー：申請・承認・差し戻しの途中か、差し戻しの理由、失敗、保存していない入力の知らせ
  const [acting, setActing] = useState(false);
  const [reason, setReason] = useState("");
  const [actionError, setActionError] = useState<Failure>(null);
  const [unsavedNotice, setUnsavedNotice] = useState(false);
  const [answerNotice, setAnswerNotice] = useState(false);

  useEffect(() => {
    let active = true; // ECU・ログインした人が変わったとき、前の応答で上書きしない
    /** 戻す入力を1回だけ取り出し、上の部品に捨ててもらう。入力がなければ undefined */
    const takeKept = () => {
      const kept = restoreAtMount.current;
      restoreAtMount.current = undefined;
      if (kept === undefined) return undefined;
      // 行が0件でも、使い終えたことは知らせる（上の部品に残らないように）
      onRestoredRef.current?.();
      return kept.rows.length === 0 ? undefined : kept;
    };
    getAssessment(token, ecuId).then(
      (result) => {
        if (!active) return;
        setView(result);
        setRevision(result.revision);
        // 入力者でない人には戻さず、使い終えたことにして捨てる（保存も捨てもできない入力を残さない。
        // 承認・差し戻しが「保存していない入力があります」で止まらないように）
        const taken = takeKept();
        const kept = editorAtMount.current ? taken : undefined;
        if (kept !== undefined && sameBase(kept.base, result.assessment)) {
          setRows(restoreInto(rowsOf(result), kept.rows));
          setRevision(kept.revision);
          setChanged(new Set(kept.rows.map((k) => k.item_id)));
          setRestored(true);
        } else {
          // 版が変わっていたら戻さない（古い版の入力を新しい版に書かないため）
          if (kept !== undefined) setSkipped(true);
          setRows(rowsOf(result));
        }
        setLoadError(null);
      },
      (e: unknown) => {
        if (!active) return;
        // 読み込みに失敗しても、預かった入力は捨てる（あとで開いたときに古い入力を戻さない）。
        // ただし 401 は読み込みの失敗ではなくログインの終わりなので、捨てない
        if (!(e instanceof ApiError && e.status === 401)) takeKept();
        setView(null);
        setLoadError(e);
      },
    );
    return () => {
      active = false;
    };
  }, [token, ecuId]);

  if (loadError !== null) return <ErrorMessage error={loadError} />;
  if (view === null) return <p>読み込み中…</p>;

  const update = (itemId: number, change: Partial<Row>) => {
    setSavedFor(null);
    setUnsavedNotice(false);
    setChanged((current) => new Set(current).add(itemId));
    setRows((current) =>
      current.map((r) => (r.item_id === itemId ? { ...r, ...change } : r)),
    );
  };

  /** 保存・申請などの応答の版を出す。欄はサーバーの値になる */
  const show = (result: AssessmentView) => {
    setView(result);
    setRows(rowsOf(result));
    setRevision(result.revision);
    setChanged(new Set());
    setRestored(false);
    setSkipped(false);
    // 409 のお知らせは、出した時の版についてのもの。版を出し直したら消す（409 のあとは
    // showAfterConflict が出し直す）
    setConflict(null);
  };

  /** 保存の 409 のあと：今の版を読み直して出す。自分が変えた行は捨てない */
  const showAfterConflict = (latest: AssessmentView) => {
    const next = afterConflict({ view, rows, changed, revision }, latest);
    show(latest);
    setRows(next.rows);
    setChanged(new Set(next.changed));
    setConflict(next.conflict);
  };

  /** 409（開いたあとに版や対策項目が変わった）なら、今の版を読み直して apply に渡す */
  const reloadAfter409 = async (
    e: unknown,
    sentFor: string,
    apply: (latest: AssessmentView) => void,
  ) => {
    if (!(e instanceof ApiError && e.status === 409)) return;
    try {
      const latest = await getAssessment(token, ecuId);
      if (currentTarget.current !== sentFor) return;
      apply(latest);
    } catch {
      // 読み直しの失敗は出さない（409 の理由は出している）。入力も古い印もそのままなので、
      // もう一度送ると 409 になり、また読み直す
    }
  };

  const entries = entriesOf(rows);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    // 読むだけのときは、ボタン以外から送られても保存しない（ボタンを使えなくするだけに頼らない）
    if (locked) return;
    const sentFor = target;
    setSaving(true);
    // 前の操作（申請など）のエラーと知らせも消す（成功のあとに古い失敗を残さない）
    setSaveError(null);
    setActionError(null);
    setUnsavedNotice(false);
    setSavedFor(null);
    try {
      const result = await saveDraft(token, ecuId, entries, revision);
      if (currentTarget.current !== sentFor) return;
      show(result);
      setConflict(null);
      setSavedFor(sentFor);
    } catch (e: unknown) {
      if (currentTarget.current !== sentFor) return;
      setSaveError({ target: sentFor, error: e });
      await reloadAfter409(e, sentFor, showAfterConflict);
    } finally {
      setSaving(false);
    }
  };

  /** 申請・承認・差し戻しを呼び、応答の版（状態・理由）を出す。保存と同じく、途中で人・ECU が替われば捨てる */
  const act = async (call: () => Promise<AssessmentView>) => {
    const sentFor = target;
    setActing(true);
    setActionError(null);
    setSaveError(null);
    setUnsavedNotice(false);
    setSavedFor(null);
    try {
      const result = await call();
      if (currentTarget.current !== sentFor) return;
      show(result);
      setReason("");
      if (result.assessment?.status === "approved") onApproved?.();
    } catch (e: unknown) {
      if (currentTarget.current !== sentFor) return;
      setActionError({ target: sentFor, error: e });
      // 出すボタンと案内を今の状態にする（項目が増えた承認待ちの版で、承認ボタンが残り続けないように）
      await reloadAfter409(e, sentFor, show);
    } finally {
      setActing(false);
    }
  };

  /** 申請・承認・差し戻しの対象はサーバーに保存した内容。保存していない入力があれば、送らずに知らせる
   * （応答で入力欄をサーバーの値に戻すので、知らせなく消えないように） */
  const actOnSaved = (call: () => Promise<AssessmentView>) => {
    if (changed.size > 0) {
      setUnsavedNotice(true);
      return;
    }
    void act(call);
  };
  const onRequestApproval = () =>
    actOnSaved(() => submitAssessment(token, ecuId));

  // 保存か申請・承認・差し戻しの途中。どちらかの途中は、ほかの操作と入力をさせない（応答の順で画面の状態が
  // サーバーとずれたり、途中の入力が知らせなく消えたりしないように）
  const busy = saving || acting;
  const rights = rightsOf(role, view);
  const locked = busy || !rights.editable;
  const previous = lastApprovedOf(view);
  // 承認すると新しい版に替わり、今の版の質問には回答できなくなる。書きかけがあれば、送らずに知らせる。
  // 前の版への書きかけはもう送れないので、承認を止めない
  const unsentAnswer = pendingAnswers.some((version) => version === previous);
  // 書きかけがなくなったら、知らせも消す。また書き始めても、承認を押し直すまで出さない。
  // 描画の途中で状態を合わせる書き方（React の「props が変わったときに state を合わせる」）
  if (answerNotice && !unsentAnswer) setAnswerNotice(false);
  // 書きかけの回答があるうちは承認の API を呼ばず、知らせだけを出す（理由は上の unsentAnswer）
  const onApprove = () => {
    setAnswerNotice(unsentAnswer);
    if (!unsentAnswer)
      actOnSaved(() => approveAssessment(token, ecuId, view.revision));
  };
  const onReject = () =>
    actOnSaved(() => rejectAssessment(token, ecuId, reason, view.revision));

  return (
    <form onSubmit={onSubmit}>
      <VersionNotes view={view} isEditor={rights.isEditor} />
      <ReviewDiff
        show={rights.reviewing}
        token={token}
        ecuId={ecuId}
        view={view}
        previous={previous}
      />
      <RestoreNotes restored={restored} skipped={skipped} />
      <EntryTable rows={rows} locked={locked} onChange={update} />
      <SaveArea
        empty={entries.length === 0}
        locked={locked}
        saved={savedFor === target}
        error={errorFor(saveError, target)}
        conflict={conflict}
      />
      {/* 申請・承認・差し戻しのボタン。押せるかは rights（役割と版の状態）で決め、API も同じ決まりで確かめる */}
      <WorkflowActions
        rights={rights}
        busy={busy}
        unsaved={unsavedNotice}
        unsentAnswerTo={answerNotice ? previous : null}
        reason={reason}
        onReason={setReason}
        onSubmit={onRequestApproval}
        onApprove={onApprove}
        onReject={onReject}
      />
      <FailureMessage error={errorFor(actionError, target)} />
    </form>
  );
};
