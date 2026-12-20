// ReviewCell.tsx のテスト：マトリクスの行の中の確認完了・修正依頼
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MatrixView } from "./api";
import matrixJson from "./fixtures/matrix.json";
import { like } from "./like";
import { Matrix } from "./Matrix";

// docs/test-plans/SC3-15.md の項目1・2・7（画面）：マトリクスの確認完了・修正依頼・未読・コメントへのリンク
// 応答の形は、API の実際の応答（SC3-30）から取る
const real = matrixJson as MatrixView;
const VIEW: MatrixView = {
  ...real,
  items: [],
  rows: (["unreviewed", "confirmed", null] as const).map((status, i) =>
    like(real.rows[0]!, {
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
    }),
  ),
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
    expect(screen.getAllByRole("button", { name: /^確認完了/ })).toHaveLength(
      1,
    );
    expect(screen.getAllByRole("button", { name: /^修正依頼/ })).toHaveLength(
      1,
    );
  });

  it("システム管理者には、確認のボタンを出さない", async () => {
    stubApi();
    show("sys_admin");
    await screen.findByText("DMY-A001");
    expect(screen.queryByRole("button", { name: /^確認完了/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^修正依頼/ })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("確認完了は、見ている版の番号を送り、読み直す", async () => {
    const calls = stubApi();
    show("reviewer");
    fireEvent.click(await screen.findByRole("button", { name: /^確認完了/ }));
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
      name: /^修正依頼/,
    });
    const reason = screen.getByLabelText(
      "架空電装 A 社 DMY-A001 の修正依頼の理由",
    );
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
    const reason = await screen.findByLabelText<HTMLTextAreaElement>(
      "架空電装 A 社 DMY-A001 の修正依頼の理由",
    );
    fireEvent.change(reason, { target: { value: "根拠が足りません" } });
    fireEvent.click(screen.getByRole("button", { name: /^修正依頼/ }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "新しい版が承認されました。見直してください",
    );
    expect(reason.value).toBe("根拠が足りません");
    expect(screen.getByText("DMY-A002")).toBeTruthy();
  });

  it("送り始めたら押せず、成功したあとも読み直しが終わるまで押せない", async () => {
    let gets = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (_input, init) => {
        if (init?.method === "POST") return new Response("{}");
        gets += 1;
        // 2回目の読み込み（確認のあとの読み直し）は返事が来ないままにする
        if (gets === 2) return new Promise<Response>(() => {});
        return new Response(JSON.stringify(VIEW));
      }),
    );
    show("reviewer");
    const button = await screen.findByRole<HTMLButtonElement>("button", {
      name: /^確認完了/,
    });
    fireEvent.click(button);
    expect(button.disabled).toBe(true);
    await waitFor(() => expect(gets).toBe(2));
    // 送る処理の後始末が終わるまで待ってから確かめる
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(button.disabled).toBe(true);
  });

  it("修正依頼の理由を書いたら、確認完了は押せない。理由を消すと押せる", async () => {
    const calls = stubApi();
    show("reviewer");
    const button = await screen.findByRole<HTMLButtonElement>("button", {
      name: /^確認完了/,
    });
    const reason = screen.getByLabelText(
      "架空電装 A 社 DMY-A001 の修正依頼の理由",
    );
    fireEvent.change(reason, { target: { value: "根拠が足りません" } });
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(posts(calls)).toEqual([]);
    expect(
      screen.getByText("確認完了にするときは、理由を消してください"),
    ).toBeTruthy();
    fireEvent.change(reason, { target: { value: "" } });
    expect(button.disabled).toBe(false);
  });

  it("断られたら、また押せる", async () => {
    stubApi(409);
    show("reviewer");
    const button = await screen.findByRole<HTMLButtonElement>("button", {
      name: /^確認完了/,
    });
    fireEvent.click(button);
    await screen.findByRole("alert");
    expect(button.disabled).toBe(false);
  });

  it("確認のあとの読み直しに失敗しても、表とほかの行の理由を消さず、読み直せる", async () => {
    const rows = [1, 2].map((id) => ({
      ...VIEW.rows[0]!,
      ecu_id: id,
      part_no: `DMY-A00${id}`,
    }));
    let gets = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (_input, init) => {
        if (init?.method === "POST") return new Response("{}");
        gets += 1;
        return gets === 2
          ? new Response("{}", { status: 502 })
          : new Response(JSON.stringify({ items: [], rows }));
      }),
    );
    show("reviewer");
    fireEvent.change(
      await screen.findByLabelText("架空電装 A 社 DMY-A002 の修正依頼の理由"),
      { target: { value: "書きかけの理由" } },
    );
    fireEvent.click(screen.getAllByRole("button", { name: /^確認完了/ })[0]!);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByDisplayValue("書きかけの理由")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "最新の表を表示" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByDisplayValue("書きかけの理由")).toBeTruthy();
  });

  it("断られたあと最新の表を表示すると新しい版になり、前の版に書いた理由は残さない", async () => {
    let gets = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (_input, init) => {
        if (init?.method === "POST")
          return new Response(JSON.stringify({ detail: "x" }), { status: 409 });
        gets += 1;
        const rows = [{ ...VIEW.rows[0], version: gets === 1 ? 3 : 4 }];
        return new Response(JSON.stringify({ items: [], rows }));
      }),
    );
    show("reviewer");
    fireEvent.change(
      await screen.findByLabelText("架空電装 A 社 DMY-A001 の修正依頼の理由"),
      { target: { value: "版3についての理由" } },
    );
    fireEvent.click(screen.getByRole("button", { name: /^修正依頼/ }));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "最新の表を表示" }));
    expect(await screen.findByText("版 4")).toBeTruthy();
    expect(screen.queryByDisplayValue("版3についての理由")).toBeNull();
  });

  it("最初の読み込みに失敗しても、読み直せる", async () => {
    let gets = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => {
        gets += 1;
        return gets === 1
          ? new Response("{}", { status: 502 })
          : new Response(JSON.stringify(VIEW));
      }),
    );
    show("reviewer");
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "最新の表を表示" }));
    expect(await screen.findByText("DMY-A001")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("読み直しが 403 なら、前の表を残さない", async () => {
    let gets = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => {
        gets += 1;
        return gets === 1
          ? new Response(JSON.stringify(VIEW))
          : new Response("{}", { status: 403 });
      }),
    );
    show("reviewer");
    fireEvent.click(
      await screen.findByRole("button", { name: "最新の表を表示" }),
    );
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("DMY-A001")).toBeNull();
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
