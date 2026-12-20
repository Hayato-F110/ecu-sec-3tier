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
  versionLabel,
} from "./api";
import { ConflictNotice, EntryTable, Notice } from "./AssessmentParts";
import {
  type Conflict,
  describeRow,
  type DraftRow,
  entriesOf,
  EVIDENCE_MAX,
  type KeptInput,
  restoreInto,
  type Row,
  rowsOf,
  sameBase,
  toDraftRow,
} from "./assessmentRows";
import { ErrorMessage } from "./ErrorMessage";
import { VersionDiff } from "./VersionDiff";

export type { DraftRow, KeptInput };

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
  const [saveError, setSaveError] = useState<{
    target: string;
    error: unknown;
  } | null>(null);
  // 保存の応答が届いたときの組。送ったときと違えば（途中でユーザー ID を変えた）、応答を捨てる
  const currentTarget = useRef(target);
  useEffect(() => {
    currentTarget.current = target;
  }, [target]);
  // 承認フロー：申請・承認・差し戻しの途中か、差し戻しの理由、失敗、保存していない入力の知らせ
  const [acting, setActing] = useState(false);
  const [reason, setReason] = useState("");
  const [actionError, setActionError] = useState<{
    target: string;
    error: unknown;
  } | null>(null);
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
    const mine = rows.filter((r) => changed.has(r.item_id));
    const now = rowsOf(latest);
    show(latest);
    if (mine.length === 0) {
      // 自分の入力がない：409 の理由（保存のエラー）だけで足りる
      setConflict(null);
      return;
    }
    // 自分の入力を続けて使える版か：同じ版のまま、または保存で下書きができただけ（承認済み・版なし
    // から下書き、差し戻しから同じ版の下書き）。申請・承認で版が変わっていたら、古い版に打った入力を
    // 新しい版に書かない（預かった入力を戻すときの sameBase と同じ考え）。
    // 承認済み・版なしからの下書きは、版の番号が1つだけ進んだときだけ続きとみなす（間にほかの版の
    // 申請・承認があれば、読んでいない版なので。新しい版は「いちばん大きい版＋1」）
    const before = view.assessment;
    const after = latest.assessment;
    const sameLine =
      sameBase(before, after) ||
      (after?.status === "draft" &&
        (((before === null || before.status === "approved") &&
          after.version === (before?.version ?? 0) + 1) ||
          (before?.status === "rejected" && before.id === after.id)));
    if (after?.status === "pending" || !sameLine) {
      // 書けない・別の版なので、欄は今の値にし、自分の入力は写せるように文で出す
      setConflict({ kind: "lost", rows: mine.map(describeRow) });
      return;
    }
    setRows(restoreInto(now, mine.map(toDraftRow)));
    setChanged(new Set(mine.map((r) => r.item_id)));
    // ほかの人も変えた行：今の値が、自分の入力とも、入力を始めた時の値とも違う。
    // 戻した入力（預かった時の印のまま）では始めた時の値が分からないので、自分の入力と違えば出す
    const known = revision === view.revision;
    const start = known ? rowsOf(view) : [];
    const textOf = (from: Row[], id: number) => {
      const row = from.find((r) => r.item_id === id);
      return row === undefined ? undefined : describeRow(row);
    };
    setConflict({
      kind: "kept",
      known,
      rows: mine.flatMap((m) => {
        const text = textOf(now, m.item_id);
        return text === undefined ||
          text === describeRow(m) ||
          text === textOf(start, m.item_id)
          ? []
          : [text];
      }),
    });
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
      // 409 は、開いたあとにほかの人が保存・申請したとき。今の版を読み直す
      if (e instanceof ApiError && e.status === 409) {
        try {
          const latest = await getAssessment(token, ecuId);
          if (currentTarget.current !== sentFor) return;
          showAfterConflict(latest);
        } catch {
          // 読み直しの失敗は出さない（409 の理由は出している）。入力も古い印もそのままなので、
          // もう一度保存すると 409 になり、また読み直す
        }
      }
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
      // 409 は、開いたあとに版や対策項目が変わったとき。読み直して、出すボタンと案内を今の状態にする
      // （項目が増えた承認待ちの版で、承認ボタンが残り続けないように）
      if (e instanceof ApiError && e.status === 409) {
        try {
          const latest = await getAssessment(token, ecuId);
          if (currentTarget.current !== sentFor) return;
          show(latest);
        } catch {
          // 読み直しの失敗は出さない（409 の理由はすでに出している）
        }
      }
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
  const status = view.assessment?.status;
  // 保存できるのは入力者だけで、承認待ちの版は保存できない（API の決まりと同じ）。役割が分からないときも
  // 読むだけにする（安全な側）。欄は消さずに出す（承認者が中身を読むため）。最後の判断は API
  const editable = role === "editor" && status !== "pending";
  const locked = busy || !editable;
  const canSubmit = role === "editor" && status === "draft";
  const canApprove = role === "approver" && view.can_approve === true;
  const canReject = role === "approver" && view.can_reject === true;
  // 承認者で承認待ちなのに、API が差し戻しもできないと言う（自分が申請・保存した版）
  const cannotReview =
    role === "approver" && status === "pending" && !canReject;
  // 承認者が承認待ちの版を見るとき、前の承認済みの版（いちばん新しいもの）との差分を出す
  const approved = view.approved_versions ?? [];
  const previous = approved.length === 0 ? null : Math.max(...approved);
  // 承認すると新しい版に替わり、今の版の質問には回答できなくなる。書きかけがあれば、送らずに知らせる。
  // 前の版への書きかけはもう送れないので、承認を止めない
  const unsentAnswer = previous !== null && pendingAnswers.includes(previous);
  // 書きかけがなくなったら、知らせも消す。また書き始めても、承認を押し直すまで出さない。
  // 描画の途中で状態を合わせる書き方（React の「props が変わったときに state を合わせる」）
  if (answerNotice && !unsentAnswer) setAnswerNotice(false);
  const onApprove = () => {
    setAnswerNotice(unsentAnswer);
    if (!unsentAnswer)
      actOnSaved(() => approveAssessment(token, ecuId, view.revision));
  };

  return (
    <form onSubmit={onSubmit}>
      {/* 今の版の説明と、読む人の役割に合わせた知らせ */}
      {view.assessment !== null && (
        <p>{versionLabel(view.assessment.version, view.assessment.status)}</p>
      )}
      <Notice view={view} canSave={role === "editor"} />
      {role !== "editor" && (
        <p>入力者だけが入力・保存できます（この画面は読むだけです）</p>
      )}
      {status === "rejected" && view.assessment?.reject_reason && (
        <p>差し戻しの理由：{view.assessment.reject_reason}</p>
      )}
      {role === "approver" && status === "pending" && (
        <VersionDiff
          // 中身が変わったら作り直す（差分の表は、同じ目印の間は読んだ中身のまま）
          key={view.revision}
          token={token}
          ecuId={ecuId}
          before={previous}
          after={view.entries}
          caption={`前の承認済みの版（版 ${previous}）との差分`}
        />
      )}
      {restored && (
        <p>ログインし直す前の入力を戻しました（まだ保存していません）</p>
      )}
      {skipped && (
        <p>ログインし直す間に版が変わったため、前の入力は戻していません</p>
      )}
      <EntryTable rows={rows} locked={locked} onChange={update} />
      <button type="submit" disabled={entries.length === 0 || locked}>
        下書きを保存
      </button>
      {savedFor === target && <p role="status">保存しました</p>}
      {saveError !== null && saveError.target === target && (
        <ErrorMessage error={saveError.error} />
      )}
      {conflict !== null && <ConflictNotice conflict={conflict} />}
      {/* 承認フロー：申請（入力者）、承認・差し戻し（承認者） */}
      {canSubmit && (
        <p>
          <button type="button" onClick={onRequestApproval} disabled={busy}>
            承認申請
          </button>
        </p>
      )}
      {unsavedNotice && (
        <p role="status">
          保存していない入力があります。先に下書きを保存してください
        </p>
      )}
      {answerNotice && unsentAnswer && (
        // どの版のコメントかを示す。古い版のコメントを表示していると、書きかけが画面にないため
        <p role="status">
          版 {previous} のコメントに書きかけの回答があります。コメントで版{" "}
          {previous} を表示して、先に送るか、消してください
        </p>
      )}
      {/* 未入力の項目があるときは、差し戻しだけができる */}
      {canReject && (
        <div>
          {canApprove ? (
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
              onChange={(e) => setReason(e.target.value)}
              disabled={busy}
            />
          </label>
          <button
            type="button"
            onClick={() =>
              actOnSaved(() =>
                rejectAssessment(token, ecuId, reason, view.revision),
              )
            }
            disabled={busy || reason.trim() === ""}
          >
            差し戻し
          </button>
        </div>
      )}
      {cannotReview && (
        <p>この版は承認・差し戻しできません（自分が申請・保存した版など）</p>
      )}
      {actionError !== null && actionError.target === target && (
        <ErrorMessage error={actionError.error} />
      )}
    </form>
  );
};
