// EcuList.tsx のテスト：自社 ECU の一覧の表と、読めなかったときの知らせ
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";

import type { EcuSummary } from "./api";
import { EcuList } from "./EcuList";
import ecusJson from "./fixtures/ecus.json";
import { like } from "./like";

// 応答の形は、API の実際の応答（SC3-30）から取る
const real = ecusJson[0] as EcuSummary;

const stubFetch = (status: number, body: unknown) => {
  const fetchMock = vi.fn<typeof fetch>(
    async () => new Response(JSON.stringify(body), { status }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

const renderList = () =>
  render(
    <MemoryRouter>
      <EcuList token="5" />
    </MemoryRouter>,
  );

describe("自社 ECU 一覧", () => {
  it("ECU の名前・品番・車種・最新の版と状態が表に出て、入力画面へのリンクがある", async () => {
    stubFetch(200, [
      like(real, {
        id: 3,
        name: "ゲートウェイ ECU",
        part_no: "DMY-A001",
        vehicle_model: "架空セダン",
        latest_version: 2,
        latest_status: "pending",
        review_status: "change_requested",
        unread_count: 2,
      }),
    ]);
    renderList();
    expect(await screen.findByText("ゲートウェイ ECU")).toBeTruthy();
    expect(screen.getByText("DMY-A001")).toBeTruthy();
    expect(screen.getByText("架空セダン")).toBeTruthy();
    expect(screen.getByText("版 2：承認待ち")).toBeTruthy();
    // 最新の版ではなく、承認済みの版の確認状況だと分かるようにする
    expect(
      screen.getByRole("columnheader", { name: "承認済みの版の確認" }),
    ).toBeTruthy();
    // メーカーの確認状況と、自分の未読の件数（SC3-15）
    expect(screen.getByText("修正依頼中")).toBeTruthy();
    expect(screen.getByText("2 件")).toBeTruthy();
    const link = screen.getByRole("link", { name: "ゲートウェイ ECU" });
    expect(link.getAttribute("href")).toBe("/ecus/3");
  });

  it("版がない ECU は「未入力」と出る", async () => {
    stubFetch(200, [
      like(real, {
        id: 4,
        name: "ボディ ECU",
        part_no: "DMY-A002",
        vehicle_model: "架空セダン",
        latest_version: null,
        latest_status: null,
        review_status: null,
        unread_count: 0,
      }),
    ]);
    renderList();
    expect(await screen.findByText("未入力")).toBeTruthy();
  });

  it("401 では、ログインするよう出す", async () => {
    stubFetch(401, { detail: "認証が必要です" });
    renderList();
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "ログインしてください",
    );
  });

  it("403 では、権限がないと出す", async () => {
    stubFetch(403, { detail: "権限がありません" });
    renderList();
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "この操作の権限がありません",
    );
  });
});

// SC3-17 画面 C3：サプライヤ・メーカーが書ける値（ECU の名前・品番・車種）は、文字として出す
describe("自社 ECU 一覧の XSS（SC3-17 画面 C3）", () => {
  it("差し込まれた HTML は文字のまま出て動かない", async () => {
    const attack = (label: string) =>
      `<script>window.__hacked="${label}"</script><img src=x onerror="window.__hacked='${label}'">`;
    stubFetch(200, [
      like(real, {
        id: 3,
        name: attack("name"),
        part_no: `DMY-${attack("part")}`,
        vehicle_model: attack("model"),
      }),
    ]);
    const { container } = renderList();
    expect(
      (await screen.findAllByText(attack("name"), { exact: false })).length,
    ).toBeGreaterThan(0);
    for (const label of ["part", "model"]) {
      expect(
        screen.getAllByText(attack(label), { exact: false }).length,
      ).toBeGreaterThan(0);
    }
    expect((window as { __hacked?: unknown }).__hacked).toBeUndefined();
    expect(container.querySelector("script, img")).toBeNull();
  });
});
