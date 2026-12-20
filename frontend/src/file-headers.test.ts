// 検査：frontend/src のプログラム（テストも）は、先頭に「何をするファイルか」の説明を持つ。
// 初めて読む人が、1つずつ中身を追わなくても役割が分かるようにするため。説明の中身の良し悪しは見分けられない
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/** 先頭がコメントで、記号を除いて10文字以上あるか */
export const hasHeader = (text: string): boolean => {
  const first = /^(?:\/\/(.*)|\/\*([\s\S]*?)\*\/)/.exec(text);
  if (first === null) return false;
  const words = (first[1] ?? first[2] ?? "").replace(/[\s*/]/g, "");
  return words.length >= 10 && !words.startsWith("eslint-");
};

const programs = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return programs(full);
    return /\.tsx?$/.test(e.name) ? [full] : [];
  });

describe("プログラムの先頭に説明がある", () => {
  it("frontend/src のどのファイルにもある", () => {
    const files = programs(__dirname);
    expect(files.length).toBeGreaterThan(30); // 空の一覧で通らない
    const missing = files
      .filter((f) => !hasHeader(readFileSync(f, "utf8")))
      .map((f) => relative(__dirname, f));
    expect(missing).toEqual([]);
  });

  it.each([
    [
      'import { useState } from "react";\n// あとから書いた説明はここに入っている',
    ],
    ["//\nconst a = 1;"],
    ["/* eslint-disable no-console */\nconst a = 1;"],
    [""],
  ])("説明とみなさない：%j", (sample) => {
    expect(hasHeader(sample)).toBe(false);
  });

  it("説明とみなす書き方", () => {
    expect(hasHeader("// 自社 ECU の一覧の画面\nconst a = 1;")).toBe(true);
    expect(hasHeader("/** 自社 ECU の一覧の画面 */\nconst a = 1;")).toBe(true);
  });
});
