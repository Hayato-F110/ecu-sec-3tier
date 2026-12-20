// 自分のパスワードを変える画面（/password。ログインした人の全員）。App.tsx から呼ばれる
import { type FormEvent, useState } from "react";

import { changePassword } from "./api";
import { ErrorMessage } from "./ErrorMessage";

/** 自分のパスワードの変更。決まり（長さ・よく使われる値）を確かめるのは API。
 *  画面が確かめるのは、打ち間違い（2回の入力の違い）だけ */
export const PasswordForm = ({ token }: { token: string }) => {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [mismatch, setMismatch] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setDone(false);
    setError(null);
    setMismatch(next !== again);
    if (next !== again) return;
    setBusy(true);
    try {
      await changePassword(token, current, next);
      setDone(true);
    } catch (err) {
      setError(err);
    } finally {
      // 成功でも失敗でも、パスワードを画面に残さない
      setCurrent("");
      setNext("");
      setAgain("");
      setBusy(false);
    }
  };

  const field = (
    label: string,
    value: string,
    set: (v: string) => void,
    autoComplete: string,
  ) => (
    <p>
      <label>
        {label}
        <input
          type="password"
          autoComplete={autoComplete}
          required
          value={value}
          onChange={(e) => set(e.target.value)}
        />
      </label>
    </p>
  );

  // 決まりは、送る前に読めるように欄の上に出す
  return (
    <form onSubmit={submit}>
      {mismatch && (
        <p role="alert" className="error">
          新しいパスワードが一致しません
        </p>
      )}
      {error !== null && <ErrorMessage error={error} />}
      {done && <p role="status">パスワードを変更しました</p>}
      <p>
        15文字以上（72バイトまで。日本語は1文字3バイト）。よく使われる値や、サービス・会社の名前、メールアドレスと同じものは使えません
      </p>
      {field("今のパスワード", current, setCurrent, "current-password")}
      {field("新しいパスワード", next, setNext, "new-password")}
      {field("新しいパスワード（確かめ）", again, setAgain, "new-password")}
      <button type="submit" disabled={busy}>
        変更する
      </button>
    </form>
  );
};
