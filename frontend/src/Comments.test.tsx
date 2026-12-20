// Comments.tsx のテスト：コメントの表示・既読・書く欄の出し分け。書きかけを失わないことは pendingTexts.test.tsx
import { readFileSync } from "node:fs";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CommentsView } from "./api";
import { Comments } from "./Comments";
import changeRequestJson from "./fixtures/comments-change-request.json";
import commentsJson from "./fixtures/comments-editor.json";
import { like, withVersions } from "./like";

// docs/test-plans/SC3-15.md の項目4〜7（画面）。応答の形は、API の実際の応答（SC3-30）から取る
const real = commentsJson as CommentsView;
const realThread = real.threads[0]!;
const realAnswer = realThread.answers[0]!;
const realChangeRequest = (changeRequestJson as CommentsView).threads[0]!;
const VIEW: CommentsView = like(real, {
  ecu_name: "ゲートウェイ ECU",
  part_no: "DMY-A001",
  version: 2,
  approved_versions: [1, 2],
  items: [
    { id: 11, code: "SB", title: "セキュアブート" },
    { id: 12, code: "SECOC", title: "メッセージ認証" },
  ],
  threads: [
    like(realThread, {
      id: 10,
      kind: "question",
      item_id: 11,
      body: "試験の結果の資料はどれですか",
      company_name: "架空自動車 株式会社",
      created_at: "2026-11-29T08:00:00Z",
      unread: true,
      answers: [
        like(realAnswer, {
          id: 12,
          kind: "answer",
          item_id: 11,
          body: "設計書の3章です",
          company_name: "架空電装 A 社",
          created_at: "2026-11-29T09:00:00Z",
          unread: false,
        }),
      ],
    }),
    like(realChangeRequest, {
      id: 11,
      kind: "change_request",
      item_id: null,
      body: "根拠を足してください",
      company_name: "架空自動車 株式会社",
      created_at: "2026-11-29T08:30:00Z",
      unread: false,
      answers: [],
    }),
  ],
});

type Call = { url: string; method: string; body: unknown };

/** 呼ばれた順に記録し、決めた応答を返す */
const stubApi = (view: unknown = VIEW, postStatus = 200, detail = "理由") => {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    withVersions(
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
    ),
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
      items: [],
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

  // 人より速い操作（自動入力の道具やテスト）でも、書いた文を部品が知らないままにしない（SC3-97）。
  // 欄が画面に足された直後は、useEffect がまだ動いていない。その時点で書いて押す
  it("欄が出た直後に書いてすぐ押しても、送れる", async () => {
    const calls = stubApi();
    const disabled = new Promise<boolean>((resolve) => {
      const observer = new MutationObserver(() => {
        const box = screen.queryByLabelText("質問");
        if (box === null) return;
        observer.disconnect();
        fireEvent.change(box, { target: { value: "鍵の保管は？" } });
        const button = screen.getByRole<HTMLButtonElement>("button", {
          name: "質問する",
        });
        resolve(button.disabled);
        fireEvent.click(button);
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
    show("reviewer");
    expect(await disabled).toBe(false);
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    expect(posts(calls)[0]?.body).toEqual({
      kind: "question",
      version: 2,
      body: "鍵の保管は？",
    });
  });

  it("欄が出た直後に書いてすぐ対象を選んでも、書いた文が消えない", async () => {
    stubApi();
    const done = new Promise<void>((resolve) => {
      const observer = new MutationObserver(() => {
        const box = screen.queryByLabelText("質問");
        if (box === null) return;
        observer.disconnect();
        fireEvent.change(box, { target: { value: "鍵の保管は？" } });
        fireEvent.change(screen.getByLabelText("質問の対象"), {
          target: { value: "12" },
        });
        resolve();
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
    show("reviewer");
    await done;
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLSelectElement>("質問の対象").value).toBe(
        "12",
      ),
    );
    expect(screen.getByLabelText<HTMLTextAreaElement>("質問").value).toBe(
      "鍵の保管は？",
    );
  });

  it("回答は、質問の番号と一緒に送る", async () => {
    const calls = stubApi();
    show("approver");
    fireEvent.change(await screen.findByLabelText("回答"), {
      target: { value: "別紙です" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^回答する/ }));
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
    stubApi({ version: null, items: [], threads: [] });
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
    stubApi({ version: 1, items: [], threads: [] });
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
      items: [{ id: 11, code: "SB", title: attack("title") }],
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
    expect(screen.getByText(`対象：${attack("title")}`)).toBeTruthy();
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

/** 決めた順に応答を返す（GET）。送る操作はすべて成功する */
const stubGets = (gets: (() => Response)[]) => {
  vi.stubGlobal(
    "fetch",
    withVersions(
      vi.fn<typeof fetch>(async (_input, init) => {
        if ((init?.method ?? "GET") !== "GET")
          return new Response(JSON.stringify({}));
        const next = gets.shift();
        if (next === undefined) throw new Error("決めた数より多く読んだ");
        return next();
      }),
    ),
  );
};

const ok = (view: CommentsView) => () => new Response(JSON.stringify(view));
const fail = (status: number) => () =>
  new Response(JSON.stringify({ detail: "x" }), { status });

const reloadButton = () =>
  screen.findByRole("button", { name: "最新のコメントを表示" });

describe("コメント（レビュー1回目の直し）", () => {
  const question = VIEW.threads[0]!;
  const changeRequest = VIEW.threads[1]!;
  const TWO: CommentsView = {
    ...VIEW,
    threads: [
      { ...question, unread: false, answers: [] },
      { ...question, id: 20, body: "2つ目の質問", unread: false, answers: [] },
    ],
  };

  it.each([2, null])(
    "どの ECU のコメントかを出す（版 %s）",
    async (version) => {
      stubApi({ ...VIEW, version, threads: [] });
      show("reviewer");
      expect(
        await screen.findByText("ゲートウェイ ECU（DMY-A001）"),
      ).toBeTruthy();
    },
  );

  it("質問の対象を出す（対策項目の名前か、ECU 全体）。修正依頼には出さない", async () => {
    stubApi({
      ...VIEW,
      threads: [
        question,
        { ...question, id: 20, item_id: null },
        changeRequest,
      ],
    });
    show("editor");
    expect(await screen.findAllByText("対象：セキュアブート")).toHaveLength(1);
    expect(screen.getAllByText("対象：ECU 全体")).toHaveLength(1);
  });

  it("対策項目を選んで質問できる", async () => {
    const calls = stubApi();
    show("reviewer");
    fireEvent.change(await screen.findByLabelText("質問"), {
      target: { value: "鍵の保管は？" },
    });
    const target = screen.getByLabelText<HTMLSelectElement>("質問の対象");
    expect([...target.options].map((o) => o.text)).toEqual([
      "ECU 全体",
      "セキュアブート",
      "メッセージ認証",
    ]);
    fireEvent.change(target, { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "質問する" }));
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    expect(posts(calls)[0]?.body).toEqual({
      kind: "question",
      version: 2,
      item_id: 12,
      body: "鍵の保管は？",
    });
  });

  it("送ったあとの読み直しに失敗しても、ほかの欄の書きかけを消さず、読み直せる", async () => {
    stubGets([ok(TWO), fail(502), ok(TWO)]);
    show("approver");
    const boxes = await screen.findAllByLabelText("回答");
    fireEvent.change(boxes[0]!, { target: { value: "1つ目の回答" } });
    fireEvent.change(boxes[1]!, { target: { value: "2つ目の書きかけ" } });
    fireEvent.click(screen.getAllByRole("button", { name: /^回答する/ })[0]!);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByDisplayValue("2つ目の書きかけ")).toBeTruthy();
    fireEvent.click(await reloadButton());
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByDisplayValue("2つ目の書きかけ")).toBeTruthy();
  });

  it.each([403, 404])(
    "読み直しが %d なら、前のコメントを残さない",
    async (status) => {
      stubGets([ok(TWO), fail(status)]);
      show("reviewer");
      await screen.findByText("2つ目の質問");
      fireEvent.click(await reloadButton());
      expect(await screen.findByRole("alert")).toBeTruthy();
      expect(screen.queryByText("2つ目の質問")).toBeNull();
    },
  );

  const THREE = like(TWO, {
    version: 3,
    approved_versions: [1, 2, 3],
    threads: [],
  });

  it("版が変わったら、前の版について書いた質問を残さない", async () => {
    stubGets([ok(TWO), ok(THREE)]);
    show("reviewer");
    fireEvent.change(await screen.findByLabelText("質問"), {
      target: { value: "版2についての質問" },
    });
    expect(screen.getByDisplayValue("版2についての質問")).toBeTruthy();
    fireEvent.click(await reloadButton());
    await screen.findByText("版 3 のコメント");
    expect(screen.queryByDisplayValue("版2についての質問")).toBeNull();
  });

  it("上の部品が知らせたら（版の承認など）、読み直す", async () => {
    stubGets([ok(TWO), ok(THREE)]);
    const page = (refresh: number) => (
      <Comments token="t" ecuId={3} role="approver" refresh={refresh} />
    );
    const { rerender } = render(page(0));
    await screen.findByText("版 2 のコメント");
    rerender(page(1));
    expect(await screen.findByText("版 3 のコメント")).toBeTruthy();
  });

  it("最初の読み込みに失敗しても、読み直せる", async () => {
    stubGets([fail(502), ok(TWO)]);
    show("editor");
    await screen.findByRole("alert");
    fireEvent.click(await reloadButton());
    expect(await screen.findByText("2つ目の質問")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("承認済みの版がないときも、読み直せて、失敗したら理由を出す", async () => {
    stubGets([
      ok(
        like(TWO, {
          version: null,
          approved_versions: [],
          items: [],
          threads: [],
        }),
      ),
      fail(502),
      ok(TWO),
    ]);
    show("editor");
    await screen.findByText("承認済みの版がないため、コメントはありません");
    fireEvent.click(await reloadButton());
    expect(await screen.findByRole("alert")).toBeTruthy();
    fireEvent.click(await reloadButton());
    expect(await screen.findByText("2つ目の質問")).toBeTruthy();
  });

  it("本文の改行をそのまま出す見た目の決まりがある", async () => {
    stubApi();
    show("editor");
    const body = await screen.findByText("設計書の3章です");
    expect(body.className).toBe("comment-body");
    const css = readFileSync("src/index.css", "utf8");
    expect(css).toMatch(/\.comment-body\s*\{[^}]*white-space: pre-wrap;/);
  });
});
