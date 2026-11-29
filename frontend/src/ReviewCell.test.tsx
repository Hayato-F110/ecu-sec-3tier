import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MatrixView } from "./api";
import { Matrix } from "./Matrix";

// docs/test-plans/SC3-15.md の項目1・2・7（画面）：マトリクスの確認完了・修正依頼・未読・コメントへのリンク
const VIEW: MatrixView = {
  items: [],
  rows: (["unreviewed", "confirmed", null] as const).map((status, i) => ({
    ecu_id: i + 1,
    supplier_id: 100,
    supplier_name: "架空電装 A 社",
    ecu_name: `ECU${i + 1}`,
    part_no: `DMY-A00${i + 1}`,
    vehicle_model: "架空セダン",
    version: status === null ? null : 3,
    review_status: status,
    unread_count: i === 0 ? 2 : 0,
    cells: [],
  })),
};

type Call = { url: string; method: string; body: unknown };

const stubApi = (postStatus = 200) => {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const method = init?.method ?? "GET";
      calls.push({
        url: String(input),
        method,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      });
      if (method === "GET") return new Response(JSON.stringify(VIEW));
      return new Response(
        JSON.stringify(
          postStatus === 200
            ? {}
            : { detail: "新しい版が承認されました。見直してください" },
        ),
        { status: postStatus },
      );
    }),
  );
  return calls;
};

const show = (role: string) =>
  render(
    <MemoryRouter>
      <Matrix token="t" role={role} />
    </MemoryRouter>,
  );

const posts = (calls: Call[]) => calls.filter((c) => c.method === "POST");

afterEach(() => vi.unstubAllGlobals());

describe("マトリクスの確認", () => {
  it("確認者には、未確認の版の行にだけ確認のボタンを出す", async () => {
    stubApi();
    show("reviewer");
    await screen.findByText("DMY-A001");
    expect(screen.getAllByRole("button", { name: "確認完了" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "修正依頼" })).toHaveLength(1);
  });

  it("システム管理者には、確認のボタンを出さない", async () => {
    stubApi();
    show("sys_admin");
    await screen.findByText("DMY-A001");
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("確認完了は、見ている版の番号を送り、読み直す", async () => {
    const calls = stubApi();
    show("reviewer");
    fireEvent.click(await screen.findByRole("button", { name: "確認完了" }));
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "GET")).toHaveLength(2),
    );
    expect(posts(calls)).toEqual([
      {
        url: "/api/matrix/ecus/1/review",
        method: "POST",
        body: { result: "confirmed", version: 3 },
      },
    ]);
  });

  it("修正依頼は、理由が空白だけなら送れず、理由と版の番号を送る", async () => {
    const calls = stubApi();
    show("reviewer");
    const button = await screen.findByRole<HTMLButtonElement>("button", {
      name: "修正依頼",
    });
    const reason = screen.getByLabelText("DMY-A001 の修正依頼の理由");
    fireEvent.change(reason, { target: { value: " 　" } });
    expect(button.disabled).toBe(true);
    fireEvent.change(reason, { target: { value: "根拠が足りません" } });
    fireEvent.click(button);
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    expect(posts(calls)[0]?.body).toEqual({
      result: "change_requested",
      version: 3,
      reason: "根拠が足りません",
    });
  });

  it("断られたら理由を出し、書いた理由も表も消さない", async () => {
    stubApi(409);
    show("reviewer");
    const reason =
      await screen.findByLabelText<HTMLTextAreaElement>(
        "DMY-A001 の修正依頼の理由",
      );
    fireEvent.change(reason, { target: { value: "根拠が足りません" } });
    fireEvent.click(screen.getByRole("button", { name: "修正依頼" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "新しい版が承認されました。見直してください",
    );
    expect(reason.value).toBe("根拠が足りません");
    expect(screen.getByText("DMY-A002")).toBeTruthy();
  });

  it("送っている間は、2回押せない", async () => {
    stubApi();
    show("reviewer");
    const button = await screen.findByRole<HTMLButtonElement>("button", {
      name: "確認完了",
    });
    fireEvent.click(button);
    expect(button.disabled).toBe(true);
    await waitFor(() => expect(button.disabled).toBe(false));
  });

  it("未読の件数とコメントへのリンクを、承認済みの版がある行に出す", async () => {
    stubApi();
    show("sys_admin");
    const links = await screen.findAllByRole("link");
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["コメント（未読 2）", "/matrix/ecus/1"],
      ["コメント", "/matrix/ecus/2"],
    ]);
  });
});
