// VersionDiff.tsx のテスト：版の差分の表と、それを使う画面（承認の前・メーカーのコメント）
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AssessmentForm } from "./AssessmentForm";
import type {
  AssessmentView,
  CommentsView,
  EntryOut,
  VersionView,
} from "./api";
import { Comments } from "./Comments";
import { like } from "./like";

// docs/test-plans/SC3-17.md の B（画面 B1・B2）。前の承認済みの版との差分と、前の版のコメント

const entry = (
  item_id: number,
  title: string,
  status: EntryOut["status"],
  evidence: string | null,
): EntryOut => ({
  item_id,
  code: `C${item_id}`,
  title,
  status,
  evidence,
  planned_date: null,
});

const PENDING: AssessmentView = {
  assessment: { id: 9, version: 3, status: "pending", reject_reason: null },
  entries: [
    entry(1, "セキュアブート", "done", "ROM の公開鍵で署名を検証"),
    entry(2, "メッセージ認証", "done", "SecOC を実装"),
    entry(3, "デバッグ口の無効化", "not_applicable", "口がない"),
  ],
  can_approve: true,
  can_reject: true,
  approved_versions: [1, 2],
  revision: "0".repeat(64),
};

const V2: VersionView = {
  version: 2,
  approved_at: "2026-11-30T01:00:00Z",
  entries: [
    entry(1, "セキュアブート", "done", "ROM の公開鍵で署名を検証"),
    entry(2, "メッセージ認証", "in_progress", "設計中"),
    // 版 2 のあとに登録した項目は空
    entry(3, "デバッグ口の無効化", null, null),
  ],
};

const thread = (id: number, body: string, unread: boolean) => ({
  id,
  kind: "question" as const,
  item_id: null,
  body,
  company_name: "架空自動車 株式会社",
  created_at: "2026-11-29T08:00:00Z",
  unread,
  answers: [],
});

const commentsOf = (
  version: number,
  body: string,
  unread: boolean,
): CommentsView => ({
  ecu_name: "ゲートウェイ ECU",
  part_no: "DMY-A001",
  version,
  items: [{ id: 1, code: "C1", title: "セキュアブート" }],
  threads: [thread(version * 10, body, unread)],
  approved_versions: [1, 2],
});

type Call = { url: string; method: string };

/** URL ごとに応答を返す fetch。知らない URL は 404 */
const stubRoutes = (routes: Record<string, unknown>) => {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? "GET" });
      if (url in routes) return new Response(JSON.stringify(routes[url]));
      if (url.endsWith("/read"))
        return new Response(JSON.stringify({ unread_count: 0 }));
      return new Response(JSON.stringify({ detail: "見つかりません" }), {
        status: 404,
      });
    }),
  );
  return calls;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("画面 B1：承認者は、前の承認済みの版との差分を見て承認する", () => {
  it("承認待ちの版で、前の承認済みの版（いちばん新しいもの）との差分を出し、変わった行に印を付ける", async () => {
    const calls = stubRoutes({
      "/api/ecus/12/assessment": PENDING,
      "/api/ecus/12/versions/2": V2,
    });
    render(<AssessmentForm token="5" ecuId={12} role="approver" />);
    const table = await screen.findByRole("table", {
      name: "前の承認済みの版（版 2）との差分",
    });
    const row = (title: string) =>
      within(table).getByRole("row", { name: new RegExp(`^${title}`) });
    // 変わっていない行には印がない
    expect(within(row("セキュアブート")).queryByText("変更あり")).toBeNull();
    // 状態と根拠の前と今を並べ、印を付ける
    const changed = row("メッセージ認証");
    expect(within(changed).getByText("対応中")).toBeTruthy();
    expect(within(changed).getByText("対応済み")).toBeTruthy();
    expect(within(changed).getByText("設計中")).toBeTruthy();
    expect(within(changed).getByText("SecOC を実装")).toBeTruthy();
    expect(within(changed).getByText("変更あり")).toBeTruthy();
    // 前の版になかった項目は「（なし）」で、変更あり
    const added = row("デバッグ口の無効化");
    // 前の状態・前の根拠と、前と今の予定日（どちらの版も予定日なし）
    expect(within(added).getAllByText("（なし）").length).toBe(4);
    expect(within(added).getByText("変更あり")).toBeTruthy();
    expect(calls.map((c) => c.url)).toContain("/api/ecus/12/versions/2");
  });

  it("前の承認済みの版がなければ「初めての承認」と出し、版の API を呼ばない", async () => {
    const calls = stubRoutes({
      "/api/ecus/12/assessment": like(PENDING, {
        assessment: { ...PENDING.assessment!, version: 1 },
        approved_versions: [],
      }),
    });
    render(<AssessmentForm token="5" ecuId={12} role="approver" />);
    await screen.findByText("初めての承認です（前の承認済みの版はありません）");
    expect(calls.some((c) => c.url.includes("/versions/"))).toBe(false);
  });

  it("入力者には差分を出さない（承認する人のための表）", async () => {
    const calls = stubRoutes({
      "/api/ecus/12/assessment": PENDING,
      "/api/ecus/12/versions/2": V2,
    });
    render(<AssessmentForm token="5" ecuId={12} role="editor" />);
    await screen.findByText("版 3：承認待ち");
    expect(screen.queryByText(/との差分/)).toBeNull();
    expect(calls.some((c) => c.url.includes("/versions/"))).toBe(false);
  });

  it("対応予定日だけが変わった行にも印を付け、前と今の予定日を出す（レビュー1回目）", async () => {
    const planned = (date: string): EntryOut => ({
      ...entry(1, "セキュアブート", "in_progress", "設計中"),
      planned_date: date,
    });
    stubRoutes({
      "/api/ecus/12/assessment": {
        ...PENDING,
        entries: [planned("2027-06-30")],
      },
      "/api/ecus/12/versions/2": { ...V2, entries: [planned("2026-12-31")] },
    });
    render(<AssessmentForm token="5" ecuId={12} role="approver" />);
    const table = await screen.findByRole("table", {
      name: "前の承認済みの版（版 2）との差分",
    });
    const row = within(table).getByRole("row", { name: /^セキュアブート/ });
    expect(within(row).getByText("2026-12-31")).toBeTruthy();
    expect(within(row).getByText("2027-06-30")).toBeTruthy();
    expect(within(row).getByText("変更あり")).toBeTruthy();
  });

  it("前の版が読めなかったら理由を出し、「読み直す」で読み直せる（レビュー1回目）", async () => {
    const user = userEvent.setup();
    let fail = true;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url === "/api/ecus/12/assessment")
          return new Response(JSON.stringify(PENDING));
        if (fail) return new Response("{}", { status: 500 });
        return new Response(JSON.stringify(V2));
      }),
    );
    render(<AssessmentForm token="5" ecuId={12} role="approver" />);
    await screen.findByText("前の承認済みの版を読めませんでした");
    fail = false;
    await user.click(screen.getByRole("button", { name: "読み直す" }));
    await screen.findByRole("table", {
      name: "前の承認済みの版（版 2）との差分",
    });
  });

  it("前の版が読めなくても、承認の操作は残し、理由を出す", async () => {
    stubRoutes({ "/api/ecus/12/assessment": PENDING });
    render(<AssessmentForm token="5" ecuId={12} role="approver" />);
    await screen.findByText("前の承認済みの版を読めませんでした");
    expect(screen.getByRole("button", { name: "承認" })).toBeTruthy();
  });
});

describe("画面 B2：メーカーは承認済みの版を選んで、その版のコメントを読む", () => {
  const routes = {
    "/api/ecus/3/comments": commentsOf(2, "最新の版への質問", true),
    "/api/ecus/3/comments?version=1": commentsOf(1, "前の版への質問", false),
    "/api/ecus/3/versions/2": V2,
    "/api/ecus/3/versions/1": {
      ...V2,
      version: 1,
      entries: [
        entry(1, "セキュアブート", "in_progress", "検討中"),
        entry(2, "メッセージ認証", "in_progress", "設計中"),
        entry(3, "デバッグ口の無効化", null, null),
      ],
    },
  };

  it("前の版を選ぶと、その版のコメントだけを出し、書く欄と既読を出さない。最新に戻すと出る", async () => {
    const user = userEvent.setup();
    const calls = stubRoutes(routes);
    render(<Comments token="t" ecuId={3} role="reviewer" />);
    await screen.findByText("最新の版への質問");
    expect(screen.getByRole("textbox", { name: "質問" })).toBeTruthy();
    const reads = () => calls.filter((c) => c.url.endsWith("/read")).length;
    await waitFor(() => expect(reads()).toBe(1));

    await user.selectOptions(screen.getByRole("combobox", { name: "版" }), "1");
    await screen.findByText("前の版への質問");
    expect(screen.queryByText("最新の版への質問")).toBeNull();
    expect(
      screen.getByText("前の版は読むだけです（コメントは最新の版に書きます）"),
    ).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "質問" })).toBeNull();
    expect(calls.map((c) => c.url)).toContain("/api/ecus/3/comments?version=1");
    expect(reads()).toBe(1);

    await user.selectOptions(screen.getByRole("combobox", { name: "版" }), "2");
    await screen.findByText("最新の版への質問");
    expect(screen.getByRole("textbox", { name: "質問" })).toBeTruthy();
  });

  it("最新に戻す読み込みが失敗しても、出ている前の版の下に書く欄を出さない（レビュー1回目）", async () => {
    const user = userEvent.setup();
    let latestFails = false;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url === "/api/ecus/3/comments" && latestFails)
          return new Response("{}", { status: 500 });
        if (url in routes)
          return new Response(
            JSON.stringify(routes[url as keyof typeof routes]),
          );
        return new Response(JSON.stringify({ unread_count: 0 }));
      }),
    );
    render(<Comments token="t" ecuId={3} role="approver" />);
    await screen.findByText("最新の版への質問");
    await user.selectOptions(screen.getByRole("combobox", { name: "版" }), "1");
    await screen.findByText("前の版への質問");
    latestFails = true;
    await user.selectOptions(screen.getByRole("combobox", { name: "版" }), "2");
    await screen.findByRole("alert");
    // 出ているのは前の版のまま。回答の欄は出さず、選ぶ欄も出ている版を示す
    expect(screen.getByText("前の版への質問")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: /^回答/ })).toBeNull();
    expect(
      (screen.getByRole("combobox", { name: "版" }) as HTMLSelectElement).value,
    ).toBe("1");
  });

  it("「最新のコメントを表示」は、前の版を選んでいても最新の版を読む（レビュー1回目）", async () => {
    const user = userEvent.setup();
    const calls = stubRoutes(routes);
    render(<Comments token="t" ecuId={3} role="reviewer" />);
    await screen.findByText("最新の版への質問");
    await user.selectOptions(screen.getByRole("combobox", { name: "版" }), "1");
    await screen.findByText("前の版への質問");
    await user.click(
      screen.getByRole("button", { name: "最新のコメントを表示" }),
    );
    await screen.findByText("最新の版への質問");
    expect(calls.at(-1)?.url.startsWith("/api/ecus/3/comments")).toBe(true);
    expect(screen.getByRole("textbox", { name: "質問" })).toBeTruthy();
  });

  it("承認者も、前の版の質問には回答の欄を出さない", async () => {
    const user = userEvent.setup();
    stubRoutes(routes);
    render(<Comments token="t" ecuId={3} role="approver" />);
    await screen.findByText("最新の版への質問");
    expect(screen.getByRole("textbox", { name: /^回答/ })).toBeTruthy();
    await user.selectOptions(screen.getByRole("combobox", { name: "版" }), "1");
    await screen.findByText("前の版への質問");
    expect(screen.queryByRole("textbox", { name: /^回答/ })).toBeNull();
  });

  it("承認済みの版が1つだけなら、版を選ぶ欄を出さない", async () => {
    stubRoutes({
      "/api/ecus/3/comments": {
        ...commentsOf(1, "ただ1つの版への質問", false),
        approved_versions: [1],
      },
    });
    render(<Comments token="t" ecuId={3} role="reviewer" />);
    await screen.findByText("ただ1つの版への質問");
    expect(screen.queryByRole("combobox", { name: "版" })).toBeNull();
  });

  it("メーカーには、最新の版と1つ前の版の差分を出す。サプライヤには出さない", async () => {
    stubRoutes(routes);
    const { unmount } = render(
      <Comments token="t" ecuId={3} role="reviewer" />,
    );
    const table = await screen.findByRole("table", {
      name: "版 1 と版 2 の差分",
    });
    const row = within(table).getByRole("row", { name: /^セキュアブート/ });
    expect(within(row).getByText("変更あり")).toBeTruthy();
    expect(within(row).getByText("検討中")).toBeTruthy();
    unmount();
    stubRoutes(routes);
    render(<Comments token="t" ecuId={3} role="approver" />);
    await screen.findByText("最新の版への質問");
    expect(screen.queryByText(/の差分/)).toBeNull();
  });
});

// SC3-17 画面 C3：差分の表に出るどの文字も、HTML・プログラムとして動かない
describe("画面 C3：差分の表の XSS", () => {
  afterEach(() => {
    delete (window as { __hacked?: unknown }).__hacked;
  });

  it("項目名・前と今の根拠に差し込まれた HTML は文字のまま出て動かない", async () => {
    const attack = (label: string) =>
      `<script>window.__hacked="${label}"</script><img src=x onerror="window.__hacked='${label}'">`;
    stubRoutes({
      "/api/ecus/12/assessment": {
        ...PENDING,
        entries: [entry(1, attack("title"), "done", attack("now"))],
      },
      "/api/ecus/12/versions/2": {
        ...V2,
        entries: [entry(1, attack("title"), "in_progress", attack("before"))],
      },
    });
    const { container } = render(
      <AssessmentForm token="5" ecuId={12} role="approver" />,
    );
    const table = await screen.findByRole("table", {
      name: "前の承認済みの版（版 2）との差分",
    });
    for (const label of ["title", "now", "before"]) {
      expect(
        within(table).getAllByText(attack(label), { exact: false }).length,
      ).toBeGreaterThan(0);
    }
    expect((window as { __hacked?: unknown }).__hacked).toBeUndefined();
    expect(container.querySelector("script, img")).toBeNull();
  });
});
