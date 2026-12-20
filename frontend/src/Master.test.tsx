// Master.tsx のテスト：会社・ECU・対策項目の一覧と登録、見る権限がないとき
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  type CompanyRow,
  type EcuMasterRow,
  type MeasureItemRow,
  setUnauthorizedHandler,
} from "./api";
import companiesJson from "./fixtures/companies.json";
import ecusJson from "./fixtures/ecus-master.json";
import itemsJson from "./fixtures/measure-items.json";
import { type Loose } from "./like";
import { Master } from "./Master";

// docs/test-plans/SC3-16.md の画面 M1〜M3。応答の形は、API の実際の応答（SC3-30）から取る
const companies = companiesJson satisfies Loose<CompanyRow[]> as CompanyRow[];
const ecus = ecusJson satisfies Loose<EcuMasterRow[]> as EcuMasterRow[];
const items = itemsJson satisfies Loose<MeasureItemRow[]> as MeasureItemRow[];
const supplier = companies.find((c) => c.type === "supplier")!;
const oem = companies.find((c) => c.type === "oem")!;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

type Call = { method: string; url: string; body: unknown };

/** GET は URL ごとの一覧を返す。POST は write の応答 */
const stubApi = (
  write: (call: Call) => Response | Promise<Response> = () => json({}),
  lists: Record<string, unknown> = {},
) => {
  const calls: Call[] = [];
  const data: Record<string, unknown> = {
    "/api/companies": companies,
    "/api/ecus-master": ecus,
    "/api/measure-items": items,
    ...lists,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const call = { method, url: String(input), body };
      calls.push(call);
      if (method !== "GET") return write(call);
      return json(data[String(input)]);
    }),
  );
  return calls;
};

const posts = (calls: Call[]) => calls.filter((c) => c.method === "POST");
const gets = (calls: Call[]) => calls.filter((c) => c.method === "GET");
const set = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const input = (label: string) =>
  screen.getByLabelText<HTMLInputElement>(label).value;

const fillItem = () => {
  set("対策項目の番号", "X-99");
  set("対策項目の名前", "新しい項目");
  set("対策項目の説明", "1行目\n2行目");
  set("並びの番号", "55");
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setUnauthorizedHandler(null);
});

describe("マスタ管理の一覧", () => {
  it("会社・ECU・対策項目の一覧が出る（値は文字として出る）", async () => {
    const odd = { ...supplier, id: 999, name: "<b>太字</b>" };
    stubApi(undefined, { "/api/companies": [...companies, odd] });
    render(<Master token="t" />);
    expect((await screen.findAllByText("<b>太字</b>")).length).toBeGreaterThan(
      0,
    );
    expect(screen.getAllByText(ecus[0]!.part_no).length).toBeGreaterThan(0);
    expect(screen.getByText(items[0]!.code)).toBeTruthy();
    expect(document.querySelector("b")).toBeNull();
  });

  // SC3-17 画面 C3：一覧に出るどの文字も、HTML・プログラムとして動かない
  it("XSS：会社・ECU・対策項目に差し込まれた HTML は文字のまま出て動かない", async () => {
    const attack = (label: string) =>
      `<script>window.__hacked="${label}"</script><img src=x onerror="window.__hacked='${label}'">`;
    stubApi(undefined, {
      "/api/companies": [{ ...supplier, id: 999, name: attack("company") }],
      "/api/ecus-master": [
        {
          ...ecus[0]!,
          supplier_name: attack("supplier"),
          name: attack("ecu"),
          part_no: `DMY-${attack("part")}`,
          vehicle_model: attack("model"),
        },
      ],
      "/api/measure-items": [
        {
          ...items[0]!,
          code: attack("code"),
          title: attack("title"),
          description: attack("description"),
        },
      ],
    });
    const { container } = render(<Master token="t" />);
    expect(
      (await screen.findAllByText(attack("company"), { exact: false })).length,
    ).toBeGreaterThan(0);
    for (const label of [
      "supplier",
      "ecu",
      "part",
      "model",
      "code",
      "title",
      "description",
    ]) {
      expect(
        screen.getAllByText(attack(label), { exact: false }).length,
      ).toBeGreaterThan(0);
    }
    expect((window as { __hacked?: unknown }).__hacked).toBeUndefined();
    expect(container.querySelector("script, img")).toBeNull();
  });

  it("入力の欄の id は、空白を含まず重ならない（HTML の id の決まり）", async () => {
    stubApi();
    const { container } = render(<Master token="t" />);
    await screen.findByLabelText("会社の名前");
    const ids = [...container.querySelectorAll("[id]")].map((e) => e.id);
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(id).not.toMatch(/\s/);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("ECU の会社の選択肢は、サプライヤの会社だけ", async () => {
    stubApi();
    render(<Master token="t" />);
    const select =
      await screen.findByLabelText<HTMLSelectElement>("ECU の会社");
    const names = [...select.options].map((o) => o.textContent);
    expect(names).toContain(supplier.name);
    expect(names).not.toContain(oem.name);
  });

  it("403 なら一覧を出さず、権限がないと伝える（直接開いたシステム管理者でない人）", async () => {
    stubApi();
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => json({ detail: "x" }, 403)),
    );
    render(<Master token="t" />);
    expect(await screen.findByText("この操作の権限がありません")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("401 ならログインし直しの処理を呼ぶ", async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => json({ detail: "x" }, 401)),
    );
    render(<Master token="t" />);
    await waitFor(() => expect(handler).toHaveBeenCalledWith("t"));
  });

  it("通信に失敗したら、そう伝える", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => {
        throw new TypeError("failed");
      }),
    );
    render(<Master token="t" />);
    expect(await screen.findByText(/通信に失敗しました/)).toBeTruthy();
  });
});

describe("会社の登録", () => {
  it("名前だけを送り（種類は送らない）、終わったら一覧を読み直して入力を空にする", async () => {
    const calls = stubApi(() =>
      json({ id: 998, name: "新しい会社", type: "supplier" }),
    );
    render(<Master token="t" />);
    await screen.findByRole("button", { name: "会社を登録" });
    set("会社の名前", "新しい会社");
    fireEvent.click(screen.getByRole("button", { name: "会社を登録" }));
    await waitFor(() => expect(gets(calls)).toHaveLength(6));
    expect(posts(calls)).toEqual([
      { method: "POST", url: "/api/companies", body: { name: "新しい会社" } },
    ]);
    expect(input("会社の名前")).toBe("");
  });

  it("409 なら理由を出し、入力を残す", async () => {
    stubApi(() => json({ detail: "同じものがすでに登録されています" }, 409));
    render(<Master token="t" />);
    await screen.findByRole("button", { name: "会社を登録" });
    set("会社の名前", supplier.name);
    fireEvent.click(screen.getByRole("button", { name: "会社を登録" }));
    expect(
      await screen.findByText("同じものがすでに登録されています"),
    ).toBeTruthy();
    expect(input("会社の名前")).toBe(supplier.name);
  });

  it("送っている間は、登録のボタンを押せない（2回送らない）", async () => {
    let finish: (r: Response) => void = () => {};
    const calls = stubApi(() => new Promise<Response>((r) => (finish = r)));
    render(<Master token="t" />);
    await screen.findByRole("button", { name: "会社を登録" });
    set("会社の名前", "新しい会社");
    const button = screen.getByRole<HTMLButtonElement>("button", {
      name: "会社を登録",
    });
    fireEvent.click(button);
    await waitFor(() => expect(button.disabled).toBe(true));
    fireEvent.click(button);
    // Enter キーなど、ボタンを通らない送信でも2回送らない
    fireEvent.submit(button.closest("form")!);
    await new Promise((r) => setTimeout(r, 20));
    expect(posts(calls)).toHaveLength(1);
    finish(json({ id: 998, name: "新しい会社", type: "supplier" }));
    await waitFor(() => expect(button.disabled).toBe(false));
  });

  it("登録が 403 なら（途中で権限がなくなった）、前に読んだ一覧を消す", async () => {
    stubApi(() => json({ detail: "x" }, 403));
    render(<Master token="t" />);
    await screen.findByRole("button", { name: "会社を登録" });
    set("会社の名前", "新しい会社");
    fireEvent.click(screen.getByRole("button", { name: "会社を登録" }));
    expect(await screen.findByText("この操作の権限がありません")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText(items[0]!.code)).toBeNull();
  });
});

describe("ECU の登録", () => {
  it("選んだ会社の番号と、名前・品番・車種を送る", async () => {
    const calls = stubApi(() => json(ecus[0]));
    render(<Master token="t" />);
    await screen.findByLabelText("ECU の会社");
    set("ECU の会社", String(supplier.id));
    set("ECU の名前", "新しい ECU");
    set("品番", "DMY-Z001");
    set("車種", "架空クーペ");
    fireEvent.click(screen.getByRole("button", { name: "ECU を登録" }));
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    expect(posts(calls)[0]).toEqual({
      method: "POST",
      url: "/api/ecus-master",
      body: {
        supplier_id: supplier.id,
        name: "新しい ECU",
        part_no: "DMY-Z001",
        vehicle_model: "架空クーペ",
      },
    });
    await waitFor(() => expect(input("品番")).toBe(""));
  });

  it("422 なら理由を出し、入力を残す", async () => {
    stubApi(() =>
      json({ detail: "品番の前後の空白と、連続した空白は使えません" }, 422),
    );
    render(<Master token="t" />);
    await screen.findByLabelText("ECU の会社");
    set("ECU の名前", "新しい ECU");
    set("品番", " DMY ");
    set("車種", "架空クーペ");
    fireEvent.click(screen.getByRole("button", { name: "ECU を登録" }));
    expect(
      await screen.findByText("品番の前後の空白と、連続した空白は使えません"),
    ).toBeTruthy();
    expect(input("品番")).toBe(" DMY ");
  });
});

describe("対策項目の登録", () => {
  it("確かめの表示で「はい」のあとにだけ送る（数値の並びの番号）", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const calls = stubApi(() => json(items[0]));
    render(<Master token="t" />);
    await screen.findByText(items[0]!.code);
    fillItem();
    fireEvent.click(screen.getByRole("button", { name: "対策項目を登録" }));
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]![0]).toContain("すべての ECU");
    expect(posts(calls)[0]!.body).toEqual({
      code: "X-99",
      title: "新しい項目",
      description: "1行目\n2行目",
      sort_order: 55,
    });
  });

  it("確かめの表示で「いいえ」なら送らず、入力を残す", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    const calls = stubApi();
    render(<Master token="t" />);
    await screen.findByText(items[0]!.code);
    fillItem();
    fireEvent.click(screen.getByRole("button", { name: "対策項目を登録" }));
    await new Promise((r) => setTimeout(r, 20));
    expect(posts(calls)).toHaveLength(0);
    expect(input("対策項目の番号")).toBe("X-99");
  });

  it("登録のあとの読み直しに失敗したら、登録は終わったと分かるように伝える", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    let reads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input, init) => {
        if ((init?.method ?? "GET") !== "GET") return json(items[0]);
        reads += 1;
        if (reads > 3) throw new TypeError("failed");
        const url = String(input);
        return json(
          url === "/api/companies"
            ? companies
            : url === "/api/ecus-master"
              ? ecus
              : items,
        );
      }),
    );
    render(<Master token="t" />);
    await screen.findByText(items[0]!.code);
    fillItem();
    fireEvent.click(screen.getByRole("button", { name: "対策項目を登録" }));
    expect(await screen.findByText(/操作は終わりました/)).toBeTruthy();
  });
});
