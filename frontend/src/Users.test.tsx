// Users.tsx のテスト：利用者の一覧・追加・役割の変更・無効化・ログインの止めの解除
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { setUnauthorizedHandler, type UserRow, type UsersView } from "./api";
import supplierJson from "./fixtures/users-supplier-admin.json";
import sysJson from "./fixtures/users-sys-admin.json";
import { like, type Loose } from "./like";
import { Users } from "./Users";

// docs/test-plans/SC3-16.md の画面 1〜4。応答の形は、API の実際の応答（SC3-30）から取る
const supplier = supplierJson satisfies Loose<UsersView> as UsersView;
const sys = sysJson satisfies Loose<UsersView> as UsersView;
const other = supplier.users.find((u) => u.role === "editor")!;
const me = supplier.users.find((u) => u.is_me)!;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

type Call = { method: string; url: string; body: unknown };

/** GET は views を順に返す（最後のものを返し続ける）。ほかは write の応答 */
const stubApi = (
  views: UsersView[],
  write: () => Response | Promise<Response>,
) => {
  const calls: Call[] = [];
  let reads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url: String(input), body });
      if (method !== "GET") return write();
      reads += 1;
      return json(views[Math.min(reads, views.length) - 1]);
    }),
  );
  return calls;
};

const writes = (calls: Call[]) => calls.filter((c) => c.method !== "GET");
const rowOf = (email: string) => screen.getByText(email).closest("tr")!;
const options = (label: string) =>
  within(screen.getByLabelText(label))
    .getAllByRole("option")
    .map((o) => o.textContent);

const fill = (email: string, password: string) => {
  fireEvent.change(screen.getByLabelText("メールアドレス"), {
    target: { value: email },
  });
  fireEvent.change(screen.getByLabelText("初めのパスワード"), {
    target: { value: password },
  });
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setUnauthorizedHandler(null);
});

describe("ユーザー管理の一覧", () => {
  // SC3-17 画面 C3：一覧・選択肢に出るどの文字も、HTML・プログラムとして動かない
  it("XSS：会社の名前・メールアドレスに差し込まれた HTML は文字のまま出て動かない", async () => {
    const attack = (label: string) =>
      `<script>window.__hacked="${label}"</script><img src=x onerror="window.__hacked='${label}'">`;
    const odd: UserRow = like(sys.users[1]!, {
      id: 901,
      company_name: attack("company"),
      email: `${attack("email")}@example.com`,
    });
    stubApi(
      [
        {
          users: [...sys.users, odd],
          companies: [
            ...sys.companies,
            { id: 999, name: attack("choice"), type: "supplier" },
          ],
        },
      ],
      () => json({}),
    );
    const { container } = render(<Users token="t" />);
    expect(
      (await screen.findAllByText(attack("company"), { exact: false })).length,
    ).toBeGreaterThan(0);
    for (const label of ["email", "choice"]) {
      expect(
        screen.getAllByText(attack(label), { exact: false }).length,
      ).toBeGreaterThan(0);
    }
    expect((window as { __hacked?: unknown }).__hacked).toBeUndefined();
    expect(container.querySelector("script, img")).toBeNull();
  });

  it("メールアドレス・会社・役割・有効/無効が出る", async () => {
    const off: UserRow = like(other, {
      id: 900,
      email: "off@example.com",
      is_active: false,
    });
    stubApi([{ ...supplier, users: [me, other, off] }], () => json({}));
    render(<Users token="t" />);
    await screen.findByText("off@example.com");
    expect(within(rowOf("off@example.com")).getByText("無効")).toBeTruthy();
    expect(within(rowOf(other.email)).getByText("有効")).toBeTruthy();
    expect(
      within(rowOf(other.email)).getByText(other.company_name),
    ).toBeTruthy();
    expect(
      within(rowOf(other.email)).getByLabelText<HTMLSelectElement>(
        `${other.email} の役割`,
      ).value,
    ).toBe("editor");
  });

  it("会社の種類と合わない役割の人は、その役割のまま出て、正しい役割に変えられる", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const wrong = { ...other, role: "reviewer" as const };
    const calls = stubApi([{ ...supplier, users: [wrong] }], () => json(other));
    render(<Users token="t" />);
    const select = await screen.findByLabelText<HTMLSelectElement>(
      `${other.email} の役割`,
    );
    expect(select.selectedOptions[0]!.textContent).toBe("確認者");
    expect(select.selectedOptions[0]!.disabled).toBe(true);
    fireEvent.change(select, { target: { value: "supplier_admin" } });
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]!.body).toEqual({ role: "supplier_admin" });
  });

  it("追加を送っている間は表の操作ができず、表の操作の間は追加できない", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const dones: ((r: Response) => void)[] = [];
    const calls = stubApi(
      [supplier],
      () => new Promise<Response>((r) => dones.push(r)),
    );
    render(<Users token="t" />);
    await screen.findByText(other.email);
    const add = screen.getByRole<HTMLButtonElement>("button", { name: "追加" });
    const off = () =>
      within(rowOf(other.email)).getByRole<HTMLButtonElement>("button");
    fill("n@example.com", "a long password here");
    fireEvent.click(add);
    expect(off().disabled).toBe(true);
    dones[0]!(json(other));
    await waitFor(() => expect(off().disabled).toBe(false));
    fill("n@example.com", "a long password here");
    fireEvent.click(off());
    expect(add.disabled).toBe(true);
    fireEvent.submit(add.form!);
    await waitFor(() => expect(writes(calls)).toHaveLength(2));
    dones[1]!(json(other));
    await waitFor(() => expect(add.disabled).toBe(false));
    expect(writes(calls).map((c) => c.method)).toEqual(["POST", "PATCH"]);
  });

  it("操作のあとの読み直しの途中でログインした人が変わったら、前の人の一覧は出さない", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const reads: ((r: Response) => void)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>((_input, init) =>
        (init?.method ?? "GET") !== "GET"
          ? Promise.resolve(json(other))
          : new Promise<Response>((r) => reads.push(r)),
      ),
    );
    const { rerender } = render(<Users token="first" />);
    await waitFor(() => expect(reads).toHaveLength(1));
    reads[0]!(json(supplier));
    await screen.findByText(other.email);
    fireEvent.click(
      within(rowOf(other.email)).getByRole("button", { name: "無効にする" }),
    );
    await waitFor(() => expect(reads).toHaveLength(2));
    rerender(<Users token="second" />);
    await waitFor(() => expect(reads).toHaveLength(3));
    const only = (email: string) => ({
      ...supplier,
      users: [{ ...other, email }],
    });
    reads[2]!(json(only("second@example.com")));
    await screen.findByText("second@example.com");
    reads[1]!(json(only("first@example.com")));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("first@example.com")).toBeNull();
  });

  it("自分の行は操作できない", async () => {
    stubApi([supplier], () => json({}));
    render(<Users token="t" />);
    await screen.findByText(me.email);
    expect(within(rowOf(me.email)).queryByRole("button")).toBeNull();
    expect(within(rowOf(me.email)).queryByRole("combobox")).toBeNull();
    expect(within(rowOf(me.email)).getByText("サプライヤ管理者")).toBeTruthy();
  });

  it.each([
    [403, "この操作の権限がありません"],
    [404, "見つかりません"],
    [500, "API の呼び出しに失敗しました（500）"],
  ])("一覧が %i なら、文言だけを出す", async (status, text) => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => json({ detail: "x" }, status)),
    );
    render(<Users token="t" />);
    expect((await screen.findByRole("alert")).textContent).toBe(text);
    expect(screen.queryByLabelText("メールアドレス")).toBeNull();
  });

  it("ログインした人が変わったあとに届いた、前の人の一覧は出さない", async () => {
    const resolvers: ((r: Response) => void)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(
        () => new Promise<Response>((r) => resolvers.push(r)),
      ),
    );
    const { rerender } = render(<Users token="first" />);
    rerender(<Users token="second" />);
    expect(resolvers).toHaveLength(2);
    const only = (email: string): UsersView => ({
      ...supplier,
      users: [{ ...other, email }],
    });
    resolvers[1]!(json(only("second@example.com")));
    await screen.findByText("second@example.com");
    resolvers[0]!(json(only("first@example.com")));
    // 前の応答の処理（約束の連なり）が終わるまで待ってから見る
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("first@example.com")).toBeNull();
    expect(screen.getByText("second@example.com")).toBeTruthy();
  });

  it("通信の失敗の文言が出る", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => Promise.reject(new Error("x"))),
    );
    render(<Users token="t" />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "通信に失敗しました",
    );
  });
});

describe("追加", () => {
  it("サプライヤ管理者：会社は選ばず、3つの役割から選び、会社の番号を送らない", async () => {
    const calls = stubApi([supplier], () => json(other));
    render(<Users token="t" />);
    await screen.findByText(me.email);
    expect(screen.queryByLabelText("会社")).toBeNull();
    expect(options("役割")).toEqual(["サプライヤ管理者", "入力者", "承認者"]);
    fill("n@example.com", "a long password here");
    fireEvent.change(screen.getByLabelText("役割"), {
      target: { value: "approver" },
    });
    fireEvent.click(screen.getByRole("button", { name: "追加" }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]).toEqual({
      method: "POST",
      url: "/api/users",
      body: {
        email: "n@example.com",
        password: "a long password here",
        role: "approver",
      },
    });
    // 終わったら読み直し、入力を消す
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "GET")).toHaveLength(2),
    );
    await waitFor(() =>
      expect(
        screen.getByLabelText<HTMLInputElement>("メールアドレス").value,
      ).toBe(""),
    );
    expect(
      screen.getByLabelText<HTMLInputElement>("初めのパスワード").value,
    ).toBe("");
  });

  it("システム管理者：会社を変えると、選べる役割が切り替わる", async () => {
    const calls = stubApi([sys], () => json(other));
    render(<Users token="t" />);
    await screen.findByLabelText("会社");
    const oem = sys.companies.find((c) => c.type === "oem")!;
    const sup = sys.companies.find((c) => c.type === "supplier")!;
    const pick = (id: number) =>
      fireEvent.change(screen.getByLabelText("会社"), {
        target: { value: String(id) },
      });
    pick(oem.id);
    expect(options("役割")).toEqual(["システム管理者", "確認者"]);
    pick(sup.id);
    expect(options("役割")).toEqual(["サプライヤ管理者", "入力者", "承認者"]);
    fill("n@example.com", "a long password here");
    fireEvent.click(screen.getByRole("button", { name: "追加" }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    // 会社を変えたあとの役割は、その会社の選べる役割になっている
    expect(writes(calls)[0]!.body).toEqual({
      email: "n@example.com",
      password: "a long password here",
      role: "supplier_admin",
      company_id: sup.id,
    });
  });

  it.each([409, 422])(
    "%i なら理由が出て、パスワードだけ消える",
    async (status) => {
      stubApi([supplier], () => json({ detail: "断った理由" }, status));
      render(<Users token="t" />);
      await screen.findByText(me.email);
      fill("n@example.com", "a long password here");
      fireEvent.click(screen.getByRole("button", { name: "追加" }));
      expect((await screen.findByRole("alert")).textContent).toContain(
        "断った理由",
      );
      expect(
        screen.getByLabelText<HTMLInputElement>("メールアドレス").value,
      ).toBe("n@example.com");
      expect(
        screen.getByLabelText<HTMLInputElement>("初めのパスワード").value,
      ).toBe("");
    },
  );

  it("貼り付けたメールアドレスの前後の空白は、除いて送る", async () => {
    const calls = stubApi([supplier], () => json(other));
    render(<Users token="t" />);
    await screen.findByText(me.email);
    fill("  n@example.com ", "a long password here");
    fireEvent.click(screen.getByRole("button", { name: "追加" }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]!.body).toMatchObject({ email: "n@example.com" });
  });

  it("送っている間は、もう一度押せない", async () => {
    let done: (r: Response) => void = () => {};
    const calls = stubApi(
      [supplier],
      () => new Promise<Response>((r) => (done = r)),
    );
    render(<Users token="t" />);
    await screen.findByText(me.email);
    fill("n@example.com", "a long password here");
    const button = screen.getByRole<HTMLButtonElement>("button", {
      name: "追加",
    });
    fireEvent.click(button);
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    done(json(other));
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(writes(calls)).toHaveLength(1);
  });

  it("ボタンを通らずに2回送っても、1回だけ呼ぶ", async () => {
    let done: (r: Response) => void = () => {};
    const calls = stubApi(
      [supplier],
      () => new Promise<Response>((r) => (done = r)),
    );
    render(<Users token="t" />);
    await screen.findByText(me.email);
    fill("n@example.com", "a long password here");
    const button = screen.getByRole<HTMLButtonElement>("button", {
      name: "追加",
    });
    fireEvent.submit(button.form!);
    fireEvent.submit(button.form!);
    done(json(other));
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(writes(calls)).toHaveLength(1);
  });

  it("選んだ役割が、変えたあとの会社にないときは、その会社の最初の役割で送る", async () => {
    const calls = stubApi([sys], () => json(other));
    render(<Users token="t" />);
    await screen.findByLabelText("会社");
    const choose = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    const companyId = (type: string) =>
      String(sys.companies.find((c) => c.type === type)!.id);
    choose("会社", companyId("oem"));
    const reviewer = within(screen.getByLabelText("役割"))
      .getAllByRole<HTMLOptionElement>("option")
      .find((o) => o.textContent === "確認者")!.value;
    choose("役割", reviewer);
    choose("会社", companyId("supplier"));
    fill("n@example.com", "a long password here");
    fireEvent.click(screen.getByRole("button", { name: "追加" }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect((writes(calls)[0]!.body as { role: string }).role).toBe(
      "supplier_admin",
    );
  });

  it("パスワードの欄は隠し、ブラウザに自分のパスワードを入れさせない", async () => {
    stubApi([supplier], () => json({}));
    render(<Users token="t" />);
    const input =
      await screen.findByLabelText<HTMLInputElement>("初めのパスワード");
    expect(input.type).toBe("password");
    expect(input.autocomplete).toBe("new-password");
  });
});

describe("役割の変更と無効化", () => {
  it.each([
    ["無効にする", true, { is_active: false }],
    ["有効にする", false, { is_active: true }],
  ])("「%s」は、確かめてから呼び、読み直す", async (name, active, body) => {
    const target = like(other, { is_active: active });
    const after = like(other, { is_active: !active });
    const calls = stubApi(
      [
        { ...supplier, users: [me, target] },
        { ...supplier, users: [me, after] },
      ],
      () => json(after),
    );
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<Users token="t" />);
    await screen.findByText(target.email);
    fireEvent.click(screen.getByRole("button", { name }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(confirm.mock.calls[0]![0]).toContain(target.email);
    expect(writes(calls)[0]).toEqual({
      method: "PATCH",
      url: `/api/users/${target.id}`,
      body,
    });
    await screen.findByRole("button", {
      name: active ? "有効にする" : "無効にする",
    });
  });

  it("役割を選ぶと、確かめてから呼ぶ", async () => {
    const calls = stubApi([{ ...supplier, users: [me, other] }], () =>
      json(other),
    );
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<Users token="t" />);
    fireEvent.change(await screen.findByLabelText(`${other.email} の役割`), {
      target: { value: "approver" },
    });
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]!.body).toEqual({ role: "approver" });
  });

  it("確かめで断ると、呼ばない", async () => {
    const calls = stubApi([{ ...supplier, users: [me, other] }], () =>
      json(other),
    );
    vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<Users token="t" />);
    const select = await screen.findByLabelText<HTMLSelectElement>(
      `${other.email} の役割`,
    );
    fireEvent.change(select, { target: { value: "approver" } });
    fireEvent.click(screen.getByRole("button", { name: "無効にする" }));
    expect(writes(calls)).toHaveLength(0);
    expect(select.value).toBe("editor");
  });

  it("操作は終わったが一覧を読み直せないときは、失敗と区別して伝える", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    let reads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (_input, init) => {
        if ((init?.method ?? "GET") !== "GET") return json(other);
        reads += 1;
        return reads === 1 ? json(supplier) : json({}, 502);
      }),
    );
    render(<Users token="t" />);
    await screen.findByText(other.email);
    fireEvent.click(
      within(rowOf(other.email)).getByRole("button", { name: "無効にする" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "操作は終わりました。一覧を読み直せませんでした",
    );
  });

  it("1人への操作が 404 でも、一覧と追加の欄は残す", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    stubApi([supplier], () => json({ detail: "見つかりません" }, 404));
    render(<Users token="t" />);
    await screen.findByText(other.email);
    fireEvent.click(
      within(rowOf(other.email)).getByRole("button", { name: "無効にする" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "見つかりません",
    );
    expect(screen.getByText(other.email)).toBeTruthy();
    expect(screen.getByLabelText("メールアドレス")).toBeTruthy();
  });

  it("操作のあとの一覧の読み直しが 403・404 なら、前の一覧を残さない", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    for (const status of [403, 404]) {
      let reads = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_input, init) => {
          if ((init?.method ?? "GET") !== "GET") return json(other);
          reads += 1;
          return reads === 1 ? json(supplier) : json({}, status);
        }),
      );
      const { unmount } = render(<Users token="t" />);
      await screen.findByText(other.email);
      fireEvent.click(
        within(rowOf(other.email)).getByRole("button", { name: "無効にする" }),
      );
      await screen.findByRole("alert");
      expect(screen.queryByText(other.email)).toBeNull();
      unmount();
    }
  });

  it("断られたら理由を出し、一覧は残す", async () => {
    stubApi([{ ...supplier, users: [me, other] }], () =>
      json({ detail: "断った理由" }, 409),
    );
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<Users token="t" />);
    await screen.findByText(other.email);
    fireEvent.click(screen.getByRole("button", { name: "無効にする" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "断った理由",
    );
    expect(screen.getByText(other.email)).toBeTruthy();
  });

  it("操作が 403 なら（自分が管理者でなくなった）、前の一覧を残さない", async () => {
    stubApi([{ ...supplier, users: [me, other] }], () =>
      json({ detail: "x" }, 403),
    );
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<Users token="t" />);
    await screen.findByText(other.email);
    fireEvent.click(screen.getByRole("button", { name: "無効にする" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "この操作の権限がありません",
    );
    expect(screen.queryByText(other.email)).toBeNull();
  });

  it("401 なら、ログインし直しの処理を呼ぶ", async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    stubApi([{ ...supplier, users: [me, other] }], () =>
      json({ detail: "x" }, 401),
    );
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<Users token="t" />);
    await screen.findByText(other.email);
    fireEvent.click(screen.getByRole("button", { name: "無効にする" }));
    await waitFor(() => expect(handler).toHaveBeenCalledWith("t"));
  });
});

// docs/test-plans/SC3-92.md：ログインの止めを解く
describe("ログインの止め", () => {
  const locked: UserRow = { ...other, login_locked: true };
  const UNLOCK = "止めを解く";

  it("止まっている人にだけ「ログイン停止中」と「止めを解く」が出る", async () => {
    const free: UserRow = like(other, { id: 900, email: "free@example.com" });
    stubApi([{ ...supplier, users: [me, locked, free] }], () => json({}));
    render(<Users token="t" />);
    await screen.findByText(locked.email);
    const row = within(rowOf(locked.email));
    expect(row.getByText("ログイン停止中", { exact: false })).toBeTruthy();
    expect(row.getByRole("button", { name: UNLOCK })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: UNLOCK })).toHaveLength(1);
    expect(
      screen.getAllByText("ログイン停止中", { exact: false }),
    ).toHaveLength(1);
  });

  it("押すと、本文なしの DELETE を呼び、一覧を読み直し、解いたことを知らせる", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const calls = stubApi(
      [
        { ...supplier, users: [me, locked] },
        { ...supplier, users: [me, other] },
      ],
      () => json(other),
    );
    render(<Users token="t" />);
    fireEvent.click(await screen.findByRole("button", { name: UNLOCK }));
    expect((await screen.findByRole("status")).textContent).toBe(
      `${locked.email} のログインの止めを解きました`,
    );
    expect(writes(calls)).toEqual([
      {
        method: "DELETE",
        url: `/api/users/${locked.id}/login-lock`,
        body: undefined,
      },
    ]);
    expect(screen.queryByRole("button", { name: UNLOCK })).toBeNull();
    // 次の操作を始めたら、前の知らせは消す
    fireEvent.click(screen.getByRole("button", { name: "無効にする" }));
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  });

  it("確かめで断ると、呼ばない", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    const calls = stubApi([{ ...supplier, users: [me, locked] }], () =>
      json(other),
    );
    render(<Users token="t" />);
    fireEvent.click(await screen.findByRole("button", { name: UNLOCK }));
    expect(writes(calls)).toEqual([]);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("自分が止まっていれば、自分の止めも解ける", async () => {
    stubApi(
      [{ ...supplier, users: [{ ...me, login_locked: true }, other] }],
      () => json(me),
    );
    render(<Users token="t" />);
    await screen.findByText(me.email);
    expect(
      within(rowOf(me.email)).getByRole("button", { name: UNLOCK }),
    ).toBeTruthy();
  });

  it("ログインした人が変わったら、前の人の知らせは出さない", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    stubApi(
      [
        { ...supplier, users: [me, locked] },
        { ...supplier, users: [me, other] },
        sys,
      ],
      () => json(other),
    );
    const { rerender } = render(<Users token="t" />);
    fireEvent.click(await screen.findByRole("button", { name: UNLOCK }));
    await screen.findByRole("status");
    rerender(<Users token="t2" />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("断られたら理由を出し、「解きました」とは言わない", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    stubApi([{ ...supplier, users: [me, locked] }], () =>
      json({ detail: "断った理由" }, 409),
    );
    render(<Users token="t" />);
    fireEvent.click(await screen.findByRole("button", { name: UNLOCK }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "断った理由",
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("button", { name: UNLOCK })).toBeTruthy();
  });
});
