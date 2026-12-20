// AssessmentForm.tsx のテスト（入力・保存・申請・承認のふつうの流れ）。同時の保存は AssessmentForm.conflict.test.tsx
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { AssessmentForm } from "./AssessmentForm";
import type { AssessmentView } from "./api";
import assessmentDraft from "./fixtures/assessment-draft.json";
import { approvedOf, like, withVersions } from "./like";

// 応答の形は、API の実際の応答（SC3-30）から取る。このテストで見る値だけを上書きする
const real = assessmentDraft as AssessmentView;
const entry = (
  index: number,
  overrides: Partial<AssessmentView["entries"][number]>,
): AssessmentView["entries"][number] => like(real.entries[index]!, overrides);

const base: AssessmentView = {
  ...real,
  assessment: like(real.assessment!, { id: 7, version: 2 }),
  approved_versions: [1],
  entries: [
    entry(0, {
      status: "done",
      evidence: "ROM の公開鍵で署名を検証",
      planned_date: null,
    }),
    entry(1, {
      title: "メッセージ認証",
      status: null,
      evidence: null,
      planned_date: null,
    }),
    entry(2, {
      status: "in_progress",
      evidence: "量産で無効化",
      planned_date: "2027-01-10",
    }),
  ],
};
/** 承認済みの版の一覧は、重ねた版に合わせる */
const view = (overrides: Partial<AssessmentView> = {}): AssessmentView =>
  like(base, {
    approved_versions: approvedOf({ ...base, ...overrides }.assessment),
    ...overrides,
  });

type Reply = { status: number; body: unknown };
/** 呼ばれた順に応答を返す fetch（1回目は取得、2回目は保存） */
const stubFetch = (...replies: Reply[]) => {
  const queue = [...replies];
  const fetchMock = vi.fn<typeof fetch>(async () => {
    const reply = queue.shift() ?? { status: 500, body: {} };
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
  vi.stubGlobal("fetch", withVersions(fetchMock));
  return fetchMock;
};

const sentBody = (fetchMock: ReturnType<typeof stubFetch>, call: number) => {
  const init = fetchMock.mock.calls[call][1] as RequestInit;
  return JSON.parse(init.body as string) as unknown;
};

const renderForm = () =>
  render(<AssessmentForm token="5" ecuId={12} role="editor" />);

describe("対策状況の入力", () => {
  it("項目ごとに状態・根拠・予定日の欄が出て、保存済みの値が入っている", async () => {
    stubFetch({ status: 200, body: view() });
    renderForm();
    const status = (await screen.findByLabelText(
      "セキュアブート の状態",
    )) as HTMLSelectElement;
    expect(status.value).toBe("done");
    expect(
      (screen.getByLabelText("セキュアブート の根拠") as HTMLTextAreaElement)
        .value,
    ).toBe("ROM の公開鍵で署名を検証");
    expect(
      (screen.getByLabelText("メッセージ認証 の状態") as HTMLSelectElement)
        .value,
    ).toBe("");
    expect(
      (
        screen.getByLabelText(
          "デバッグポートの無効化 の対応予定日",
        ) as HTMLInputElement
      ).value,
    ).toBe("2027-01-10");
    expect(screen.getByText("版 2：下書き")).toBeTruthy();
  });

  it("根拠の欄は 2000 文字まで", async () => {
    stubFetch({ status: 200, body: view() });
    renderForm();
    const evidence = await screen.findByLabelText("セキュアブート の根拠");
    expect(evidence.getAttribute("maxlength")).toBe("2000");
  });

  it("対応済み・対象外のとき予定日の欄は使えず、送る値も空", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(
      { status: 200, body: view() },
      { status: 200, body: view() },
    );
    renderForm();
    expect(
      (
        (await screen.findByLabelText(
          "セキュアブート の対応予定日",
        )) as HTMLInputElement
      ).disabled,
    ).toBe(true);
    await user.selectOptions(
      screen.getByLabelText("デバッグポートの無効化 の状態"),
      "not_applicable",
    );
    const planned = screen.getByLabelText(
      "デバッグポートの無効化 の対応予定日",
    ) as HTMLInputElement;
    expect(planned.disabled).toBe(true);
    await user.click(screen.getByRole("button", { name: "下書きを保存" }));
    await screen.findByText("保存しました");
    const body = sentBody(fetchMock, 1) as {
      entries: { item_id: number; planned_date: unknown }[];
    };
    const changed = body.entries.find(
      (e) => e.item_id === base.entries[2]!.item_id,
    );
    expect(changed?.planned_date).toBeNull();
  });

  it("保存で PUT /api/ecus/12/draft に、状態を選んだ項目だけを API の形で送る", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(
      { status: 200, body: view() },
      { status: 200, body: view() },
    );
    renderForm();
    const evidence = await screen.findByLabelText("セキュアブート の根拠");
    await user.clear(evidence);
    await user.type(evidence, "公開鍵は OTP に保存");
    await user.click(screen.getByRole("button", { name: "下書きを保存" }));
    await screen.findByText("保存しました");
    const [url, init] = fetchMock.mock.calls[1] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("/api/ecus/12/draft");
    expect(init.method).toBe("PUT");
    expect(sentBody(fetchMock, 1)).toEqual({
      entries: [
        {
          item_id: base.entries[0]!.item_id,
          status: "done",
          evidence: "公開鍵は OTP に保存",
          planned_date: null,
        },
        {
          item_id: base.entries[2]!.item_id,
          status: "in_progress",
          evidence: "量産で無効化",
          planned_date: "2027-01-10",
        },
      ],
      revision: base.revision,
    });
  });

  it("状態を1つも選んでいないと保存ボタンが押せない", async () => {
    const empty = view({
      assessment: null,
      entries: view().entries.map((e) => ({
        ...e,
        status: null,
        evidence: null,
        planned_date: null,
      })),
    });
    stubFetch({ status: 200, body: empty });
    renderForm();
    const button = (await screen.findByRole("button", {
      name: "下書きを保存",
    })) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText("まだ入力がありません")).toBeTruthy();
  });

  it("取得が 404 なら「見つかりません」と出し、入力欄を出さない", async () => {
    stubFetch({ status: 404, body: { detail: "見つかりません" } });
    renderForm();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "見つかりません",
    );
    expect(screen.queryByRole("button", { name: "下書きを保存" })).toBeNull();
  });

  it("承認待ちの版では、保存できないことを示し、保存のボタンを押せない（SC3-54）", async () => {
    stubFetch({
      status: 200,
      body: view({ assessment: { id: 7, version: 2, status: "pending" } }),
    });
    renderForm();
    expect(
      await screen.findByText(
        "承認待ちの版は保存できません（承認か差し戻しのあとに入力できます）",
      ),
    ).toBeTruthy();
    expect(
      (
        screen.getByRole("button", {
          name: "下書きを保存",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("開いたあとにほかの人が申請して、保存が 409 なら API の理由を出す", async () => {
    const user = userEvent.setup();
    stubFetch(
      { status: 200, body: view() },
      { status: 409, body: { detail: "承認待ちの版は編集できません" } },
    );
    renderForm();
    await user.click(
      await screen.findByRole("button", { name: "下書きを保存" }),
    );
    const alert = await screen.findByRole("alert");
    // 申請・承認の 409 にも同じ文言が出るので、「保存」に限らない言い方（SC3-14）
    expect(within(alert).getByText("操作できませんでした")).toBeTruthy();
    expect(
      within(alert).getByText("承認待ちの版は編集できません"),
    ).toBeTruthy();
  });

  it("保存が重なった 409 では、承認待ちとは言わず、やり直しを促す API の理由を出す", async () => {
    const user = userEvent.setup();
    stubFetch(
      { status: 200, body: view() },
      {
        status: 409,
        body: { detail: "ほかの保存と重なりました。やり直してください" },
      },
    );
    renderForm();
    await user.click(
      await screen.findByRole("button", { name: "下書きを保存" }),
    );
    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText("ほかの保存と重なりました。やり直してください"),
    ).toBeTruthy();
    expect(alert.textContent).not.toContain("承認待ち");
  });

  it("保存済みの項目は（未選択）に戻せない（送らない項目は API が前の値のまま残すため）", async () => {
    stubFetch({ status: 200, body: view() });
    renderForm();
    const saved = (await screen.findByLabelText(
      "セキュアブート の状態",
    )) as HTMLSelectElement;
    const unsaved = screen.getByLabelText(
      "メッセージ認証 の状態",
    ) as HTMLSelectElement;
    const blank = (select: HTMLSelectElement) =>
      [...select.options].find((o) => o.value === "")!;
    expect(blank(saved).disabled).toBe(true);
    expect(blank(unsaved).disabled).toBe(false);
  });

  it("保存の途中でログインした人が変わったら、前の保存の結果で上書きしない", async () => {
    const user = userEvent.setup();
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200 });
    let releaseSave: (r: Response) => void = () => {};
    const replies: (() => Promise<Response>)[] = [
      async () => json(view()), // ユーザー 5 の取得
      () =>
        new Promise<Response>((resolve) => {
          releaseSave = resolve; // ユーザー 5 の保存（応答を止めておく）
        }),
      async () =>
        json(view({ assessment: { id: 9, version: 4, status: "draft" } })), // ユーザー 7 の取得
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(() => replies.shift()!()),
    );
    const { rerender } = render(
      <AssessmentForm token="5" ecuId={12} role="editor" />,
    );
    await user.click(
      await screen.findByRole("button", { name: "下書きを保存" }),
    );
    rerender(<AssessmentForm token="7" ecuId={12} role="editor" />);
    expect(await screen.findByText("版 4：下書き")).toBeTruthy();

    await act(async () => {
      releaseSave(
        json(view({ assessment: { id: 8, version: 3, status: "draft" } })),
      );
    });

    expect(screen.getByText("版 4：下書き")).toBeTruthy();
    expect(screen.queryByText("版 3：下書き")).toBeNull();
    expect(screen.queryByText("保存しました")).toBeNull();
  });

  it("承認済みの版を見ているときは、保存すると新しい版になると示す", async () => {
    stubFetch({
      status: 200,
      body: view({ assessment: { id: 7, version: 2, status: "approved" } }),
    });
    renderForm();
    expect(
      await screen.findByText("保存すると新しい版（版 3）の下書きになります"),
    ).toBeTruthy();
  });

  it("保存が 422 なら、項目ごとの msg を出す", async () => {
    const user = userEvent.setup();
    stubFetch(
      { status: 200, body: view() },
      {
        status: 422,
        body: {
          detail: [
            {
              type: "value_error",
              loc: ["body", "entries", 0],
              msg: "使えない文字が含まれています",
            },
          ],
        },
      },
    );
    renderForm();
    await user.click(
      await screen.findByRole("button", { name: "下書きを保存" }),
    );
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("入力を確かめてください")).toBeTruthy();
    expect(
      within(alert).getByText("使えない文字が含まれています"),
    ).toBeTruthy();
  });

  it("根拠の <script> は文字のまま出て、HTML として動かない", async () => {
    const attack =
      '<script>window.__hacked = true</script><img src=x onerror="window.__hacked=true">';
    const withAttack = view();
    withAttack.entries[0] = { ...withAttack.entries[0], evidence: attack };
    stubFetch({ status: 200, body: withAttack });
    const { container } = renderForm();
    const evidence = (await screen.findByLabelText(
      "セキュアブート の根拠",
    )) as HTMLTextAreaElement;
    expect(evidence.value).toBe(attack);
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(
      (window as unknown as { __hacked?: boolean }).__hacked,
    ).toBeUndefined();
  });

  it("保存したあとは、応答の内容（版と状態）を出す", async () => {
    const user = userEvent.setup();
    stubFetch(
      {
        status: 200,
        body: view({ assessment: { id: 7, version: 2, status: "approved" } }),
      },
      {
        status: 200,
        body: view({ assessment: { id: 8, version: 3, status: "draft" } }),
      },
    );
    renderForm();
    await user.click(
      await screen.findByRole("button", { name: "下書きを保存" }),
    );
    expect(await screen.findByText("版 3：下書き")).toBeTruthy();
  });
});

describe("承認フロー（docs/test-plans/SC3-14.md #12）", () => {
  const pending = (
    canReject: boolean,
    canApprove = canReject,
  ): AssessmentView =>
    view({
      assessment: { id: 7, version: 2, status: "pending" },
      can_approve: canApprove,
      can_reject: canReject,
    });
  const renderAs = (role: string) =>
    render(<AssessmentForm token="5" ecuId={12} role={role} />);
  const call = (fetchMock: ReturnType<typeof stubFetch>, i: number) => ({
    url: String(fetchMock.mock.calls[i][0]),
    method: (fetchMock.mock.calls[i][1] as RequestInit | undefined)?.method,
  });

  it("入力者が申請すると POST /api/ecus/12/submit を呼び、状態が「承認待ち」になる", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(
      { status: 200, body: view() },
      { status: 200, body: pending(false) },
    );
    renderAs("editor");
    await user.click(await screen.findByRole("button", { name: "承認申請" }));
    expect(await screen.findByText("版 2：承認待ち")).toBeTruthy();
    expect(call(fetchMock, 1)).toEqual({
      url: "/api/ecus/12/submit",
      method: "POST",
    });
  });

  it("保存していない入力があるまま申請しようとしたら、申請せずに知らせる", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch({ status: 200, body: view() });
    renderAs("editor");
    await user.type(
      await screen.findByLabelText("セキュアブート の根拠"),
      "追記",
    );
    await user.click(screen.getByRole("button", { name: "承認申請" }));
    expect(
      await screen.findByText(
        "保存していない入力があります。先に下書きを保存してください",
      ),
    ).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("申請が 409 なら、API の理由を出す", async () => {
    const user = userEvent.setup();
    stubFetch(
      { status: 200, body: view() },
      { status: 409, body: { detail: "未入力の項目があります" } },
    );
    renderAs("editor");
    await user.click(await screen.findByRole("button", { name: "承認申請" }));
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("操作できませんでした")).toBeTruthy();
    expect(within(alert).getByText("未入力の項目があります")).toBeTruthy();
  });

  it("承認者は承認できる（POST /api/ecus/12/approve）", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(
      { status: 200, body: pending(true) },
      {
        status: 200,
        body: view({ assessment: { id: 7, version: 2, status: "approved" } }),
      },
    );
    renderAs("approver");
    await user.click(await screen.findByRole("button", { name: "承認" }));
    expect(await screen.findByText("版 2：承認済み")).toBeTruthy();
    expect(call(fetchMock, 1)).toEqual({
      url: "/api/ecus/12/approve",
      method: "POST",
    });
  });

  it("承認が 403 なら、権限がないことを出す", async () => {
    const user = userEvent.setup();
    stubFetch({ status: 200, body: pending(true) }, { status: 403, body: {} });
    renderAs("approver");
    await user.click(await screen.findByRole("button", { name: "承認" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "この操作の権限がありません",
    );
  });

  it("差し戻しは、理由が空・空白だけなら押せず、理由を入れると送れる。理由が表示される", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(
      { status: 200, body: pending(true) },
      {
        status: 200,
        body: view({
          assessment: {
            id: 7,
            version: 2,
            status: "rejected",
            reject_reason: "根拠が足りません",
          },
        }),
      },
    );
    renderAs("approver");
    const button = await screen.findByRole("button", { name: "差し戻し" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    const reason = screen.getByLabelText("差し戻しの理由");
    await user.type(reason, "　 ");
    expect((button as HTMLButtonElement).disabled).toBe(true);
    await user.clear(reason);
    await user.type(reason, "根拠が足りません");
    await user.click(button);
    expect(await screen.findByText("版 2：差し戻し")).toBeTruthy();
    expect(screen.getByText("差し戻しの理由：根拠が足りません")).toBeTruthy();
    expect(call(fetchMock, 1)).toEqual({
      url: "/api/ecus/12/reject",
      method: "POST",
    });
    expect(sentBody(fetchMock, 1)).toEqual({
      reason: "根拠が足りません",
      revision: base.revision,
    });
  });

  it("差し戻された版を開くと、入力者にも理由が出る", async () => {
    stubFetch({
      status: 200,
      body: view({
        assessment: {
          id: 7,
          version: 2,
          status: "rejected",
          reject_reason: "予定日を入れてください",
        },
      }),
    });
    renderAs("editor");
    expect(
      await screen.findByText("差し戻しの理由：予定日を入れてください"),
    ).toBeTruthy();
  });

  it("承認者でも、API が承認できないと言う版（自分の申請など）には、ボタンの代わりに知らせを出す", async () => {
    stubFetch({ status: 200, body: pending(false) });
    renderAs("approver");
    expect(
      await screen.findByText(
        "この版は承認・差し戻しできません（自分が申請・保存した版など）",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "承認" })).toBeNull();
    expect(screen.queryByRole("button", { name: "差し戻し" })).toBeNull();
    expect(screen.queryByText(/未入力の項目があるため/)).toBeNull();
  });

  it("対策項目が増えた版（差し戻せるが承認できない）は、差し戻しだけできて、理由が出る（SC3-53）", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(
      { status: 200, body: pending(true, false) },
      {
        status: 200,
        body: view({ assessment: { id: 7, version: 2, status: "rejected" } }),
      },
    );
    renderAs("approver");
    expect(
      await screen.findByText(
        "未入力の項目があるため、承認できません。差し戻してください",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "承認" })).toBeNull();
    expect(screen.queryByText(/自分が申請・保存した版/)).toBeNull();
    await user.type(screen.getByLabelText("差し戻しの理由"), "項目を足して");
    await user.click(screen.getByRole("button", { name: "差し戻し" }));
    expect(await screen.findByText("版 2：差し戻し")).toBeTruthy();
    expect(call(fetchMock, 1)).toEqual({
      url: "/api/ecus/12/reject",
      method: "POST",
    });
  });

  it("開いたあとに対策項目が増えて承認が 409 なら、読み直して承認ボタンを消し、差し戻しを促す（SC3-53）", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(
      { status: 200, body: pending(true) },
      { status: 409, body: { detail: "未入力の項目があります" } },
      { status: 200, body: pending(true, false) },
    );
    renderAs("approver");
    await user.click(await screen.findByRole("button", { name: "承認" }));
    expect(
      await screen.findByText(
        "未入力の項目があるため、承認できません。差し戻してください",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "承認" })).toBeNull();
    expect(screen.getByRole("button", { name: "差し戻し" })).toBeTruthy();
    expect(screen.getByText("未入力の項目があります")).toBeTruthy();
    expect(call(fetchMock, 2)).toEqual({
      url: "/api/ecus/12/assessment",
      method: undefined,
    });
  });

  it("両方できる版では、できない理由を出さない（SC3-53）", async () => {
    stubFetch({ status: 200, body: pending(true) });
    renderAs("approver");
    expect(await screen.findByRole("button", { name: "承認" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "差し戻し" })).toBeTruthy();
    expect(screen.queryByText(/承認できません|差し戻しできません/)).toBeNull();
  });

  it("入力者に承認・差し戻しのボタン、承認者に申請のボタンは出ない", async () => {
    stubFetch({ status: 200, body: pending(true) });
    const { unmount } = renderAs("editor");
    await screen.findByText("版 2：承認待ち");
    expect(screen.queryByRole("button", { name: "承認" })).toBeNull();
    expect(screen.queryByRole("button", { name: "差し戻し" })).toBeNull();
    unmount();
    stubFetch({ status: 200, body: view() });
    renderAs("approver");
    await screen.findByText("版 2：下書き");
    expect(screen.queryByRole("button", { name: "承認申請" })).toBeNull();
  });

  it.each(["supplier_admin", "reviewer", "sys_admin"])(
    "%s には申請・承認・差し戻しのボタンが出ない",
    async (role) => {
      stubFetch({ status: 200, body: pending(true) });
      const { unmount } = renderAs(role);
      await screen.findByText("版 2：承認待ち");
      for (const name of ["承認申請", "承認", "差し戻し"])
        expect(screen.queryByRole("button", { name })).toBeNull();
      unmount();
      stubFetch({ status: 200, body: view() });
      renderAs(role);
      await screen.findByText("版 2：下書き");
      expect(screen.queryByRole("button", { name: "承認申請" })).toBeNull();
    },
  );
});

describe("承認フローの直し（SC3-14 の画面のレビュー1回目）", () => {
  const renderAs = (role: string) =>
    render(<AssessmentForm token="5" ecuId={12} role={role} />);
  /** 応答を手で返せる fetch（途中の状態を確かめるため） */
  const manualFetch = (first: AssessmentView) => {
    const pendingReplies: ((r: Response) => void)[] = [];
    const fetchMock = vi.fn<typeof fetch>((input) => {
      if (fetchMock.mock.calls.length === 1)
        return Promise.resolve(
          new Response(JSON.stringify(first), { status: 200 }),
        );
      void input;
      return new Promise<Response>((resolve) => pendingReplies.push(resolve));
    });
    vi.stubGlobal("fetch", withVersions(fetchMock));
    return {
      fetchMock,
      reply: (i: number, body: unknown, status = 200) =>
        act(() =>
          pendingReplies[i](new Response(JSON.stringify(body), { status })),
        ),
    };
  };

  it("保存したら「保存していない入力があります」を消す", async () => {
    const user = userEvent.setup();
    stubFetch({ status: 200, body: view() }, { status: 200, body: view() });
    renderAs("editor");
    await user.type(
      await screen.findByLabelText("セキュアブート の根拠"),
      "追記",
    );
    await user.click(screen.getByRole("button", { name: "承認申請" }));
    await screen.findByText(
      "保存していない入力があります。先に下書きを保存してください",
    );
    await user.click(screen.getByRole("button", { name: "下書きを保存" }));
    await screen.findByText("保存しました");
    expect(
      screen.queryByText(
        "保存していない入力があります。先に下書きを保存してください",
      ),
    ).toBeNull();
  });

  it("申請が失敗したあと保存に成功したら、申請のエラーを消す", async () => {
    const user = userEvent.setup();
    stubFetch(
      { status: 200, body: view() },
      { status: 409, body: { detail: "未入力の項目があります" } },
      { status: 200, body: view() }, // 409 のあとの読み直し（SC3-53）
      { status: 200, body: view() },
    );
    renderAs("editor");
    await user.click(await screen.findByRole("button", { name: "承認申請" }));
    await screen.findByText("未入力の項目があります");
    await user.type(screen.getByLabelText("セキュアブート の根拠"), "追記");
    await user.click(screen.getByRole("button", { name: "下書きを保存" }));
    await screen.findByText("保存しました");
    expect(screen.queryByText("未入力の項目があります")).toBeNull();
  });

  it("保存が失敗したあと申請に成功したら、保存のエラーを消す", async () => {
    const user = userEvent.setup();
    stubFetch(
      { status: 200, body: view() },
      { status: 409, body: { detail: "ほかの操作と重なりました" } },
      { status: 200, body: view() }, // 409 のあとの読み直し（SC3-51）
      {
        status: 200,
        body: view({ assessment: { id: 7, version: 2, status: "pending" } }),
      },
    );
    renderAs("editor");
    // 入力を変えずに保存して失敗 → 保存していない入力はないので、そのまま申請できる
    await user.click(
      await screen.findByRole("button", { name: "下書きを保存" }),
    );
    await screen.findByText("ほかの操作と重なりました");
    await user.click(screen.getByRole("button", { name: "承認申請" }));
    await screen.findByText("版 2：承認待ち");
    expect(screen.queryByText("ほかの操作と重なりました")).toBeNull();
  });

  it("申請の途中は、保存・申請のボタンと入力欄を使えない", async () => {
    const user = userEvent.setup();
    const { reply } = manualFetch(view());
    renderAs("editor");
    await user.click(await screen.findByRole("button", { name: "承認申請" }));
    const save = screen.getByRole("button", { name: "下書きを保存" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    expect(
      (screen.getByRole("button", { name: "承認申請" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByLabelText("セキュアブート の根拠") as HTMLTextAreaElement)
        .disabled,
    ).toBe(true);
    await reply(
      0,
      view({ assessment: { id: 7, version: 2, status: "pending" } }),
    );
    expect(await screen.findByText("版 2：承認待ち")).toBeTruthy();
  });

  it("保存の途中は、申請のボタンを押せない", async () => {
    const user = userEvent.setup();
    const { reply } = manualFetch(view());
    renderAs("editor");
    await user.type(
      await screen.findByLabelText("セキュアブート の根拠"),
      "追記",
    );
    await user.click(screen.getByRole("button", { name: "下書きを保存" }));
    expect(
      (screen.getByRole("button", { name: "承認申請" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    await reply(0, view());
    expect(await screen.findByText("保存しました")).toBeTruthy();
  });
});

describe("承認フローの直し（SC3-14 の画面のレビュー2回目）", () => {
  const renderAs = (role: string) =>
    render(<AssessmentForm token="5" ecuId={12} role={role} />);
  const pendingReview = view({
    assessment: { id: 7, version: 2, status: "pending" },
    can_approve: true,
    can_reject: true,
  });
  /** 1回目の取得だけすぐ返し、2回目からは手で返す fetch */
  const manualFetch = (first: AssessmentView) => {
    const replies: ((r: Response) => void)[] = [];
    let calls = 0; // 何回目の呼び出しか（fetchMock を自分の中で参照すると型が決まらないため）
    const fetchMock = vi.fn<typeof fetch>(() => {
      calls += 1;
      return calls === 1
        ? Promise.resolve(new Response(JSON.stringify(first), { status: 200 }))
        : new Promise<Response>((resolve) => replies.push(resolve));
    });
    vi.stubGlobal("fetch", withVersions(fetchMock));
    return (body: unknown) =>
      act(() => replies.shift()!(new Response(JSON.stringify(body))));
  };

  it("保存の途中は、入力欄を使えない", async () => {
    const user = userEvent.setup();
    const reply = manualFetch(view());
    renderAs("editor");
    await user.type(
      await screen.findByLabelText("セキュアブート の根拠"),
      "追記",
    );
    await user.click(screen.getByRole("button", { name: "下書きを保存" }));
    for (const label of [
      "セキュアブート の状態",
      "セキュアブート の根拠",
      "デバッグポートの無効化 の対応予定日",
    ])
      expect(
        (screen.getByLabelText(label) as HTMLInputElement).disabled,
        label,
      ).toBe(true);
    await reply(view());
    expect(await screen.findByText("保存しました")).toBeTruthy();
  });

  it.each(["承認", "差し戻し"])(
    "保存していない入力があるまま%sしようとしたら、送らずに知らせる",
    async (name) => {
      const user = userEvent.setup();
      const fetchMock = stubFetch({ status: 200, body: pendingReview });
      renderAs("approver");
      await user.type(
        await screen.findByLabelText("差し戻しの理由"),
        "根拠が足りません",
      );
      // SC3-54 から、承認者は入力欄に書けない（読むだけ）。書こうとしても値は変わらない
      const evidence = screen.getByLabelText(
        "セキュアブート の根拠",
      ) as HTMLTextAreaElement;
      expect(evidence.disabled).toBe(true);
      const before = evidence.value;
      await user.type(evidence, "追記");
      expect(evidence.value).toBe(before);
      // 保存していない入力はないので、知らせずにそのまま送る
      await user.click(screen.getByRole("button", { name }));
      expect(
        screen.queryByText(
          "保存していない入力があります。先に下書きを保存してください",
        ),
      ).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it("差し戻しの途中は、理由の欄を使えない", async () => {
    const user = userEvent.setup();
    const reply = manualFetch(pendingReview);
    renderAs("approver");
    await user.type(
      await screen.findByLabelText("差し戻しの理由"),
      "根拠が足りません",
    );
    await user.click(screen.getByRole("button", { name: "差し戻し" }));
    expect(
      (screen.getByLabelText("差し戻しの理由") as HTMLTextAreaElement).disabled,
    ).toBe(true);
    await reply(
      view({
        assessment: {
          id: 7,
          version: 2,
          status: "rejected",
          reject_reason: "根拠が足りません",
        },
      }),
    );
    expect(await screen.findByText("版 2：差し戻し")).toBeTruthy();
  });
});

// SC3-54：保存できない人（入力者でない・役割が分からない）と承認待ちの版では、入力欄と保存のボタンを読むだけにする
describe("読むだけの入力の画面（docs/test-plans/SC3-54.md）", () => {
  const fields = () => [
    ...screen.getAllByRole("combobox"),
    ...screen
      .getAllByRole("textbox")
      .filter((e) => /の根拠$/.test(e.getAttribute("aria-label") ?? "")),
    ...screen.getAllByLabelText(/の対応予定日$/),
  ];
  const draft = view({ assessment: { id: 7, version: 2, status: "draft" } });
  const pending = view({
    assessment: { id: 7, version: 2, status: "pending" },
    can_approve: true,
    can_reject: true,
  });
  const open = async (role: string, body: AssessmentView) => {
    stubFetch({ status: 200, body });
    render(<AssessmentForm token="5" ecuId={12} role={role} />);
    await screen.findByLabelText("セキュアブート の状態");
  };
  const allDisabled = () => {
    expect(fields().length).toBe(9); // 3項目 × 状態・根拠・予定日
    for (const f of fields())
      expect((f as HTMLInputElement).disabled).toBe(true);
    expect(
      (
        screen.getByRole("button", {
          name: "下書きを保存",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  };

  it.each(["approver", "supplier_admin", "sys_admin", "reviewer"])(
    "R1 入力者でない役割（%s）では、下書きの版でも欄と保存が使えず、読むだけと知らせる",
    async (role) => {
      await open(role, draft);
      allDisabled();
      expect(
        screen.getByText(
          "入力者だけが入力・保存できます（この画面は読むだけです）",
        ),
      ).toBeTruthy();
    },
  );

  it("R2 入力者でも、承認待ちの版では欄と保存が使えない", async () => {
    await open("editor", pending);
    allDisabled();
  });

  it("R3 役割が分からない（空）ときも、読むだけにする", async () => {
    await open("", draft);
    allDisabled();
  });

  it.each([
    ["まだ入力がない", null],
    ["下書き", "draft"],
    ["差し戻し", "rejected"],
    ["承認済み", "approved"],
  ] as const)(
    "R4 入力者は、%s の版で欄を変えて保存できる",
    async (_name, status) => {
      const body = view({
        assessment: status === null ? null : { id: 7, version: 2, status },
      });
      const fetchMock = stubFetch({ status: 200, body }, { status: 200, body });
      render(<AssessmentForm token="5" ecuId={12} role="editor" />);
      const evidence = await screen.findByLabelText("メッセージ認証 の根拠");
      expect((evidence as HTMLTextAreaElement).disabled).toBe(false);
      const user = userEvent.setup();
      await user.selectOptions(
        screen.getByLabelText("メッセージ認証 の状態"),
        "done",
      );
      await user.click(screen.getByRole("button", { name: "下書きを保存" }));
      // 保存が終わるのを待つ（応答があとの テストに漏れないように。レビュー1回目の6）
      expect(await screen.findByText("保存しました")).toBeTruthy();
      expect(fetchMock.mock.calls[1]?.[1]?.method).toBe("PUT");
      expect(
        screen.queryByText(
          "入力者だけが入力・保存できます（この画面は読むだけです）",
        ),
      ).toBeNull();
    },
  );

  it("R5 承認者は、承認待ちの版で欄は使えないが、承認・差し戻しの理由・差し戻しは使える", async () => {
    await open("approver", pending);
    allDisabled();
    expect(
      (screen.getByRole("button", { name: "承認" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    const reason = screen.getByLabelText(
      "差し戻しの理由",
    ) as HTMLTextAreaElement;
    expect(reason.disabled).toBe(false);
    await userEvent.setup().type(reason, "根拠が足りない");
    expect(
      (screen.getByRole("button", { name: "差し戻し" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });
});

describe("読むだけの入力の画面：保存の説明（SC3-54）", () => {
  it("R6 入力者でない人には「保存すると…」の説明を出さない。入力者には出す", async () => {
    const approved = view({
      assessment: { id: 7, version: 2, status: "approved" },
    });
    stubFetch({ status: 200, body: approved });
    const { unmount } = render(
      <AssessmentForm token="5" ecuId={12} role="approver" />,
    );
    await screen.findByLabelText("セキュアブート の状態");
    expect(screen.queryByText(/保存すると/)).toBeNull();
    unmount();
    stubFetch({ status: 200, body: approved });
    render(<AssessmentForm token="5" ecuId={12} role="editor" />);
    expect(
      await screen.findByText("保存すると新しい版（版 3）の下書きになります"),
    ).toBeTruthy();
  });
});

// SC3-54 のレビュー1回目の2〜4
describe("読むだけの入力の画面：レビューの直し（SC3-54）", () => {
  const draft = view({ assessment: { id: 7, version: 2, status: "draft" } });

  it("R7 入力者でない人には、ログインし直す前の入力を戻さない（保存も捨てもできない入力を残さない）", async () => {
    stubFetch({ status: 200, body: draft });
    const onRestored = vi.fn();
    render(
      <AssessmentForm
        token="5"
        ecuId={12}
        role="approver"
        restore={{
          base: draft.assessment,
          revision: draft.revision,
          rows: [
            {
              item_id: draft.entries[0]!.item_id,
              status: "done",
              evidence: "戻すはずのない入力",
              planned_date: "",
            },
          ],
        }}
        onRestored={onRestored}
      />,
    );
    const evidence = (await screen.findByLabelText(
      "セキュアブート の根拠",
    )) as HTMLTextAreaElement;
    // サーバーの値のまま（戻すはずの入力が入っていない）
    expect(evidence.value).toBe(draft.entries[0]!.evidence);
    expect(evidence.value).not.toBe("戻すはずのない入力");
    expect(screen.queryByText(/ログインし直す前の入力を戻しました/)).toBeNull();
    expect(screen.queryByText(/前の入力は戻していません/)).toBeNull();
    // 預かった入力は使い終えたことにして、上の部品に捨ててもらう
    expect(onRestored).toHaveBeenCalledTimes(1);
  });

  it("R8 入力者でない人は、保存のボタン以外から送っても（フォームの送信）保存しない", async () => {
    const fetchMock = stubFetch({ status: 200, body: draft });
    const { container } = render(
      <AssessmentForm token="5" ecuId={12} role="approver" />,
    );
    await screen.findByLabelText("セキュアブート の状態");
    act(() => {
      container.querySelector("form")!.requestSubmit();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1); // 読み込みだけ。PUT を送らない
  });

  it("R9 入力者でない人には、承認待ちの版で「あとに入力できます」と出さない（読むだけの知らせと食い違うため）", async () => {
    stubFetch({
      status: 200,
      body: view({
        assessment: { id: 7, version: 2, status: "pending" },
        can_approve: true,
        can_reject: true,
      }),
    });
    render(<AssessmentForm token="5" ecuId={12} role="approver" />);
    await screen.findByLabelText("セキュアブート の状態");
    expect(screen.queryByText(/承認待ちの版は保存できません/)).toBeNull();
    expect(
      screen.getByText(
        "入力者だけが入力・保存できます（この画面は読むだけです）",
      ),
    ).toBeTruthy();
  });
});
