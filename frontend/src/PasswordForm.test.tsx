// PasswordForm.tsx のテスト：パスワードの変更と、入力を画面に残さないこと
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PasswordForm } from "./PasswordForm";

// docs/test-plans/SC3-16.md の画面 5

const stub = (status: number, body: unknown) => {
  const fetchMock = vi.fn<typeof fetch>(
    async () => new Response(JSON.stringify(body), { status }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

const LABELS = [
  "今のパスワード",
  "新しいパスワード",
  "新しいパスワード（確かめ）",
];
const input = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const fill = (...values: string[]) =>
  LABELS.forEach((label, i) =>
    fireEvent.change(input(label), { target: { value: values[i] } }),
  );
const press = () =>
  fireEvent.click(screen.getByRole("button", { name: "変更する" }));

afterEach(() => vi.unstubAllGlobals());

describe("パスワードの変更", () => {
  it("3つの欄は隠し、決まりの説明が出る", () => {
    stub(200, {});
    render(<PasswordForm token="t" />);
    expect(LABELS.map((l) => input(l).type)).toEqual([
      "password",
      "password",
      "password",
    ]);
    expect(LABELS.map((l) => input(l).autocomplete)).toEqual([
      "current-password",
      "new-password",
      "new-password",
    ]);
    expect(screen.getByText(/15文字以上/)).toBeTruthy();
  });

  it("送る本文は、今のものと新しいものだけ。終わったら知らせて、入力を消す", async () => {
    const fetchMock = stub(200, { changed: true });
    render(<PasswordForm token="t" />);
    fill("now", "brand new password", "brand new password");
    press();
    expect((await screen.findByRole("status")).textContent).toContain(
      "変更しました",
    );
    const [url, init] = fetchMock.mock.calls[0]!;
    expect([url, init?.method]).toEqual(["/api/me/password", "PUT"]);
    expect(JSON.parse(String(init?.body))).toEqual({
      current_password: "now",
      new_password: "brand new password",
    });
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer t");
    expect(LABELS.map((l) => input(l).value)).toEqual(["", "", ""]);
  });

  it("確かめと一致しなければ、呼ばない", () => {
    const fetchMock = stub(200, {});
    render(<PasswordForm token="t" />);
    fill("now", "brand new password", "brand new passwore");
    press();
    expect(screen.getByRole("alert").textContent).toContain("一致しません");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("断られたら理由が出て、入力を消す。前の知らせは残さない", async () => {
    stub(200, { changed: true });
    render(<PasswordForm token="t" />);
    fill("now", "brand new password", "brand new password");
    press();
    await screen.findByRole("status");
    stub(422, { detail: "今のパスワードが違います" });
    fill("bad", "brand new password", "brand new password");
    press();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "今のパスワードが違います",
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(LABELS.map((l) => input(l).value)).toEqual(["", "", ""]);
  });

  it("送っている間は、もう一度押せない", async () => {
    let done: (r: Response) => void = () => {};
    const fetchMock = vi.fn<typeof fetch>(
      () => new Promise<Response>((r) => (done = r)),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<PasswordForm token="t" />);
    fill("now", "brand new password", "brand new password");
    press();
    const button = screen.getByRole<HTMLButtonElement>("button", {
      name: "変更する",
    });
    expect(button.disabled).toBe(true);
    press();
    // ボタンを通らずに送っても、呼ばない
    fireEvent.submit(button.form!);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    done(new Response("{}", { status: 200 }));
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
  });
});
