// AssessmentForm.tsx のテスト（承認・差し戻し）：承認者が見ていた中身と今の中身が違うとき、承認させない
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AssessmentForm } from "./AssessmentForm";
import type { AssessmentView } from "./api";
import pendingJson from "./fixtures/assessment-pending.json";
import { like } from "./like";

// docs/test-plans/SC3-99.md の10〜14：承認者が見ていた中身だけを承認・差し戻しできる

const [SEEN, NOW] = ["a", "b"].map((c) => c.repeat(64)) as [string, string];
const CHANGED =
  "版の中身が変わりました。今の内容を確かめてから、もう一度操作してください";
const real = pendingJson as AssessmentView;

/** 承認待ちの版。1つ目の項目の根拠だけを変える */
const view = (revision: string, evidence: string): AssessmentView =>
  like(real, {
    can_approve: true,
    can_reject: true,
    revision,
    entries: real.entries.map((e, i) => (i === 0 ? { ...e, evidence } : e)),
  });
const TITLE = real.entries[0]!.title;

type Sent = { path: string; body: unknown };
let current: AssessmentView;
let sent: Sent[];

/** サーバーのまね：送られた印が今の中身の印と違えば 409 */
beforeEach(() => {
  current = view(SEEN, "読んだ根拠");
  sent = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input).replace("/api/ecus/12/", "");
      if (path.startsWith("versions/"))
        return Response.json({
          version: 1,
          approved_at: "2026-11-30T01:00:00Z",
          entries: real.entries.map((e) => ({ ...e, evidence: "前の版" })),
        });
      if (init?.method !== "POST") return Response.json(current);
      const body = JSON.parse(String(init.body ?? "{}")) as {
        revision?: string;
      };
      sent.push({ path, body });
      if (body.revision !== current.revision)
        return Response.json({ detail: CHANGED }, { status: 409 });
      return Response.json({
        ...current,
        assessment: {
          ...current.assessment,
          status: path === "approve" ? "approved" : "rejected",
        },
        approved_versions: path === "approve" ? [1, 2] : [1],
        can_approve: false,
        can_reject: false,
      });
    }),
  );
});

const open = async () => {
  render(<AssessmentForm token="t" ecuId={12} role="approver" />);
  await screen.findByRole("table", { name: /との差分/ });
  return userEvent.setup();
};
const button = (name: string) => screen.getByRole("button", { name });
const evidenceInDiff = () => {
  const table = screen.getByRole("table", { name: /との差分/ });
  return within(table).getByRole("row", { name: new RegExp(`^${TITLE}`) })
    .textContent;
};

describe("承認者が見ていた中身だけを承認・差し戻しできる", () => {
  it("承認で、見ていた応答の印を送る", async () => {
    const user = await open();
    await user.click(button("承認"));
    await screen.findByText(/：承認済み/);
    expect(sent).toEqual([{ path: "approve", body: { revision: SEEN } }]);
  });

  it("差し戻しでは、理由と一緒に見ていた応答の印を送る", async () => {
    const user = await open();
    await user.type(screen.getByLabelText("差し戻しの理由"), "根拠が古い");
    await user.click(button("差し戻し"));
    await screen.findByText(/：差し戻し/);
    expect(sent).toEqual([
      { path: "reject", body: { reason: "根拠が古い", revision: SEEN } },
    ]);
  });

  it("中身が変わっていたら、理由を出し、入力の表と前の版との差分を今の中身にする。もう一度押すと通る", async () => {
    const user = await open();
    expect(evidenceInDiff()).toContain("読んだ根拠");
    current = view(NOW, "読んでいない根拠");
    await user.click(button("承認"));

    expect(await screen.findByText(CHANGED)).toBeTruthy();
    await vi.waitFor(() =>
      expect(evidenceInDiff()).toContain("読んでいない根拠"),
    );
    expect(evidenceInDiff()).not.toContain("読んだ根拠");
    expect(
      screen.getByLabelText<HTMLTextAreaElement>(`${TITLE} の根拠`).value,
    ).toBe("読んでいない根拠");
    expect(screen.queryByText(/：承認済み/)).toBeNull();

    await user.click(button("承認"));
    expect(await screen.findByText(/：承認済み/)).toBeTruthy();
    expect(sent.map((s) => s.body)).toEqual([
      { revision: SEEN },
      { revision: NOW },
    ]);
  });

  it("差し戻しが断られても、書いた理由を欄に残す", async () => {
    const user = await open();
    await user.type(screen.getByLabelText("差し戻しの理由"), "根拠が古い");
    current = view(NOW, "読んでいない根拠");
    await user.click(button("差し戻し"));

    expect(await screen.findByText(CHANGED)).toBeTruthy();
    expect(
      screen.getByLabelText<HTMLTextAreaElement>("差し戻しの理由").value,
    ).toBe("根拠が古い");
  });
});
