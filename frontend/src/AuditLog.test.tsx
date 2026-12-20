// AuditLog.tsx のテスト：監査ログの表の中身、続きの読み込み、見る権限がないとき
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  type AuditLogPage,
  type AuditLogRow,
  auditActionLabel,
  setUnauthorizedHandler,
} from "./api";
import { AuditLog } from "./AuditLog";
import pageJson from "./fixtures/audit-logs.json";
import { type Loose } from "./like";

// docs/test-plans/SC3-16.md の画面 L1・L2。応答の形は、API の実際の応答（SC3-30）から取る
const page = pageJson satisfies Loose<AuditLogPage> as AuditLogPage;
const [unknownAction, withUser, withoutUser] = page.items;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

const row = (id: number, over: Partial<AuditLogRow> = {}): AuditLogRow => ({
  ...withUser,
  id,
  target: `assessment:${id}`,
  ...over,
});

/** URL ごとの応答。呼んだ URL を返す */
const stubApi = (byUrl: Record<string, () => Response | Promise<Response>>) => {
  const urls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      urls.push(url);
      const reply = byUrl[url];
      if (reply === undefined) throw new Error(`知らない URL：${url}`);
      return reply();
    }),
  );
  return urls;
};

const more = () => screen.queryByRole("button", { name: "続きを読む" });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setUnauthorizedHandler(null);
});

describe("監査ログの一覧（L1）", () => {
  it("日時は日本時間、した人・会社・操作の日本語の名前・対象・IP が出る", async () => {
    stubApi({ "/api/audit-logs": () => json(page) });
    render(<AuditLog token="t" />);
    const cells = (await screen.findAllByRole("row")).map((r) =>
      [...r.querySelectorAll("td")].map((c) => c.textContent),
    );
    expect(cells.slice(1)).toEqual([
      [
        "2026/12/2 10:02:03",
        `${unknownAction.user!.email}（${unknownAction.user!.company_name}）`,
        "future_action",
        "x:1",
        "",
      ],
      [
        "2026/12/2 10:02:03",
        `${withUser.user!.email}（${withUser.user!.company_name}）`,
        "下書きの保存",
        "assessment:1",
        "203.0.113.7",
      ],
      ["2026/12/2 10:02:03", "（なし）", "ログインの失敗", "user:unknown", ""],
    ]);
    expect(withoutUser.user).toBeNull();
    expect(more()).toBeNull(); // 続きがなければボタンは出ない
  });

  it("値は文字として出る（HTML として動かない）。知らない action の名前も同じ", async () => {
    const odd = row(9, {
      action: "<img src=x onerror=alert(1)>",
      target: "<b>太字</b>",
      user: { id: 1, email: "<i>a</i>@example.com", company_name: "<u>社</u>" },
    });
    stubApi({
      "/api/audit-logs": () => json({ items: [odd], next_before_id: null }),
    });
    const { container } = render(<AuditLog token="t" />);
    expect(await screen.findByText("<b>太字</b>")).toBeTruthy();
    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeTruthy();
    expect(screen.getByText("<i>a</i>@example.com（<u>社</u>）")).toBeTruthy();
    expect(container.querySelector("b, img, i, u")).toBeNull();
  });

  it("ログインの停止に、日本語の名前を出す（SC3-36）", () => {
    expect(auditActionLabel("login_locked")).toBe(
      "ログインの停止（続けて10回の失敗）",
    );
  });

  it("止めを解いたことに、日本語の名前を出す（SC3-92）", () => {
    expect(auditActionLabel("login_unlocked")).toBe("ログインの止めの解除");
  });

  it("名前の表の持ち物でない action（constructor など）は、そのまま出る", async () => {
    stubApi({
      "/api/audit-logs": () =>
        json({
          items: [
            row(2, { action: "constructor" }),
            row(1, { action: "toString" }),
          ],
          next_before_id: null,
        }),
    });
    render(<AuditLog token="t" />);
    expect(await screen.findByText("constructor")).toBeTruthy();
    expect(screen.getByText("toString")).toBeTruthy();
  });

  it("0件なら、まだないと伝える（表もボタンも出さない）", async () => {
    stubApi({
      "/api/audit-logs": () => json({ items: [], next_before_id: null }),
    });
    render(<AuditLog token="t" />);
    expect(await screen.findByText("監査ログはまだありません")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(more()).toBeNull();
  });

  it("403 なら一覧を出さず、権限がないと伝える（直接開いたシステム管理者でない人）", async () => {
    stubApi({ "/api/audit-logs": () => json({ detail: "x" }, 403) });
    render(<AuditLog token="t" />);
    expect(await screen.findByText("この操作の権限がありません")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    // 「0件」と取り違えない（見る権限がないのと、ログがないのは別のこと）
    expect(screen.queryByText("監査ログはまだありません")).toBeNull();
  });

  it("401 ならログインし直しの処理を呼ぶ", async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    stubApi({ "/api/audit-logs": () => json({ detail: "x" }, 401) });
    render(<AuditLog token="t" />);
    await waitFor(() => expect(handler).toHaveBeenCalledWith("t"));
  });

  it("通信に失敗したら、そう伝える", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => {
        throw new TypeError("failed");
      }),
    );
    render(<AuditLog token="t" />);
    expect(await screen.findByText(/通信に失敗しました/)).toBeTruthy();
  });

  it("最初の読み込みに失敗しても、「読み直す」で読み直せる（理由は消える）", async () => {
    let fail = true;
    stubApi({
      "/api/audit-logs": () => {
        if (fail) throw new TypeError("failed");
        return json(page);
      },
    });
    render(<AuditLog token="t" />);
    expect(await screen.findByText(/通信に失敗しました/)).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "読み直す" }));
    expect(await screen.findByText("user:unknown")).toBeTruthy();
    expect(screen.queryByText(/通信に失敗しました/)).toBeNull();
    expect(screen.queryByRole("button", { name: "読み直す" })).toBeNull();
  });
});

describe("続きを読む（L2）", () => {
  const first = { items: [row(5), row(4)], next_before_id: 4 };
  const second = { items: [row(3), row(2)], next_before_id: 2 };
  const last = { items: [row(1)], next_before_id: null };

  it("前のページの最後の番号で続きを読み、下に足す。終わりでボタンが消える", async () => {
    const urls = stubApi({
      "/api/audit-logs": () => json(first),
      "/api/audit-logs?before_id=4": () => json(second),
      "/api/audit-logs?before_id=2": () => json(last),
    });
    render(<AuditLog token="t" />);
    fireEvent.click(await screen.findByRole("button", { name: "続きを読む" }));
    expect(await screen.findByText("assessment:2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "続きを読む" }));
    expect(await screen.findByText("assessment:1")).toBeTruthy();
    const targets = screen
      .getAllByRole("row")
      .slice(1)
      .map((r) => r.querySelectorAll("td")[3].textContent);
    expect(targets).toEqual([5, 4, 3, 2, 1].map((i) => `assessment:${i}`));
    expect(more()).toBeNull();
    expect(urls).toEqual([
      "/api/audit-logs",
      "/api/audit-logs?before_id=4",
      "/api/audit-logs?before_id=2",
    ]);
  });

  it("読んでいる間は押せない（2回読まない）", async () => {
    let release: (r: Response) => void = () => {};
    const urls = stubApi({
      "/api/audit-logs": () => json(first),
      "/api/audit-logs?before_id=4": () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    });
    render(<AuditLog token="t" />);
    const button = await screen.findByRole("button", { name: "続きを読む" });
    fireEvent.click(button);
    await waitFor(() =>
      expect((button as HTMLButtonElement).disabled).toBe(true),
    );
    fireEvent.click(button);
    expect(urls.filter((u) => u.includes("before_id"))).toHaveLength(1);
    release(json(last));
    expect(await screen.findByText("assessment:1")).toBeTruthy();
  });

  it("続きの読み込みに失敗したら理由を出し、読んだ行は残し、もう一度押せる", async () => {
    let fail = true;
    stubApi({
      "/api/audit-logs": () => json(first),
      "/api/audit-logs?before_id=4": () => {
        if (fail) throw new TypeError("failed");
        return json(last);
      },
    });
    render(<AuditLog token="t" />);
    fireEvent.click(await screen.findByRole("button", { name: "続きを読む" }));
    expect(await screen.findByText(/通信に失敗しました/)).toBeTruthy();
    expect(screen.getByText("assessment:5")).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "続きを読む" }));
    expect(await screen.findByText("assessment:1")).toBeTruthy();
    expect(screen.queryByText(/通信に失敗しました/)).toBeNull();
  });

  it("続きが 403 なら（途中で権限がなくなった）、読んだ行を消す", async () => {
    stubApi({
      "/api/audit-logs": () => json(first),
      "/api/audit-logs?before_id=4": () => json({ detail: "x" }, 403),
    });
    render(<AuditLog token="t" />);
    fireEvent.click(await screen.findByRole("button", { name: "続きを読む" }));
    expect(await screen.findByText("この操作の権限がありません")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(more()).toBeNull();
  });
});
