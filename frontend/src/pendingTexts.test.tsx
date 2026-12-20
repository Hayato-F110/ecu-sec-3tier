// 書きかけのコメントを知らせなく失わない（SC3-62）・コメントの画面の軽い指摘（SC3-63）。
// テストの一覧は docs/test-plans/SC3-62.md。応答の形は、API の実際の応答（SC3-30）から取る
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./App";
import type {
  AssessmentView,
  CommentsView,
  EcuSummary,
  MatrixView,
} from "./api";
import assessmentJson from "./fixtures/assessment-pending.json";
import commentsJson from "./fixtures/comments-editor.json";
import ecusJson from "./fixtures/ecus.json";
import matrixJson from "./fixtures/matrix.json";
import { approvedOf, like } from "./like";

const realComments = commentsJson as CommentsView;
const realMatrix = matrixJson as MatrixView;
const realPending = assessmentJson as AssessmentView;
// コメントの見本の最新の承認済みの版（版2）の、次の版
const PENDING = like(realPending, {
  assessment: { ...realPending.assessment!, version: 3 },
  approved_versions: [1, 2],
});
const ECUS = [like((ecusJson as EcuSummary[])[0]!, { id: 1, name: "ECU1" })];

const question = (id: number, body: string) =>
  like(realComments.threads[0]!, {
    id,
    kind: "question",
    item_id: null,
    body,
    unread: false,
    answers: [],
  });

const commentsOf = (ecuId: number, version = 2): CommentsView =>
  like(realComments, {
    ecu_name: `ECU${ecuId}`,
    part_no: `DMY-A00${ecuId}`,
    version,
    approved_versions: approvedOf({ version, status: "approved" }),
    items: [{ id: 11, code: "SB", title: "セキュアブート" }],
    threads:
      version === 2
        ? [
            question(ecuId * 100 + 1, "試験の結果の資料はどれですか"),
            question(ecuId * 100 + 2, "鍵の保管はどこですか"),
          ]
        : [],
  });

const rowOf = (ecuId: number) =>
  like(realMatrix.rows[0]!, {
    ecu_id: ecuId,
    supplier_id: 100,
    supplier_name: "架空電装 A 社",
    ecu_name: `ECU${ecuId}`,
    part_no: `DMY-A00${ecuId}`,
    version: 2,
    review_status: "unreviewed",
    unread_count: 0,
    cells: [],
  });

type Sent = { url: string; body: Record<string, unknown> };

/** API の代わり。中身と、次の応答の失敗をテストから変えられる */
const makeServer = () => {
  const state = {
    expired: false, // 今のトークンを期限切れにする（ログインし直すと戻る）
    comments: new Map([1, 2].map((id) => [id, commentsOf(id)])),
    rows: [rowOf(1), rowOf(2)],
    readStatus: 200, // コメント・マトリクスの読み取りの応答
    sendStatus: 200, // 質問・回答・確認の応答
    sent: [] as Sent[],
    matrixReads: 0,
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(status === 200 ? body : { detail: "理由" }), {
      status,
    });
  const logInAs = (init?: RequestInit) => {
    const { email } = JSON.parse(String(init?.body)) as { email: string };
    state.expired = false;
    return json({
      access_token: `tok-${Math.random()}`,
      token_type: "bearer",
      expires_in: 1800,
      role: email.startsWith("oem-") ? "reviewer" : "approver",
    });
  };
  const answerPost = (path: string, init: RequestInit) => {
    state.sent.push({
      url: path,
      body: JSON.parse(String(init.body ?? "{}")) as Sent["body"],
    });
    if (path.endsWith("/approve"))
      return json(
        like(PENDING, {
          assessment: { ...PENDING.assessment!, status: "approved" },
          approved_versions: [1, 2, 3],
          can_approve: false,
          can_reject: false,
        }),
      );
    return json({ id: 999 }, state.sendStatus);
  };
  const answerGet = (path: string) => {
    const ecuId = Number(/\/ecus\/(\d+)/.exec(path)?.[1]);
    if (path.endsWith("/comments"))
      return json(state.comments.get(ecuId), state.readStatus);
    if (path.endsWith("/assessment")) return json(PENDING);
    if (path === "/api/matrix") {
      state.matrixReads += 1;
      return json({ items: [], rows: state.rows }, state.readStatus);
    }
    if (path === "/api/ecus") return json(ECUS);
    if (/\/versions\/\d+$/.test(path))
      return json({ version: 2, approved_at: null, entries: [] });
    return json([]);
  };
  const answer = (url: string, init?: RequestInit): Response => {
    if (url === "/api/auth/login") return logInAs(init);
    if (state.expired) return json({}, 401);
    const path = url.split("?")[0]!;
    return init?.method === "POST" ? answerPost(path, init) : answerGet(path);
  };
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => answer(String(input), init)),
  );
  return state;
};

let server: ReturnType<typeof makeServer>;
beforeEach(() => {
  server = makeServer();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const OEM = "oem-reviewer@example.com";
const OEM2 = "oem-reviewer2@example.com";
const APPROVER = "a-approver@example.com";

const logIn = async (email: string) => {
  fireEvent.change(await screen.findByLabelText("メールアドレス"), {
    target: { value: email },
  });
  fireEvent.change(screen.getByLabelText("パスワード"), {
    target: { value: "pw" },
  });
  fireEvent.click(screen.getByRole("button", { name: "ログイン" }));
};

/** ログインして、役割の最初のページに移り終わるまで待つ */
const start = async (email: string) => {
  render(
    <MemoryRouter>
      <App />
    </MemoryRouter>,
  );
  await logIn(email);
  await screen.findByRole("heading", {
    level: 2,
    name: /^(一括確認マトリクス|自社 ECU 一覧)$/,
  });
};

const reasonBox = (ecuId = 1) =>
  screen.findByLabelText<HTMLTextAreaElement>(
    `架空電装 A 社 DMY-A00${ecuId} の修正依頼の理由`,
  );
const questionBox = () => screen.findByLabelText<HTMLTextAreaElement>("質問");
const answerBoxes = () =>
  screen.findAllByRole<HTMLTextAreaElement>("textbox", { name: /^回答/ });
const write = (box: HTMLElement, value: string) =>
  fireEvent.change(box, { target: { value } });

/** マトリクスから、その ECU のコメントを開く */
const openComments = async (ecuId = 1) => {
  await reasonBox(ecuId);
  const link = screen
    .getAllByRole("link")
    .find((a) => a.getAttribute("href") === `/matrix/ecus/${ecuId}`)!;
  fireEvent.click(link);
  await screen.findByText(`ECU${ecuId}（DMY-A00${ecuId}）`);
};
const backToMatrix = async () => {
  fireEvent.click(screen.getByRole("link", { name: /一括確認マトリクスへ/ }));
  await reasonBox();
};

/** 期限切れにして、読み直しのボタンで 401 を起こす */
const expire = async (button: string) => {
  server.expired = true;
  fireEvent.click(screen.getByRole("button", { name: button }));
  await screen.findByText("ログインしてください");
};
const READ_COMMENTS = "最新のコメントを表示";
const READ_MATRIX = "最新の表を表示";

/** 承認者で、ECU の入力とコメントの画面を開く */
const openAsApprover = async () => {
  await start(APPROVER);
  fireEvent.click(await screen.findByRole("link", { name: "ECU1" }));
  await screen.findByText("版 2 のコメント");
};

describe("書きかけを知らせなく失わない（SC3-62）", () => {
  it("期限切れのあと同じ人がログインすると、質問と、その対象の選択が戻る", async () => {
    await start(OEM);
    await openComments();
    write(await questionBox(), "書きかけの質問");
    fireEvent.change(screen.getByLabelText("質問の対象"), {
      target: { value: "11" },
    });
    await expire(READ_COMMENTS);
    await logIn(OEM.toUpperCase().replace("OEM-", "oem-"));
    expect((await questionBox()).value).toBe("書きかけの質問");
    expect(screen.getByLabelText<HTMLSelectElement>("質問の対象").value).toBe(
      "11",
    );
  });

  it("期限切れのあと同じ人がログインすると、修正依頼の理由が戻る", async () => {
    await start(OEM);
    write(await reasonBox(), "書きかけの理由");
    await expire(READ_MATRIX);
    await logIn(OEM);
    expect((await reasonBox()).value).toBe("書きかけの理由");
  });

  it("別の人がログインしたら渡さず、そのあと前の人が戻っても返さない", async () => {
    await start(OEM);
    write(await reasonBox(), "前の人の理由");
    await expire(READ_MATRIX);
    await logIn(OEM2);
    expect((await reasonBox()).value).toBe("");
    expect(document.body.textContent).not.toContain("前の人の理由");
    await expire(READ_MATRIX);
    await logIn(OEM);
    expect((await reasonBox()).value).toBe("");
  });

  it("ログアウトしたら、同じ人でも戻さない", async () => {
    await start(OEM);
    write(await reasonBox(), "書きかけの理由");
    fireEvent.click(screen.getByRole("button", { name: "ログアウト" }));
    await logIn(OEM);
    expect((await reasonBox()).value).toBe("");
  });

  it("絞り込みを変えて戻しても理由が残り、確認完了は押せないまま", async () => {
    await start(OEM);
    write(await reasonBox(), "書きかけの理由");
    const filter = screen.getByLabelText("確認状況");
    const rows = server.rows;
    server.rows = [];
    fireEvent.change(filter, { target: { value: "confirmed" } });
    await screen.findByText("該当なし");
    server.rows = rows;
    fireEvent.change(filter, { target: { value: "" } });
    expect((await reasonBox()).value).toBe("書きかけの理由");
    expect(
      screen.getAllByRole<HTMLButtonElement>("button", {
        name: /^確認完了/,
      })[0]!.disabled,
    ).toBe(true);
  });

  it("「コメント」を開いて戻っても、理由が残る", async () => {
    await start(OEM);
    write(await reasonBox(), "書きかけの理由");
    await openComments();
    await backToMatrix();
    expect((await reasonBox()).value).toBe("書きかけの理由");
  });

  it("ほかの ECU の欄には出さない", async () => {
    await start(OEM);
    write(await reasonBox(1), "ECU1 の理由");
    expect((await reasonBox(2)).value).toBe("");
    await openComments(1);
    write(await questionBox(), "ECU1 の質問");
    await backToMatrix();
    await openComments(2);
    expect((await questionBox()).value).toBe("");
    await backToMatrix();
    await openComments(1);
    expect((await questionBox()).value).toBe("ECU1 の質問");
  });

  it("2つの質問への書きかけの回答を、期限切れのあとも取り違えない", async () => {
    await openAsApprover();
    const boxes = await answerBoxes();
    write(boxes[0]!, "1つ目の回答");
    write(boxes[1]!, "2つ目の回答");
    await expire(READ_COMMENTS);
    await logIn(APPROVER);
    expect((await answerBoxes()).map((b) => b.value)).toEqual([
      "1つ目の回答",
      "2つ目の回答",
    ]);
  });

  it("新しい版が承認されたら、新しい欄に入れず、読むだけで出す。消せる", async () => {
    await start(OEM);
    await openComments();
    write(await questionBox(), "版2についての質問");
    server.comments.set(1, commentsOf(1, 3));
    fireEvent.click(screen.getByRole("button", { name: READ_COMMENTS }));
    await screen.findByText("版 3 のコメント");
    expect((await questionBox()).value).toBe("");
    expect(screen.getByText(/前の版に書きかけた文/)).toBeTruthy();
    expect(screen.getByText("版2についての質問").tagName).toBe("P");
    fireEvent.click(screen.getByRole("button", { name: /^消す/ }));
    expect(screen.queryByText("版2についての質問")).toBeNull();
    expect(screen.queryByText(/前の版に書きかけた文/)).toBeNull();
  });

  it.each([
    ["新しい版が承認された", { version: 3 }, /前の版に書きかけた文/],
    [
      "ほかの人が確認を終えた",
      { review_status: "confirmed" as const },
      /送れなくなった文/,
    ],
  ])(
    "マトリクスで%sときも、書きかけの理由を読むだけで出す",
    async (_name, over, label) => {
      await start(OEM);
      write(await reasonBox(), "版2についての理由");
      server.rows = [like(rowOf(1), over), rowOf(2)];
      fireEvent.click(screen.getByRole("button", { name: READ_MATRIX }));
      expect(await screen.findByText(label)).toBeTruthy();
      expect(screen.queryByDisplayValue("版2についての理由")).toBeNull();
      expect(screen.getByText("版2についての理由")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: /^消す/ }));
      expect(screen.queryByText("版2についての理由")).toBeNull();
    },
  );

  it("送れた文は、開き直しても戻らない", async () => {
    await start(OEM);
    await openComments();
    write(await questionBox(), "送る質問");
    fireEvent.click(screen.getByRole("button", { name: "質問する" }));
    await waitFor(async () => expect((await questionBox()).value).toBe(""));
    await backToMatrix();
    await openComments();
    expect((await questionBox()).value).toBe("");
  });

  it("送れなかった文は、開き直しても残る", async () => {
    server.sendStatus = 409;
    await start(OEM);
    await openComments();
    write(await questionBox(), "送れない質問");
    fireEvent.click(screen.getByRole("button", { name: "質問する" }));
    await screen.findByRole("alert");
    await backToMatrix();
    await openComments();
    expect((await questionBox()).value).toBe("送れない質問");
  });

  it("書きかけの回答があるまま承認を押すと、送らずに知らせる。消すと承認できる", async () => {
    await openAsApprover();
    const [first] = await answerBoxes();
    write(first!, "書きかけの回答");
    const approve = await screen.findByRole("button", { name: "承認" });
    fireEvent.click(approve);
    // どの版のコメントの書きかけかを示す（古い版のコメントを表示していると、書きかけが画面にないため）
    const NOTICE =
      /^版 \d+ のコメントに書きかけの回答があります。コメントで版 \d+ を表示して、先に送るか、消してください$/;
    expect(await screen.findByText(NOTICE)).toBeTruthy();
    expect(server.sent).toEqual([]);
    write(first!, "");
    expect(screen.queryByText(NOTICE)).toBeNull();
    fireEvent.click(approve);
    await waitFor(() =>
      expect(server.sent.map((s) => s.url)).toEqual(["/api/ecus/1/approve"]),
    );
  });

  // 一度消えた知らせは、承認を押し直すまで出さない
  it("書きかけを消して知らせが消えたあと、また書き始めても、承認を押すまで知らせを出さない", async () => {
    await openAsApprover();
    const [first] = await answerBoxes();
    write(first!, "書きかけの回答");
    fireEvent.click(await screen.findByRole("button", { name: "承認" }));
    const NOTICE = /書きかけの回答があります/;
    expect(await screen.findByText(NOTICE)).toBeTruthy();
    write(first!, "");
    expect(screen.queryByText(NOTICE)).toBeNull();
    write(first!, "また書いた回答");
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it("ブラウザの保存場所には書かない", async () => {
    await start(OEM);
    write(await reasonBox(), "書きかけの理由");
    expect(sessionStorage.length + localStorage.length).toBe(0);
  });
});

describe("コメントの画面の軽い指摘（SC3-63）", () => {
  it("送信は成功し、読み直しに失敗したら、「送りました」と失敗の理由の両方を出す", async () => {
    await start(OEM);
    await openComments();
    const box = await questionBox();
    write(box, "鍵の保管は？");
    server.readStatus = 502;
    fireEvent.click(screen.getByRole("button", { name: "質問する" }));
    expect(await screen.findByText("送りました")).toBeTruthy();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect((await questionBox()).value).toBe("");
    // 次に書き始めたら消す
    write(await questionBox(), "次の質問");
    expect(screen.queryByText("送りました")).toBeNull();
  });

  it("確認も、送信のあとの読み直しに失敗したら「送りました」と出す", async () => {
    await start(OEM);
    await reasonBox();
    server.readStatus = 502;
    fireEvent.click(screen.getAllByRole("button", { name: /^確認完了/ })[0]!);
    expect(await screen.findByText("送りました")).toBeTruthy();
    expect(await screen.findByRole("alert")).toBeTruthy();
  });

  // 読み直しと同じく、403 も 404 も「見られなくなった」として扱う
  const HIDDEN = { 403: "この操作の権限がありません", 404: "見つかりません" };

  it.each([403, 404] as const)(
    "質問が %d で断られたら、前に読んだコメントを消して、理由を出す",
    async (status) => {
      await start(OEM);
      await openComments();
      write(await questionBox(), "鍵の保管は？");
      server.sendStatus = status;
      fireEvent.click(screen.getByRole("button", { name: "質問する" }));
      expect((await screen.findByRole("alert")).textContent).toBe(
        HIDDEN[status],
      );
      expect(screen.queryByText("試験の結果の資料はどれですか")).toBeNull();
      expect(screen.queryByText("ECU1（DMY-A001）")).toBeNull();
      expect(screen.getByRole("button", { name: READ_COMMENTS })).toBeTruthy();
    },
  );

  it.each([
    [403, 200],
    [404, 200],
    [404, 502],
  ] as const)(
    "確認が %d で断られたら、その行を消し、理由を出す（読み直しは %d）",
    async (status, readStatus) => {
      await start(OEM);
      await reasonBox();
      server.sendStatus = status;
      server.rows = [rowOf(2)];
      server.readStatus = readStatus;
      const reads = server.matrixReads;
      fireEvent.click(screen.getAllByRole("button", { name: /^確認完了/ })[0]!);
      await waitFor(() => expect(server.matrixReads).toBe(reads + 1));
      await waitFor(() => expect(screen.queryByText("DMY-A001")).toBeNull());
      expect(screen.getByText("DMY-A002")).toBeTruthy();
      expect(screen.getAllByRole("alert").map((a) => a.textContent)).toContain(
        HIDDEN[status],
      );
      // 読み直したら、前の理由は消す
      server.readStatus = 200;
      fireEvent.click(screen.getByRole("button", { name: READ_MATRIX }));
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    },
  );

  it("403・404 でない失敗では、読んだ内容と書きかけを残す", async () => {
    await start(OEM);
    await openComments();
    write(await questionBox(), "鍵の保管は？");
    server.sendStatus = 409;
    fireEvent.click(screen.getByRole("button", { name: "質問する" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText("試験の結果の資料はどれですか")).toBeTruthy();
    expect((await questionBox()).value).toBe("鍵の保管は？");
    expect(screen.queryByText("送りました")).toBeNull();
  });

  it("マトリクスのボタンとリンクの名前は、行ごとに違い、見えている文字で始まる", async () => {
    await start(OEM);
    await reasonBox();
    const table = within(screen.getByRole("table"));
    for (const [role, visible] of [
      ["button", "確認完了"],
      ["button", "修正依頼"],
      ["link", "コメント"],
    ] as const) {
      const found = table.getAllByRole(role, {
        name: new RegExp(`^${visible}`),
      });
      expect(found.map((e) => e.textContent)).toEqual([visible, visible]);
      expect(found.map((e) => e.getAttribute("aria-label"))).toEqual([
        `${visible}：架空電装 A 社 DMY-A001`,
        `${visible}：架空電装 A 社 DMY-A002`,
      ]);
    }
  });

  // 品番は会社ごとにしか重ならない決まりなので、会社名も名前に入れる
  it("別の会社の同じ品番の行も、ボタンとリンクの名前が違う", async () => {
    server.rows = [
      rowOf(1),
      like(rowOf(2), {
        supplier_id: 200,
        supplier_name: "架空電装 B 社",
        part_no: "DMY-A001",
      }),
    ];
    await start(OEM);
    await reasonBox();
    const table = within(screen.getByRole("table"));
    for (const [role, visible] of [
      ["button", "確認完了"],
      ["button", "修正依頼"],
      ["link", "コメント"],
    ] as const) {
      const names = table
        .getAllByRole(role, { name: new RegExp(`^${visible}`) })
        .map((e) => e.getAttribute("aria-label"));
      expect(new Set(names).size).toBe(2);
    }
  });

  it("回答の欄とボタンの名前は、質問ごとに違い、見えている文字で始まる", async () => {
    await openAsApprover();
    const names = [
      "質問1「試験の結果の資料はどれですか」",
      "質問2「鍵の保管はどこですか」",
    ];
    expect(
      (await answerBoxes()).map((b) => b.getAttribute("aria-label")),
    ).toEqual(names.map((n) => `回答：${n}`));
    expect(
      screen
        .getAllByRole("button", { name: /^回答する/ })
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(names.map((n) => `回答する：${n}`));
  });
});
