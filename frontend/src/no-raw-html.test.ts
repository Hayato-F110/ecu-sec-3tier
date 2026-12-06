// SC3-17 検査 C4：画面のコードで、文字を HTML・プログラムとして動かす書き方を使っていない。
// React は {値} を文字として出す（XSS＝他人の画面に悪い文字を入れる攻撃を防ぐ）。次の書き方は
// その守りを外すので、使ったら落とす。見つける関数そのものも、見本で落ちることを確かめる
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const RISKY = [
  /dangerouslySetInnerHTML/,
  /\.(inner|outer)HTML\s*\+?=/,
  /insertAdjacentHTML/,
  /\beval\s*\(/,
  // new あり・なしの両方（SC3-17 レビュー2回目の3）
  /\bFunction\s*\(/,
  /document\.write/,
  // iframe の中身を文字で渡す・javascript: の住所・文字を渡すタイマー（同じく2回目の3）
  /srcdoc/i,
  /javascript:/i,
  /\bset(Timeout|Interval)\s*\(\s*["'`]/,
];

export const findRisky = (text: string): string[] =>
  RISKY.filter((re) => re.test(text)).map((re) => re.source);

const SRC = join(__dirname);
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return sources(full);
    // テストのファイルは、攻撃の見本の文字を含むので対象外
    if (!/\.(ts|tsx)$/.test(e.name) || /\.test\.(ts|tsx)$/.test(e.name))
      return [];
    return [full];
  });

describe("検査 C4 画面のコードに、文字を HTML・プログラムとして動かす書き方がない", () => {
  it("frontend/src のどのファイルにもない", () => {
    const files = sources(SRC);
    expect(files.length).toBeGreaterThan(10); // 空の一覧で通らない
    const found = files.flatMap((f) =>
      findRisky(readFileSync(f, "utf8")).map((r) => `${f}: ${r}`),
    );
    expect(found).toEqual([]);
  });

  it.each([
    ["<div dangerouslySetInnerHTML={{ __html: x }} />"],
    ["el.innerHTML = x;"],
    ["el.outerHTML = x;"],
    ["el.insertAdjacentHTML('beforeend', x);"],
    ["eval(x);"],
    ["const f = new Function('return 1');"],
    ["document.write(x);"],
    // SC3-17 レビュー2回目の3：書き足し・new なしの Function・iframe の中身・javascript: の住所・文字のタイマー
    ["el.innerHTML += x;"],
    ["const f = Function('return 1');"],
    ["<iframe srcdoc={x} />"],
    ['<a href="javascript:alert(1)">x</a>'],
    ["setTimeout('alert(1)', 0);"],
    ['setInterval("alert(1)", 1000);'],
  ])("見本「%s」を見つける（1つずつ足すと落ちる）", (sample) => {
    expect(findRisky(sample)).not.toEqual([]);
  });

  it("ふつうの書き方は見つけない", () => {
    expect(
      findRisky(
        "<p>{value}</p>; el.textContent = x; evaluate(x); isFunction(x); setTimeout(() => x, 0);",
      ),
    ).toEqual([]);
  });
});
