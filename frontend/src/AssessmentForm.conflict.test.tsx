// ほかの人が先に保存したときの、保存の 409 のあとの画面（docs/test-plans/SC3-51.md）
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { AssessmentForm, type KeptInput } from "./AssessmentForm";
import type { AssessmentView } from "./api";
import assessmentDraft from "./fixtures/assessment-draft.json";
import { approvedOf, like } from "./like";

const real = assessmentDraft as AssessmentView;
const [FIRST, SECOND] = ["a", "b"].map((c) => c.repeat(64)) as [string, string];
const DETAIL =
  "ほかの人が先に保存しました。今の内容を確かめてから、もう一度保存してください";

/** 下書きの版。1行目・2行目の根拠だけを変える */
const view = (
  revision: string,
  evidence: [string, string],
  status = "draft",
): AssessmentView =>
  like(real, {
    assessment: like(real.assessment!, {
      id: 7,
      version: 2,
      status: status as "draft",
    }),
    approved_versions: approvedOf({ version: 2, status }),
    revision,
    entries: [0, 1].map((i) =>
      like(real.entries[i]!, {
        title: ["セキュアブート", "鍵管理"][i]!,
        status: "done",
        evidence: evidence[i]!,
        planned_date: null,
      }),
    ),
  });

const BEFORE = view(FIRST, ["元1", "元2"]);

type Reply = { status: number; body: unknown };
const conflict: Reply = { status: 409, body: { detail: DETAIL } };
const ok = (body: unknown): Reply => ({ status: 200, body });

const open = async (replies: Reply[], restore?: KeptInput) => {
  const queue = [...replies];
  const fetchMock = vi.fn<typeof fetch>(async () => {
    const reply = queue.shift() ?? { status: 500, body: {} };
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
  vi.stubGlobal("fetch", fetchMock);
  const onDraftChange = vi.fn<(input: KeptInput | null) => void>();
  render(
    <AssessmentForm
      token="5"
      ecuId={12}
      role="editor"
      restore={restore}
      onDraftChange={onDraftChange}
    />,
  );
  await screen.findByLabelText("セキュアブート の根拠");
  const sent = () =>
    fetchMock.mock.calls
      .filter(([, init]) => init?.method === "PUT")
      .map(
        ([, init]) =>
          JSON.parse(String(init!.body)) as {
            revision: string;
            entries: { evidence: string }[];
          },
      );
  return { user: userEvent.setup(), sent, onDraftChange };
};

const box = (title: string) =>
  screen.getByLabelText(`${title} の根拠`) as HTMLTextAreaElement;
const button = () =>
  screen.getByRole("button", { name: "下書きを保存" }) as HTMLButtonElement;
const type = async (
  user: ReturnType<typeof userEvent.setup>,
  title: string,
  text: string,
) => {
  await user.clear(box(title));
  await user.type(box(title), text);
};

/** 上の部品に預けた入力を確かめる。欄が出たあとに少し遅れて届く（useEffect）ので、
 *  届くのを待つ */
const lastDraft = (
  onDraftChange: ReturnType<typeof vi.fn<(input: KeptInput | null) => void>>,
  expected: unknown,
) => vi.waitFor(() => expect(onDraftChange).toHaveBeenLastCalledWith(expected));

describe("ほかの人が先に保存したとき（SC3-51）", () => {
  it("保存のとき、読んだ時の印を送り、次の保存では応答の新しい印を送る", async () => {
    const { user, sent } = await open([
      ok(BEFORE),
      ok(view(SECOND, ["私", "元2"])),
      ok(view(SECOND, ["私", "元2"])),
    ]);
    await type(user, "セキュアブート", "私");
    await user.click(button());
    await screen.findByText("保存しました");
    await user.click(button());
    await screen.findByText("保存しました");
    expect(sent().map((b) => b.revision)).toEqual([FIRST, SECOND]);
  });

  it("409 のあと、自分が変えた行は残り、ほかの行は今の値になる。同じ行の今の値を知らせ、そのまま保存できる", async () => {
    const { user, sent } = await open([
      ok(BEFORE),
      conflict,
      ok(view(SECOND, ["先の人1", "先の人2"])),
      ok(view(SECOND, ["私", "先の人2"])),
    ]);
    await type(user, "セキュアブート", "私");
    await user.click(button());
    expect(await screen.findByText(DETAIL)).toBeTruthy();
    expect(await screen.findByText(/あなたの入力は残しています/)).toBeTruthy();
    expect(box("セキュアブート").value).toBe("私");
    expect(box("鍵管理").value).toBe("先の人2");
    // 同じ行を2人が直した：先の人の値を見てから決められる
    expect(screen.getByText("セキュアブート：対応済み／先の人1")).toBeTruthy();
    expect(screen.queryByText(/^鍵管理：/)).toBeNull();

    await user.click(button());
    await screen.findByText("保存しました");
    expect(sent()[1]!.revision).toBe(SECOND);
    expect(sent()[1]!.entries.map((e) => e.evidence)).toEqual([
      "私",
      "先の人2",
    ]);
    expect(screen.queryByText(DETAIL)).toBeNull();
    expect(screen.queryByText(/あなたの入力は残しています/)).toBeNull();
    expect(screen.queryByText("セキュアブート：対応済み／先の人1")).toBeNull();
  });

  it("ほかの人が別の行だけを直したなら、同じ行の知らせは出さない", async () => {
    const { user } = await open([
      ok(BEFORE),
      conflict,
      ok(view(SECOND, ["元1", "先の人2"])),
    ]);
    await type(user, "セキュアブート", "私");
    await user.click(button());
    expect(await screen.findByText(/あなたの入力は残しています/)).toBeTruthy();
    expect(screen.queryByText(/^セキュアブート：/)).toBeNull();
    expect(box("セキュアブート").value).toBe("私");
  });

  it("409 のあとに残した入力は「保存していない入力」のまま。申請で消さず、新しい印と一緒に預ける", async () => {
    const { user, onDraftChange } = await open([
      ok(BEFORE),
      conflict,
      ok(view(SECOND, ["元1", "先の人2"])),
    ]);
    await type(user, "セキュアブート", "私");
    await user.click(button());
    await screen.findByText(/あなたの入力は残しています/);
    await lastDraft(
      onDraftChange,
      expect.objectContaining({
        revision: SECOND,
        rows: [expect.objectContaining({ evidence: "私" })],
      }),
    );
    await user.click(screen.getByRole("button", { name: "承認申請" }));
    expect(screen.getByText(/保存していない入力があります/)).toBeTruthy();
    expect(box("セキュアブート").value).toBe("私");
  });

  it("何も変えずに保存して 409 なら、今の値を出し、「あなたの入力は残しています」とは言わない", async () => {
    const { user } = await open([
      ok(BEFORE),
      conflict,
      ok(view(SECOND, ["先の人1", "元2"])),
    ]);
    await user.click(button());
    await vi.waitFor(() => expect(box("セキュアブート").value).toBe("先の人1"));
    expect(screen.getByText(DETAIL)).toBeTruthy();
    expect(screen.queryByText(/あなたの入力は残しています/)).toBeNull();
  });

  it("承認待ちに変わっていたら、今の値で読むだけにし、保存できなかった入力を文で出す", async () => {
    const { user, sent, onDraftChange } = await open([
      ok(BEFORE),
      { status: 409, body: { detail: "承認待ちの版は編集できません" } },
      ok(view(SECOND, ["先の人1", "元2"], "pending")),
    ]);
    await type(user, "セキュアブート", "私");
    await user.click(button());
    expect(
      await screen.findByText("承認待ちの版は編集できません"),
    ).toBeTruthy();
    expect(await screen.findByText(/保存できなかった入力/)).toBeTruthy();
    expect(screen.getByText("セキュアブート：対応済み／私")).toBeTruthy();
    expect(screen.queryByText(/^鍵管理：/)).toBeNull();
    expect(box("セキュアブート").value).toBe("先の人1");
    expect(box("セキュアブート").disabled).toBe(true);
    expect(button().disabled).toBe(true);
    expect(sent()).toHaveLength(1);
    // 書けない版の入力は、ログインの期限切れに備えて預けない
    await lastDraft(onDraftChange, null);
  });

  // 版が変わっていたら（申請・承認されて承認済みになった、次の版の下書きができた）、
  // 古い版に打った入力を欄に戻さない（ログインの期限切れで預かった入力を戻すときと同じ決まり）
  it.each([
    [
      "承認済みになった",
      like(view(SECOND, ["先の人1", "元2"], "approved"), {}),
    ],
    [
      "次の版の下書きができた",
      like(view(SECOND, ["先の人1", "元2"]), {
        assessment: like(real.assessment!, {
          id: 8,
          version: 3,
          status: "draft",
        }),
        approved_versions: [1, 2],
      }),
    ],
  ])(
    "版が変わっていたら（%s）、欄は今の値にし、保存できなかった入力を文で出す",
    async (_, latest) => {
      const { user } = await open([ok(BEFORE), conflict, ok(latest)]);
      await type(user, "セキュアブート", "私");
      await user.click(button());
      expect(await screen.findByText(/保存できなかった入力/)).toBeTruthy();
      expect(screen.getByText("セキュアブート：対応済み／私")).toBeTruthy();
      expect(box("セキュアブート").value).toBe("先の人1");
      expect(screen.queryByText(/あなたの入力は残しています/)).toBeNull();
    },
  );

  // 承認済みの版から入力を始めたとき、間にほかの版の承認があって下書きが
  // 2つ以上先の版なら、読んでいない版なので入力を戻さない。1つ先（自分が読んだ版の続き）なら戻す
  const approvedBefore = view(FIRST, ["元1", "元2"], "approved");
  const draftOf = (version: number) =>
    like(view(SECOND, ["先の人1", "元2"]), {
      assessment: like(real.assessment!, { id: 9, version, status: "draft" }),
      approved_versions: approvedOf({ version, status: "draft" }),
    });

  it("承認済みの版から始めて、2つ先の版の下書きができていたら、入力を欄に戻さず文で出す", async () => {
    const { user } = await open([ok(approvedBefore), conflict, ok(draftOf(4))]);
    await type(user, "セキュアブート", "私");
    await user.click(button());
    expect(await screen.findByText(/保存できなかった入力/)).toBeTruthy();
    expect(screen.getByText("セキュアブート：対応済み／私")).toBeTruthy();
    expect(box("セキュアブート").value).toBe("先の人1");
  });

  it("承認済みの版から始めて、次の版の下書きができていたら、入力を欄に残す", async () => {
    const { user } = await open([ok(approvedBefore), conflict, ok(draftOf(3))]);
    await type(user, "セキュアブート", "私");
    await user.click(button());
    expect(await screen.findByText(DETAIL)).toBeTruthy();
    expect(box("セキュアブート").value).toBe("私");
    expect(screen.queryByText(/保存できなかった入力/)).toBeNull();
  });

  it("差し戻された版から始めて、同じ版が下書きに戻っていたら、入力を欄に残す", async () => {
    const { user } = await open([
      ok(view(FIRST, ["元1", "元2"], "rejected")),
      conflict,
      ok(view(SECOND, ["先の人1", "元2"])),
    ]);
    await type(user, "セキュアブート", "私");
    await user.click(button());
    expect(await screen.findByText(/あなたの入力は残しています/)).toBeTruthy();
    expect(box("セキュアブート").value).toBe("私");
    expect(screen.queryByText(/保存できなかった入力/)).toBeNull();
  });

  it("409 のあとの読み直しの途中で別の ECU に移ったら、前の ECU の応答を出さない", async () => {
    let reads = 0;
    let finish: (response: Response) => void = () => undefined;
    const reply = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status });
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input, init) => {
        if (init?.method === "PUT") return reply(conflict.body, 409);
        if (String(input).includes("/ecus/13/"))
          return reply(view(SECOND, ["別の ECU", "元2"]));
        reads += 1;
        if (reads === 1) return reply(BEFORE);
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      }),
    );
    const form = (ecuId: number) => (
      <AssessmentForm token="5" ecuId={ecuId} role="editor" />
    );
    const { rerender } = render(form(12));
    await screen.findByLabelText("セキュアブート の根拠");
    const user = userEvent.setup();
    await type(user, "セキュアブート", "私");
    await user.click(button());
    await vi.waitFor(() => expect(reads).toBe(2));
    rerender(form(13));
    await vi.waitFor(() =>
      expect(box("セキュアブート").value).toBe("別の ECU"),
    );
    finish(reply(view(SECOND, ["前の ECU", "元2"])));
    // 応答を受け取り終わると、保存のボタンがまた押せる
    await vi.waitFor(() => expect(box("セキュアブート").disabled).toBe(false));
    expect(box("セキュアブート").value).toBe("別の ECU");
    expect(screen.queryByText(/読み直しました/)).toBeNull();
  });

  // お知らせは出した時の版についてのもの。申請で版を出し直したら残さない
  it("409 のお知らせは、そのあと申請が通ったら消す", async () => {
    const { user } = await open([
      ok(BEFORE),
      conflict,
      ok(draftOf(3)),
      ok(
        like(draftOf(3), {
          assessment: { ...draftOf(3).assessment!, status: "pending" },
        }),
      ),
    ]);
    await type(user, "セキュアブート", "私");
    await user.click(button());
    expect(await screen.findByText(/保存できなかった入力/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "承認申請" }));
    await screen.findByText("版 3：承認待ち");
    expect(screen.queryByText(/保存できなかった入力/)).toBeNull();
    expect(screen.queryByText("セキュアブート：対応済み／私")).toBeNull();
  });

  it("409 のあとの読み直しに失敗したら、409 の理由を出し、入力は残す", async () => {
    const { user } = await open([
      ok(BEFORE),
      conflict,
      { status: 500, body: {} },
    ]);
    await type(user, "セキュアブート", "私");
    await user.click(button());
    expect(await screen.findByText(DETAIL)).toBeTruthy();
    expect(box("セキュアブート").value).toBe("私");
    expect(button().disabled).toBe(false);
  });

  it("ログインの期限切れで預かった入力は、預かった時の印で保存する。409 なら今の値を知らせる", async () => {
    const now = view(SECOND, ["先の人1", "元2"]);
    const { user, sent, onDraftChange } = await open(
      [ok(now), conflict, ok(now), ok(view(SECOND, ["私", "元2"]))],
      {
        base: BEFORE.assessment,
        revision: FIRST,
        rows: [
          {
            item_id: BEFORE.entries[0]!.item_id,
            status: "done",
            evidence: "私",
            planned_date: "",
          },
        ],
      },
    );
    expect(box("セキュアブート").value).toBe("私");
    // もう一度期限が切れても、元の印のまま預ける
    await lastDraft(
      onDraftChange,
      expect.objectContaining({ revision: FIRST }),
    );
    await user.click(button());
    expect(
      await screen.findByText("セキュアブート：対応済み／先の人1"),
    ).toBeTruthy();
    expect(box("セキュアブート").value).toBe("私");
    await user.click(button());
    await screen.findByText("保存しました");
    expect(sent().map((b) => b.revision)).toEqual([FIRST, SECOND]);
  });

  // 戻した入力では始めた時の値が分からないので、「ほかの人も変えた」と言い切らない
  it("預かった入力を戻したあとの 409 では、ほかの人が変えたとは言わず、今の値があなたの入力と違う項目として出す", async () => {
    const now = view(SECOND, ["元1", "先の人2"]);
    const { user } = await open([ok(now), conflict, ok(now)], {
      base: BEFORE.assessment,
      revision: FIRST,
      rows: [
        {
          item_id: BEFORE.entries[0]!.item_id,
          status: "done",
          evidence: "私",
          planned_date: "",
        },
      ],
    });
    await user.click(button());
    expect(
      await screen.findByText("セキュアブート：対応済み／元1"),
    ).toBeTruthy();
    expect(screen.queryByText(/ほかの人も変えた項目/)).toBeNull();
    expect(
      screen.getByText(/今保存されている値が、あなたの入力と違う項目/),
    ).toBeTruthy();
  });

  it("申請が 409 で読み直したあとは、新しい印で保存する", async () => {
    const { user, sent } = await open([
      ok(BEFORE),
      conflict,
      ok(view(SECOND, ["先の人1", "元2"])),
      ok(view(SECOND, ["私", "元2"])),
    ]);
    await user.click(screen.getByRole("button", { name: "承認申請" }));
    await screen.findByText(DETAIL);
    await vi.waitFor(() => expect(box("セキュアブート").value).toBe("先の人1"));
    await type(user, "セキュアブート", "私");
    await user.click(button());
    await screen.findByText("保存しました");
    expect(sent().map((b) => b.revision)).toEqual([SECOND]);
  });
});
