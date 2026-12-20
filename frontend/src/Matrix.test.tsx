// Matrix.tsx のテスト：一括確認マトリクスの表・絞り込み・CSV。行の中の確認の操作は ReviewCell.test.tsx
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MatrixView } from "./api";
import matrixJson from "./fixtures/matrix.json";
import { like } from "./like";
import { Matrix } from "./Matrix";

// docs/test-plans/SC3-11.md の #12〜#16。応答の形は、API の実際の応答（SC3-30）から取る
const real = matrixJson as MatrixView;
const ITEMS = [
  like(real.items[0]!, { id: 11, code: "SB", title: "セキュアブート" }),
  like(real.items[1]!, { id: 12, code: "SECOC", title: "メッセージ認証" }),
];

const row = (
  over: Partial<MatrixView["rows"][number]>,
): MatrixView["rows"][number] =>
  like(
    like(real.rows[0]!, {
      ecu_id: 1,
      supplier_id: 100,
      supplier_name: "架空電装 A 社",
      ecu_name: "ゲートウェイ ECU",
      part_no: "DMY-A001",
      vehicle_model: "架空セダン",
      version: 1,
      review_status: "unreviewed",
      unread_count: 0,
      cells: [
        { item_id: 11, status: "done" },
        { item_id: 12, status: "in_progress" },
      ],
    }),
    over,
  );

const SAMPLE: MatrixView = {
  items: ITEMS,
  rows: [
    row({}),
    row({
      ecu_id: 2,
      part_no: "DMY-A002",
      ecu_name: "ボディ ECU",
      version: 2,
      review_status: "confirmed",
      cells: [
        { item_id: 11, status: "not_done" },
        { item_id: 12, status: "not_applicable" },
      ],
    }),
    row({
      ecu_id: 3,
      supplier_id: 200,
      supplier_name: "架空電装 B 社",
      part_no: "DMY-B001",
      ecu_name: "ブレーキ ECU",
      review_status: "change_requested",
    }),
    row({
      ecu_id: 4,
      supplier_id: 200,
      supplier_name: "架空電装 B 社",
      part_no: "DMY-B004",
      ecu_name: "メーター ECU",
      version: null,
      review_status: null,
      cells: [
        { item_id: 11, status: null },
        { item_id: 12, status: null },
      ],
    }),
  ],
};

const stubFetch = (status: number, body: unknown) => {
  const fetchMock = vi.fn<typeof fetch>(
    async () => new Response(JSON.stringify(body), { status }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

/** 偽の API：問い合わせの条件で SAMPLE を絞って返す（決めた意味 Q・R。画面の確かめ用） */
const serveMatrix = async (input: RequestInfo | URL): Promise<Response> => {
  const url = new URL(String(input), "http://localhost");
  const supplier = url.searchParams.get("supplier_id");
  const review = url.searchParams.get("review_status");
  const item = url.searchParams.get("item_status");
  const rows = SAMPLE.rows.filter(
    (r) =>
      (supplier === null || String(r.supplier_id) === supplier) &&
      (review === null || r.review_status === review) &&
      (item === null || r.cells.some((c) => c.status === item)),
  );
  return new Response(JSON.stringify({ ...SAMPLE, rows }), { status: 200 });
};

const stubMatrixServer = () => {
  const fetchMock = vi.fn<typeof fetch>(serveMatrix);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

/** 最後に読んだ /api/matrix の問い合わせの文字（? のあと） */
const lastQuery = (fetchMock: ReturnType<typeof vi.fn<typeof fetch>>) => {
  const calls = fetchMock.mock.calls.filter(([u]) =>
    String(u).startsWith("/api/matrix"),
  );
  const url = String(calls.at(-1)![0]);
  return url.includes("?") ? url.slice(url.indexOf("?") + 1) : "";
};

const renderMatrix = () =>
  render(
    <MemoryRouter>
      <Matrix token="2" />
    </MemoryRouter>,
  );

/** 表の本文の行（見出しの行を除く）の品番 */
const partNos = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((tr) => within(tr).queryByText(/^DMY-/)?.textContent);

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as { __hacked?: unknown }).__hacked;
});

describe("一括確認マトリクス", () => {
  it("#12 見出しに対策項目、行に ECU、セルに状態と確認状況の文字が出る", async () => {
    const fetchMock = stubFetch(200, SAMPLE);
    renderMatrix();
    const table = await screen.findByRole("table");
    expect(fetchMock).toHaveBeenCalledWith("/api/matrix", expect.anything());
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
    expect(headers).toEqual(expect.arrayContaining(ITEMS.map((i) => i.title)));
    const first = screen.getByText("DMY-A001").closest("tr")!;
    expect(within(first).getByText("架空電装 A 社")).toBeTruthy();
    expect(within(first).getByText("ゲートウェイ ECU")).toBeTruthy();
    expect(within(first).getByText("版 1")).toBeTruthy();
    expect(within(first).getByText("未確認")).toBeTruthy();
    expect(within(first).getByText("対応済み")).toBeTruthy();
    expect(within(first).getByText("対応中")).toBeTruthy();
    const second = screen.getByText("DMY-A002").closest("tr")!;
    expect(within(second).getByText("確認完了")).toBeTruthy();
    expect(within(second).getByText("未対応")).toBeTruthy();
    expect(within(second).getByText("対象外")).toBeTruthy();
    const third = screen.getByText("DMY-B001").closest("tr")!;
    expect(within(third).getByText("修正依頼中")).toBeTruthy();
  });

  it("#13 承認済みの版がない ECU の行に「承認済みの版なし」と出る", async () => {
    stubFetch(200, SAMPLE);
    renderMatrix();
    await screen.findByRole("table");
    const tr = screen.getByText("DMY-B004").closest("tr")!;
    expect(within(tr).getByText("承認済みの版なし")).toBeTruthy();
  });

  // SC3-17 画面 C1：絞り込みは API に条件を渡して読み直す（決めたこと Q）。画面では絞らない
  it("画面 C1 条件を変えると、その条件で API を読み直し、応答の行をそのまま出す", async () => {
    const fetchMock = stubMatrixServer();
    renderMatrix();
    await screen.findByRole("table");
    expect(partNos()).toEqual(["DMY-A001", "DMY-A002", "DMY-B001", "DMY-B004"]);
    expect(lastQuery(fetchMock)).toBe("");

    const supplier = screen.getByLabelText("サプライヤ");
    const review = screen.getByLabelText("確認状況");
    const item = screen.getByLabelText("状態");
    expect(
      within(item)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["すべて", "対応済み", "対応中", "未対応", "対象外"]);

    fireEvent.change(supplier, { target: { value: "200" } });
    await waitFor(() => expect(partNos()).toEqual(["DMY-B001", "DMY-B004"]));
    expect(lastQuery(fetchMock)).toBe("supplier_id=200");
    // 絞ったあとも、選択肢のサプライヤは減らない（ほかの会社に切り替えられる）
    expect(
      within(supplier)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["すべて", "架空電装 A 社", "架空電装 B 社"]);

    fireEvent.change(supplier, { target: { value: "" } });
    fireEvent.change(review, { target: { value: "unreviewed" } });
    await waitFor(() => expect(partNos()).toEqual(["DMY-A001"]));
    expect(lastQuery(fetchMock)).toBe("review_status=unreviewed");

    fireEvent.change(review, { target: { value: "" } });
    fireEvent.change(item, { target: { value: "not_done" } });
    await waitFor(() => expect(partNos()).toEqual(["DMY-A002"]));
    expect(lastQuery(fetchMock)).toBe("item_status=not_done");

    // 組み合わせ
    fireEvent.change(item, { target: { value: "" } });
    fireEvent.change(supplier, { target: { value: "200" } });
    fireEvent.change(review, { target: { value: "change_requested" } });
    await waitFor(() => expect(partNos()).toEqual(["DMY-B001"]));
    expect(lastQuery(fetchMock)).toBe(
      "supplier_id=200&review_status=change_requested",
    );

    // 当たらない
    fireEvent.change(review, { target: { value: "confirmed" } });
    expect(await screen.findByText("該当なし")).toBeTruthy();

    // 「すべて」に戻す
    fireEvent.change(supplier, { target: { value: "" } });
    fireEvent.change(review, { target: { value: "" } });
    await waitFor(() =>
      expect(partNos()).toEqual([
        "DMY-A001",
        "DMY-A002",
        "DMY-B001",
        "DMY-B004",
      ]),
    );
    expect(lastQuery(fetchMock)).toBe("");
  });

  it("画面 C1 画面は受け取った行で絞らない（API が返した行は全部出す）", async () => {
    // API が条件に合わない行を返しても、画面は出す（決まりは API の1か所に持つ）
    const fetchMock = stubFetch(200, SAMPLE);
    renderMatrix();
    await screen.findByRole("table");
    fireEvent.change(screen.getByLabelText("サプライヤ"), {
      target: { value: "200" },
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(partNos()).toEqual(["DMY-A001", "DMY-A002", "DMY-B001", "DMY-B004"]);
  });

  // SC3-17 画面 C2：CSV のボタン
  it("画面 C2 CSV のボタンは今の条件で matrix.csv を読み、保存させる。送っている間は押せない", async () => {
    const fetchMock = stubMatrixServer();
    let release: (r: Response) => void = () => {};
    fetchMock.mockImplementationOnce(serveMatrix); // 最初の表
    renderMatrix();
    await screen.findByRole("table");
    fireEvent.change(screen.getByLabelText("サプライヤ"), {
      target: { value: "200" },
    });
    await waitFor(() => expect(partNos()).toEqual(["DMY-B001", "DMY-B004"]));

    const created = vi.fn(() => "blob:matrix");
    const revoked = vi.fn();
    vi.stubGlobal(
      "URL",
      Object.assign(URL, {
        createObjectURL: created,
        revokeObjectURL: revoked,
      }),
    );
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    fetchMock.mockImplementationOnce(
      () => new Promise<Response>((resolve) => (release = resolve)),
    );
    const button = screen.getByRole("button", { name: "CSV を出力" });
    fireEvent.click(button);
    await waitFor(() => expect(button).toHaveProperty("disabled", true));
    const [url, init] = fetchMock.mock.calls.at(-1)!;
    expect(String(url)).toBe("/api/matrix.csv?supplier_id=200");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer 2");

    release(new Response('﻿"会社"\r\n', { status: 200 }));
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    expect(created).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    const anchor = click.mock.contexts[0] as HTMLAnchorElement;
    expect(anchor.download).toBe("matrix.csv");
    expect(anchor.href).toBe("blob:matrix");
    // 取り消しはクリックの少しあと（レビュー1回目の1）
    await waitFor(() => expect(revoked).toHaveBeenCalledWith("blob:matrix"), {
      timeout: 3000,
    });
  });

  // SC3-17 レビュー1回目の1・3：ブラウザによっては、クリックのあとで保存のための読み込みが始まる。
  // 一時的な住所をすぐ取り消すと保存されない。また、画面に置いていないリンクの click を無視するブラウザがある
  it("画面 C2 保存のリンクは画面に置いてから押し、一時的な住所はクリックのあとで取り消す", async () => {
    stubMatrixServer();
    renderMatrix();
    await screen.findByRole("table");
    const created = vi.fn(() => "blob:matrix");
    const revoked = vi.fn();
    vi.stubGlobal(
      "URL",
      Object.assign(URL, {
        createObjectURL: created,
        revokeObjectURL: revoked,
      }),
    );
    let connectedAtClick: boolean | null = null;
    let revokedAtClick = -1;
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        connectedAtClick = this.isConnected;
        revokedAtClick = revoked.mock.calls.length;
      });
    fireEvent.click(screen.getByRole("button", { name: "CSV を出力" }));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(connectedAtClick).toBe(true);
    // クリックのその場では取り消さない
    expect(revokedAtClick).toBe(0);
    expect(revoked).not.toHaveBeenCalled();
    // 少しあとに取り消す（一時的な住所を残し続けない）。リンクも画面から外す
    await waitFor(() => expect(revoked).toHaveBeenCalledWith("blob:matrix"), {
      timeout: 3000,
    });
    const anchor = click.mock.contexts[0] as HTMLAnchorElement;
    expect(anchor.isConnected).toBe(false);
  });

  // SC3-17 レビュー1回目の2：条件を変えた取り直しの間・失敗のとき、前の条件の行を新しい条件の下に出さない
  it("画面 C1 条件を変えた取り直しが失敗したら、前の条件の行を出さない", async () => {
    const fetchMock = stubMatrixServer();
    renderMatrix();
    await screen.findByRole("table");
    let fail: (r: Response) => void = () => {};
    fetchMock.mockImplementationOnce(
      () => new Promise<Response>((resolve) => (fail = resolve)),
    );
    fireEvent.change(screen.getByLabelText("サプライヤ"), {
      target: { value: "200" },
    });
    // 取り直しの間：A 社の行を B 社の条件の下に出さない
    expect(await screen.findByText("読み込み中…")).toBeTruthy();
    expect(screen.queryByText("DMY-A001")).toBeNull();
    fail(new Response(JSON.stringify({ detail: "x" }), { status: 500 }));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "API の呼び出しに失敗しました（500）",
    );
    expect(screen.queryByText("DMY-A001")).toBeNull();
    // 条件は選んだまま残り、ほかの条件に変えられる
    expect(screen.getByLabelText("サプライヤ")).toHaveProperty("value", "200");
    // 同じ条件の読み直しが成功すれば、その条件の行が出る
    fireEvent.click(screen.getByRole("button", { name: "最新の表を表示" }));
    await waitFor(() => expect(partNos()).toEqual(["DMY-B001", "DMY-B004"]));
  });

  // SC3-17 レビュー2回目の1：条件を変えた取り直しが 403・404 でも、条件の欄は残し、ほかの条件に戻せる
  it.each([403, 404])(
    "画面 C1 条件を変えた取り直しが %i でも、条件の欄を残し、前の条件に戻せる",
    async (status) => {
      const fetchMock = stubMatrixServer();
      renderMatrix();
      await screen.findByRole("table");
      fetchMock.mockImplementationOnce(
        async () => new Response(JSON.stringify({ detail: "x" }), { status }),
      );
      fireEvent.change(screen.getByLabelText("サプライヤ"), {
        target: { value: "200" },
      });
      expect(await screen.findByRole("alert")).toBeTruthy();
      // 前の条件の行は出さない
      expect(screen.queryByText("DMY-A001")).toBeNull();
      // 条件の欄は残り、「すべて」に戻すと読み直して出る
      fireEvent.change(screen.getByLabelText("サプライヤ"), {
        target: { value: "" },
      });
      await waitFor(() =>
        expect(partNos()).toEqual([
          "DMY-A001",
          "DMY-A002",
          "DMY-B001",
          "DMY-B004",
        ]),
      );
    },
  );

  // SC3-17 レビュー1回目の4：前の CSV の失敗の表示を、条件を変えたあとに残さない
  it("画面 C2 CSV の出力の失敗の表示は、条件を変えると消える", async () => {
    const fetchMock = stubMatrixServer();
    renderMatrix();
    await screen.findByRole("table");
    fetchMock.mockImplementationOnce(
      async () =>
        new Response(JSON.stringify({ detail: "x" }), { status: 500 }),
    );
    fireEvent.click(screen.getByRole("button", { name: "CSV を出力" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("サプライヤ"), {
      target: { value: "200" },
    });
    await waitFor(() => expect(partNos()).toEqual(["DMY-B001", "DMY-B004"]));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // SC3-17 レビュー1回目の5：ログインし直したら、前の人の応答から作った選択肢を使わない
  it("画面 C1 ログインが変わったら、サプライヤの選択肢を作り直す", async () => {
    const fetchMock = stubMatrixServer();
    const { rerender } = renderMatrix();
    await screen.findByRole("table");
    expect(
      within(screen.getByLabelText("サプライヤ"))
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["すべて", "架空電装 A 社", "架空電装 B 社"]);
    fetchMock.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            ...SAMPLE,
            rows: SAMPLE.rows.filter((r) => r.supplier_id === 200),
          }),
          { status: 200 },
        ),
    );
    rerender(
      <MemoryRouter>
        <Matrix token="3" />
      </MemoryRouter>,
    );
    await waitFor(() =>
      expect(
        within(screen.getByLabelText("サプライヤ"))
          .getAllByRole("option")
          .map((o) => o.textContent),
      ).toEqual(["すべて", "架空電装 B 社"]),
    );
  });

  it.each([
    [403, "この操作の権限がありません"],
    [500, "API の呼び出しに失敗しました（500）"],
  ])(
    "画面 C2 CSV の出力が %i なら理由を出し、表は残す",
    async (status, text) => {
      const fetchMock = stubFetch(200, SAMPLE);
      renderMatrix();
      await screen.findByRole("table");
      fetchMock.mockImplementationOnce(
        async () => new Response(JSON.stringify({ detail: "x" }), { status }),
      );
      fireEvent.click(screen.getByRole("button", { name: "CSV を出力" }));
      expect(await screen.findByRole("alert")).toHaveProperty(
        "textContent",
        text,
      );
      expect(screen.getByRole("table")).toBeTruthy();
      expect(screen.getByRole("button", { name: "CSV を出力" })).toHaveProperty(
        "disabled",
        false,
      );
    },
  );

  it.each([
    [403, "この操作の権限がありません"],
    [401, "ログインしてください"],
    [500, "API の呼び出しに失敗しました（500）"],
  ])(
    "#15 API が %i なら決まった文言を出し、表を出さない",
    async (status, text) => {
      stubFetch(status, { detail: "x" });
      renderMatrix();
      expect(await screen.findByRole("alert")).toHaveProperty(
        "textContent",
        text,
      );
      expect(screen.queryByRole("table")).toBeNull();
    },
  );

  it("#15 通信に失敗したら決まった文言を出し、表を出さない", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    renderMatrix();
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "通信に失敗しました。API が動いているか確かめてください",
    );
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("#16 すべての文字の欄で、差し込まれた HTML は文字のまま出て動かない", async () => {
    const attack = (label: string) =>
      `<script>window.__hacked="${label}"</script><img src=x onerror="window.__hacked='${label}'">`;
    stubFetch(200, {
      items: [{ id: 11, code: "SB", title: attack("item") }],
      rows: [
        row({
          supplier_name: attack("supplier"),
          ecu_name: attack("ecu"),
          part_no: `DMY-${attack("part")}`,
          vehicle_model: attack("model"),
          cells: [{ item_id: 11, status: "done" }],
        }),
      ],
    });
    const { container } = renderMatrix();
    await screen.findByRole("table");
    for (const label of ["item", "supplier", "ecu", "part", "model"]) {
      expect(
        screen.getAllByText(attack(label), { exact: false }).length,
      ).toBeGreaterThan(0);
    }
    expect((window as { __hacked?: unknown }).__hacked).toBeUndefined();
    expect(container.querySelector("script, img")).toBeNull();
  });
});
