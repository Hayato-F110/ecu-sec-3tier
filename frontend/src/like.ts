// テスト用：見本（fixtures/）の実際の応答に、テストで見る値だけを重ねる（SC3-30）

/** 実際の応答 real に over を重ねる。real にない欄を重ねようとしたら落とす
 *  （API が欄を消した・名前を変えたのに、手で書いた古い欄が残ってテストが通るのを防ぐ） */
export const like = <T extends object>(real: T, over: Partial<T>): T => {
  const unknown = Object.keys(over).filter((key) => !(key in real));
  if (unknown.length > 0)
    throw new Error(`API の実際の応答にない欄：${unknown.join("、")}`);
  return { ...real, ...over };
};

/** 決まった値の文字（状態など）を string に緩めた型。JSON の見本に当てて、欄の不足を型の検査で見つける */
export type Loose<T> = T extends string
  ? string
  : T extends (infer U)[]
    ? Loose<U>[]
    : T extends object
      ? { [K in keyof T]: Loose<T[K]> }
      : T;
