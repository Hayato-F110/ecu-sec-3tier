import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CommentsView } from "./api";
import { Comments } from "./Comments";

// docs/test-plans/SC3-15.md の項目4〜7（画面）。応答の形は backend/app/schemas.py の CommentsView
const VIEW: CommentsView = {
  version: 2,
  threads: [
    {
      id: 10,
      kind: "question",
      item_id: 11,
      body: "試験の結果の資料はどれですか",
      company_name: "架空自動車 株式会社",
      created_at: "2026-11-29T08:00:00Z",
      unread: true,
      answers: [
        {
          id: 12,
          kind: "answer",
          item_id: 11,
          body: "設計書の3章です",
          company_name: "架空電装 A 社",
          created_at: "2026-11-29T09:00:00Z",
          unread: false,
        },
      ],
    },
    {
      id: 11,
      kind: "change_request",
      item_id: null,
      body: "根拠を足してください",
      company_name: "架空自動車 株式会社",
      created_at: "2026-11-29T08:30:00Z",
      unread: false,
      answers: [],
    },
  ],
};

type Call = { url: string; method: string; body: unknown };

/** 呼ばれた順に記録し、決めた応答を返す */
const stubApi = (view: unknown = VIEW, postStatus = 200, detail = "理由") => {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({
        url,
        method,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      });
      if (method === "GET") return new Response(JSON.stringify(view));
      if (url.endsWith("/read"))
        return new Response(JSON.stringify({ unread_count: 0 }));
      return new Response(
        JSON.stringify(postStatus === 200 ? { id: 99 } : { detail }),
        { status: postStatus },
      );
    }),
  );
  return calls;
};

const show = (role: string, ecuId = 3) =>
  render(<Comments token="t" ecuId={ecuId} role={role} />);

const posts = (calls: Call[]) =>
  calls.filter((c) => c.method === "POST" && c.url.endsWith("/comments"));

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as { __hacked?: unknown }).__hacked;
});

describe("コメント", () => {
  it("質問・回答・修正依頼を、種類・会社の名前・未読の印と一緒に出す", async () => {
    stubApi();
    show("editor");
    expect(
      await screen.findByText("試験の結果の資料はどれですか"),
    ).toBeTruthy();
    expect(screen.getByText("設計書の3章です")).toBeTruthy();
    expect(screen.getByText("根拠を足してください")).toBeTruthy();
    expect(screen.getByText("版 2 のコメント")).toBeTruthy();
    expect(screen.getAllByText(/架空自動車 株式会社/)).toHaveLength(2);
    expect(screen.getAllByText("未読")).toHaveLength(1);
  });

  it("開いたら、見えている一番大きい番号までを既読にする", async () => {
    const calls = stubApi();
    show("editor");
    await waitFor(() =>
      expect(calls.filter((c) => c.url.endsWith("/read"))).toEqual([
        {
          url: "/api/ecus/3/comments/read",
          method: "POST",
          body: { up_to_id: 12 },
        },
      ]),
    );
  });

  it("未読がなければ、既読の API を呼ばない", async () => {
    const calls = stubApi({
      version: 2,
      threads: [{ ...VIEW.threads[1], unread: false }],
    });
    show("editor");
    await screen.findByText("根拠を足してください");
    expect(calls.map((c) => c.method)).toEqual(["GET"]);
  });

  it.each([
    ["editor", false, false],
    ["supplier_admin", false, false],
    ["approver", false, true],
    ["reviewer", true, false],
    ["sys_admin", false, false],
  ])("%s：質問の欄 %s、回答の欄 %s", async (role, ask, answer) => {
    stubApi();
    show(role);
    await screen.findByText("設計書の3章です");
    expect(screen.queryByLabelText("質問") !== null).toBe(ask);
    // 回答できるのは質問だけ（修正依頼には出さない）
    expect(screen.queryAllByLabelText("回答")).toHaveLength(answer ? 1 : 0);
  });

  it("質問は、見ている版の番号と一緒に送り、一覧を読み直す", async () => {
    const calls = stubApi();
    show("reviewer");
    fireEvent.change(await screen.findByLabelText("質問"), {
      target: { value: "鍵の保管は？" },
    });
    fireEvent.click(screen.getByRole("button", { name: "質問する" }));
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "GET")).toHaveLength(2),
    );
    expect(posts(calls).map((c) => c.body)).toEqual([
      { kind: "question", version: 2, body: "鍵の保管は？" },
    ]);
    expect(screen.getByLabelText<HTMLTextAreaElement>("質問").value).toBe("");
  });

  it("回答は、質問の番号と一緒に送る", async () => {
    const calls = stubApi();
    show("approver");
    fireEvent.change(await screen.findByLabelText("回答"), {
      target: { value: "別紙です" },
    });
    fireEvent.click(screen.getByRole("button", { name: "回答する" }));
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    expect(posts(calls)[0]?.body).toEqual({
      kind: "answer",
      parent_id: 10,
      body: "別紙です",
    });
  });

  it("空白だけでは送れない", async () => {
    stubApi();
    show("reviewer");
    fireEvent.change(await screen.findByLabelText("質問"), {
      target: { value: " 　" },
    });
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "質問する" })
        .disabled,
    ).toBe(true);
  });

  it("送れなかったら理由を出し、書いた文を消さない", async () => {
    stubApi(VIEW, 409, "新しい版が承認されました。見直してください");
    show("reviewer");
    fireEvent.change(await screen.findByLabelText("質問"), {
      target: { value: "鍵の保管は？" },
    });
    fireEvent.click(screen.getByRole("button", { name: "質問する" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "新しい版が承認されました。見直してください",
    );
    expect(screen.getByLabelText<HTMLTextAreaElement>("質問").value).toBe(
      "鍵の保管は？",
    );
  });

  it("承認済みの版がなければ、コメントできないと出す", async () => {
    stubApi({ version: null, threads: [] });
    show("reviewer");
    expect(
      await screen.findByText("承認済みの版がないため、コメントはありません"),
    ).toBeTruthy();
    expect(screen.queryByLabelText("質問")).toBeNull();
  });

  it("ECU が変わったら、前の ECU のコメントを残さない", async () => {
    stubApi();
    const { rerender } = show("editor");
    await screen.findByText("設計書の3章です");
    stubApi({ version: 1, threads: [] });
    rerender(<Comments key="4" token="t" ecuId={4} role="editor" />);
    expect(await screen.findByText("版 1 のコメント")).toBeTruthy();
    expect(screen.queryByText("設計書の3章です")).toBeNull();
  });

  it("差し込まれた HTML は文字のまま出て動かない", async () => {
    const attack = (label: string) =>
      `<img src=x onerror="window.__hacked='${label}'">`;
    const [question] = VIEW.threads;
    stubApi({
      version: 2,
      threads: [
        {
          ...question,
          body: attack("body"),
          company_name: attack("company"),
        },
      ],
    });
    const { container } = show("editor");
    expect(await screen.findByText(attack("body"))).toBeTruthy();
    expect(
      screen.getAllByText(attack("company"), { exact: false }).length,
    ).toBeGreaterThan(0);
    expect(container.querySelector("img")).toBeNull();
    expect((window as { __hacked?: unknown }).__hacked).toBeUndefined();
  });

  it("他社の ECU（404）では、決まった文言だけを出す", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(
        async () =>
          new Response(JSON.stringify({ detail: "x" }), { status: 404 }),
      ),
    );
    show("editor");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "見つかりません",
    );
  });
});
