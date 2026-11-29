import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";

import {
  type AssessmentView,
  type CommentsView,
  type EcuSummary,
  type MatrixView,
  STATUS_LABELS,
  versionLabel,
} from "./api";
import { AssessmentForm } from "./AssessmentForm";
import { Comments } from "./Comments";
import { EcuList } from "./EcuList";
import assessmentDraft from "./fixtures/assessment-draft.json";
import assessmentNone from "./fixtures/assessment-none.json";
import assessmentPending from "./fixtures/assessment-pending.json";
import assessmentRejected from "./fixtures/assessment-rejected.json";
import commentsJson from "./fixtures/comments.json";
import ecusJson from "./fixtures/ecus.json";
import matrixJson from "./fixtures/matrix.json";
import { Matrix } from "./Matrix";

// SC3-30：API の実際の応答（backend/tests/test_fixtures_export.py が書き出し、違えば落とす）で画面を動かす。
// JSON の文字の欄は string になるので、決まった値（状態など）の型は付け直す
const none = assessmentNone as AssessmentView;
const draft = assessmentDraft as AssessmentView;
const pending = assessmentPending as AssessmentView;
const rejected = assessmentRejected as AssessmentView;
const ecus = ecusJson as EcuSummary[];
const matrix = matrixJson as MatrixView;
const comments = commentsJson as CommentsView;

const stubFetch = (body: unknown) => {
  const fetchMock = vi.fn<typeof fetch>(
    async () => new Response(JSON.stringify(body)),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

const showForm = (view: AssessmentView, role = "editor") => {
  const fetchMock = stubFetch(view);
  render(<AssessmentForm token="t" ecuId={3} role={role} />);
  return fetchMock;
};

describe("API の実際の応答で：対策状況の入力", () => {
  it("版がまだない ECU でも、全部の対策項目を入力でき、最初の下書きを送れる", async () => {
    const fetchMock = showForm(none);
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
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]?.body))).toEqual({
      entries: [
        {
          item_id: first.item_id,
          status: "done",
          evidence: "試験の結果",
          planned_date: null,
        },
      ],
    });
  });

  it("下書きの版は、保存した値がすべて入っている", async () => {
    showForm(draft);
    expect(await screen.findByText("版 1：下書き")).toBeTruthy();
    expect(draft.entries).toHaveLength(10);
    for (const e of draft.entries) {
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

  it("差し戻された版は、理由が出る", async () => {
    showForm(rejected);
    const reason = rejected.assessment?.reject_reason;
    expect(reason).toBeTruthy();
    expect(await screen.findByText(`差し戻しの理由：${reason}`)).toBeTruthy();
  });

  it("承認待ちの版は、承認できる承認者に承認と差し戻しのボタンが出る", async () => {
    expect(pending.can_review).toBe(true);
    showForm(pending, "approver");
    expect(await screen.findByRole("button", { name: "承認" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "差し戻し" })).toBeTruthy();
  });
});

describe("API の実際の応答で：一覧とマトリクス", () => {
  it("自社 ECU 一覧に、全部の ECU と最新の版が出る（版がなければ「未入力」）", async () => {
    stubFetch(ecus);
    render(
      <MemoryRouter>
        <EcuList token="t" />
      </MemoryRouter>,
    );
    for (const e of ecus) {
      const row = (await screen.findByText(e.part_no)).closest("tr");
      expect(row?.textContent).toContain(e.name);
      expect(row?.textContent).toContain(
        e.latest_version === null || e.latest_status === null
          ? "未入力"
          : versionLabel(e.latest_version, e.latest_status),
      );
    }
    // 見本に、版がある ECU とない ECU の両方が入っている
    expect(ecus.some((e) => e.latest_version === null)).toBe(true);
    expect(ecus.some((e) => e.latest_status === "pending")).toBe(true);
  });

  it("マトリクスに、全部の行と対策項目の状態が、項目の並び順で出る", async () => {
    stubFetch(matrix);
    render(
      <MemoryRouter>
        <Matrix token="t" />
      </MemoryRouter>,
    );
    for (const item of matrix.items)
      expect(
        await screen.findByRole("columnheader", { name: item.title }),
      ).toBeTruthy();
    for (const r of matrix.rows) {
      const row = screen.getByText(r.part_no).closest("tr");
      if (r.version === null) {
        expect(row?.textContent).toContain("承認済みの版なし");
        continue;
      }
      const cells = [...(row?.querySelectorAll("td") ?? [])].slice(
        -r.cells.length,
      );
      expect(cells.map((c) => c.textContent)).toEqual(
        r.cells.map((c) =>
          c.status === null ? "未入力" : STATUS_LABELS[c.status],
        ),
      );
      expect(r.cells.map((c) => c.item_id)).toEqual(
        matrix.items.map((i) => i.id),
      );
    }
    expect(matrix.rows.some((r) => r.version === null)).toBe(true);
    expect(matrix.rows.some((r) => r.version !== null)).toBe(true);
  });
});

describe("API の実際の応答で：コメント", () => {
  it("質問と回答が、対象の対策項目・会社の名前・未読の印と一緒に出て、承認者は回答できる", async () => {
    const fetchMock = stubFetch(comments);
    render(<Comments token="t" ecuId={3} role="approver" />);
    expect(
      await screen.findByText(`${comments.ecu_name}（${comments.part_no}）`),
    ).toBeTruthy();
    const question = comments.threads.find((t) => t.kind === "question")!;
    const answer = question.answers[0]!;
    for (const c of [question, answer]) {
      expect(screen.getByText(c.body)).toBeTruthy();
      expect(
        screen.getAllByText(c.company_name, { exact: false }).length,
      ).toBeGreaterThan(0);
    }
    const item = comments.items.find((i) => i.id === question.item_id);
    expect(screen.getByText(`対象：${item?.title ?? "ECU 全体"}`)).toBeTruthy();
    expect(screen.getAllByText("未読")).toHaveLength(2);
    expect(screen.getByLabelText("回答")).toBeTruthy();
    // 見えている一番大きい番号までを既読にする
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]?.body))).toEqual({
      up_to_id: answer.id,
    });
  });
});
