// API の実際の応答（fixtures/）で各画面を動かし、画面と API の食い違いを見つけるテスト
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";

import {
  type AssessmentView,
  type CommentsView,
  type EcuSummary,
  type MatrixView,
  REVIEW_LABELS,
  STATUS_LABELS,
  versionLabel,
} from "./api";
import { AssessmentForm } from "./AssessmentForm";
import { Comments } from "./Comments";
import { EcuList } from "./EcuList";
import approvedJson from "./fixtures/assessment-approved.json";
import draftJson from "./fixtures/assessment-draft.json";
import noneJson from "./fixtures/assessment-none.json";
import pendingJson from "./fixtures/assessment-pending.json";
import rejectedJson from "./fixtures/assessment-rejected.json";
import byApproverJson from "./fixtures/comments-approver.json";
import changeRequestJson from "./fixtures/comments-change-request.json";
import byEditorJson from "./fixtures/comments-editor.json";
import noCommentsJson from "./fixtures/comments-none.json";
import ecusJson from "./fixtures/ecus.json";
import matrixJson from "./fixtures/matrix.json";
import { like, type Loose } from "./like";
import { Matrix } from "./Matrix";

// SC3-30：API の実際の応答（backend/tests/test_fixtures_export.py が書き出し、違えば落とす）で画面を動かす。
// satisfies：API が欄を消した・名前を変えたら、型の検査（npm run build）が落ちる。
// as：JSON の文字の欄は string になるので、決まった値（状態など）の型を付け直す
const approved = approvedJson satisfies Loose<AssessmentView> as AssessmentView;
const draft = draftJson satisfies Loose<AssessmentView> as AssessmentView;
const none = noneJson satisfies Loose<AssessmentView> as AssessmentView;
const pending = pendingJson satisfies Loose<AssessmentView> as AssessmentView;
const rejected = rejectedJson satisfies Loose<AssessmentView> as AssessmentView;
const byApprover = byApproverJson satisfies Loose<CommentsView> as CommentsView;
const changeRequest =
  changeRequestJson satisfies Loose<CommentsView> as CommentsView;
const byEditor = byEditorJson satisfies Loose<CommentsView> as CommentsView;
const noComments = noCommentsJson satisfies Loose<CommentsView> as CommentsView;
const ecus = ecusJson satisfies Loose<EcuSummary[]> as EcuSummary[];
const matrix = matrixJson satisfies Loose<MatrixView> as MatrixView;

/** 呼ばれた順に応答を返す。最後の応答は、そのあとも返し続ける */
const stubFetch = (...bodies: unknown[]) => {
  const queue = [...bodies];
  const fetchMock = vi.fn<typeof fetch>(
    async () =>
      new Response(JSON.stringify(queue.length > 1 ? queue.shift() : queue[0])),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

const showForm = (role: string, ...views: AssessmentView[]) => {
  const fetchMock = stubFetch(...views);
  render(<AssessmentForm token="t" ecuId={3} role={role} />);
  return fetchMock;
};

describe("見本に重ねる道具（like）", () => {
  it("実際の応答にない欄を重ねようとしたら落とす", () => {
    const real: { a: number; b?: number } = { a: 1 };
    expect(like(real, { a: 2 })).toEqual({ a: 2 });
    expect(() => like(real, { b: 2 })).toThrow("API の実際の応答にない欄：b");
  });

  const of = (version: number, status: "draft" | "approved") => ({
    ...approved.assessment!,
    version,
    status,
  });

  it.each([
    ["番号が飛んでいる", () => like(byEditor, { approved_versions: [1, 3] })],
    ["見ている版が一覧にない", () => like(byEditor, { version: 2 })],
    ["承認済みの版があるのに null", () => like(byEditor, { version: null })],
    [
      "作業中の版が、承認済みの版の次ではない",
      () => like(draft, { assessment: of(2, "draft") }),
    ],
    [
      "承認済みの版が、一覧の最新ではない",
      () => like(approved, { assessment: of(2, "approved") }),
    ],
    [
      "承認済みの版があるのに、版がない",
      () => like(approved, { assessment: null }),
    ],
  ])("起こらない版の組み合わせなら落とす：%s", (_, make) => {
    expect(make).toThrow("起こらない版の組み合わせ");
  });

  it("実際に起こる版の組み合わせは通す", () => {
    like(byEditor, { version: 1, approved_versions: [1, 2] }); // 前の版を見る
    like(byEditor, { version: null, approved_versions: [] });
    like(draft, { assessment: of(3, "draft"), approved_versions: [1, 2] });
    like(approved, {
      assessment: of(2, "approved"),
      approved_versions: [1, 2],
    });
    like(approved, { assessment: null, approved_versions: [] });
  });
});

describe("API の実際の応答で：対策状況の入力", () => {
  it("版がまだない ECU でも、全部の対策項目を入力でき、最初の下書きを保存できる", async () => {
    const fetchMock = showForm("editor", none, draft);
    expect(await screen.findByText("まだ入力がありません")).toBeTruthy();
    expect(screen.getAllByLabelText(/ の状態$/)).toHaveLength(10);
    const first = none.entries[0]!;
    fireEvent.change(screen.getByLabelText(`${first.title} の状態`), {
      target: { value: "done" },
    });
    fireEvent.change(screen.getByLabelText(`${first.title} の根拠`), {
      target: { value: "試験の結果" },
    });
    fireEvent.click(screen.getByRole("button", { name: "下書きを保存" }));
    expect(await screen.findByText("版 1：下書き")).toBeTruthy();
    const [url, init] = fetchMock.mock.calls[1]!;
    expect([String(url), init?.method]).toEqual(["/api/ecus/3/draft", "PUT"]);
    expect(JSON.parse(String(init?.body))).toEqual({
      entries: [
        {
          item_id: first.item_id,
          status: "done",
          evidence: "試験の結果",
          planned_date: null,
        },
      ],
      revision: none.revision,
    });
  });

  it.each([
    ["下書き", draft],
    ["承認済み", approved],
  ])("%sの版は、保存した値がすべて入っている", async (label, view) => {
    showForm("editor", view);
    expect(await screen.findByText(`版 1：${label}`)).toBeTruthy();
    expect(view.entries).toHaveLength(10);
    for (const e of view.entries) {
      expect(
        screen.getByLabelText<HTMLSelectElement>(`${e.title} の状態`).value,
      ).toBe(e.status);
      expect(
        screen.getByLabelText<HTMLTextAreaElement>(`${e.title} の根拠`).value,
      ).toBe(e.evidence);
      expect(
        screen.getByLabelText<HTMLInputElement>(`${e.title} の対応予定日`)
          .value,
      ).toBe(e.planned_date ?? "");
    }
  });

  it("差し戻された版だけ、理由が入っていて、画面に出る", async () => {
    showForm("editor", rejected);
    const reason = rejected.assessment?.reject_reason;
    expect(reason).toBeTruthy();
    expect(await screen.findByText(`差し戻しの理由：${reason}`)).toBeTruthy();
    for (const other of [draft, pending, approved])
      expect(other.assessment?.reject_reason).toBeNull();
  });

  it("承認待ちの版は、承認できる承認者に承認と差し戻しのボタンが出る", async () => {
    expect(pending.can_approve).toBe(true);
    expect(pending.can_reject).toBe(true);
    showForm("approver", pending);
    expect(await screen.findByRole("button", { name: "承認" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "差し戻し" })).toBeTruthy();
  });
});

describe("API の実際の応答で：一覧とマトリクス", () => {
  it("自社 ECU 一覧に、全部の ECU の、最新の版・確認状況・未読の件数が出る", async () => {
    stubFetch(ecus);
    render(
      <MemoryRouter>
        <EcuList token="t" />
      </MemoryRouter>,
    );
    await screen.findByText(ecus[0]!.part_no);
    for (const e of ecus) {
      const row = screen.getByText(e.part_no).closest("tr");
      const cells = [...(row?.querySelectorAll("td") ?? [])];
      expect(cells.map((c) => c.textContent)).toEqual([
        e.name,
        e.part_no,
        e.vehicle_model,
        e.latest_version === null || e.latest_status === null
          ? "未入力"
          : versionLabel(e.latest_version, e.latest_status),
        e.review_status === null ? "" : REVIEW_LABELS[e.review_status],
        e.unread_count === 0 ? "" : `${e.unread_count} 件`,
      ]);
    }
    // 見本に、確かめたい場合がそろっている
    expect(ecus.some((e) => e.latest_version === null)).toBe(true);
    expect(ecus.some((e) => e.latest_status === "pending")).toBe(true);
    expect(ecus.some((e) => e.review_status === "change_requested")).toBe(true);
    expect(ecus.some((e) => e.unread_count > 0)).toBe(true);
  });

  it("マトリクスに、全部の行が、見出しと同じ対策項目の並び順で出る", async () => {
    stubFetch(matrix);
    render(
      <MemoryRouter>
        <Matrix token="t" />
      </MemoryRouter>,
    );
    const heads = await screen.findAllByRole("columnheader");
    expect(heads.slice(-matrix.items.length).map((h) => h.textContent)).toEqual(
      matrix.items.map((i) => i.title),
    );
    for (const r of matrix.rows) {
      const row = screen.getByText(r.part_no).closest("tr");
      const texts = [...(row?.querySelectorAll("td") ?? [])].map(
        (c) => c.textContent,
      );
      const first = [r.supplier_name, r.part_no, r.ecu_name, r.vehicle_model];
      if (r.version === null || r.review_status === null) {
        expect(texts).toEqual([...first, "承認済みの版なし"]);
        continue;
      }
      expect(texts).toEqual([
        ...first,
        `版 ${r.version}`,
        REVIEW_LABELS[r.review_status],
        r.unread_count > 0 ? `コメント（未読 ${r.unread_count}）` : "コメント",
        ...r.cells.map((c) =>
          c.status === null ? "未入力" : STATUS_LABELS[c.status],
        ),
      ]);
      expect(r.cells.map((c) => c.item_id)).toEqual(
        matrix.items.map((i) => i.id),
      );
    }
    expect(matrix.rows.some((r) => r.version === null)).toBe(true);
    expect(matrix.rows.some((r) => r.review_status === "confirmed")).toBe(true);
  });
});

describe("API の実際の応答で：コメント", () => {
  const question = byEditor.threads.find((t) => t.kind === "question")!;
  const answer = question.answers[0]!;

  it("入力者には質問と回答が未読で出て、見えている一番大きい番号までを既読にする", async () => {
    const fetchMock = stubFetch(byEditor);
    render(<Comments token="t" ecuId={3} role="editor" />);
    expect(
      await screen.findByText(`${byEditor.ecu_name}（${byEditor.part_no}）`),
    ).toBeTruthy();
    for (const c of [question, answer]) {
      expect(screen.getByText(c.body)).toBeTruthy();
      expect(
        screen.getAllByText(c.company_name, { exact: false }).length,
      ).toBeGreaterThan(0);
    }
    const item = byEditor.items.find((i) => i.id === question.item_id);
    expect(item).toBeTruthy();
    expect(screen.getByText(`対象：${item?.title}`)).toBeTruthy();
    expect(screen.getAllByText("未読")).toHaveLength(2);
    expect(screen.queryByLabelText("回答")).toBeNull();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]?.body))).toEqual({
      up_to_id: answer.id,
    });
  });

  it("承認者には、自分の回答が既読で出て、質問の番号で回答を送る", async () => {
    const fetchMock = stubFetch(byApprover);
    render(<Comments token="t" ecuId={3} role="approver" />);
    const box = await screen.findByLabelText("回答");
    const mine = byApprover.threads[0]!.answers[0]!;
    expect(mine.unread).toBe(false);
    expect(screen.queryAllByText("未読")).toHaveLength(0);
    fireEvent.change(box, { target: { value: "別紙です" } });
    fireEvent.click(screen.getByRole("button", { name: /^回答する/ }));
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(1));
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]?.body))).toEqual({
      kind: "answer",
      parent_id: byApprover.threads[0]!.id,
      body: "別紙です",
    });
  });

  it("修正依頼は、理由が出て、回答の欄は出ない", async () => {
    stubFetch(changeRequest);
    render(<Comments token="t" ecuId={3} role="approver" />);
    const thread = changeRequest.threads[0]!;
    expect(thread.kind).toBe("change_request");
    expect(await screen.findByText(thread.body)).toBeTruthy();
    expect(screen.getByText("修正依頼", { exact: false })).toBeTruthy();
    expect(screen.queryByLabelText("回答")).toBeNull();
  });

  it("承認済みの版がない ECU では、どの ECU かと、コメントがないことが出る", async () => {
    stubFetch(noComments);
    render(<Comments token="t" ecuId={3} role="editor" />);
    expect(
      await screen.findByText("承認済みの版がないため、コメントはありません"),
    ).toBeTruthy();
    expect(
      screen.getByText(`${noComments.ecu_name}（${noComments.part_no}）`),
    ).toBeTruthy();
  });
});
