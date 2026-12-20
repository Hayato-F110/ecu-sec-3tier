// テスト用：見本（fixtures/）の実際の応答に、テストで見る値だけを重ねる

type Version = { version: number; status: string };

/** 入力の画面の版が、承認済みの版の一覧と合うか。合わなければ理由を返す */
const assessmentProblem = (
  assessment: Version | null,
  approved: number[],
  list: string,
): string | null => {
  if (assessment === null)
    return approved.length > 0 ? `${list} があるのに、版がない` : null;
  const want = approved.length + (assessment.status === "approved" ? 0 : 1);
  return assessment.version === want
    ? null
    : `版 ${assessment.version}（${assessment.status}）が、${list} と合わない（${want} のはず）`;
};

/** 版の組み合わせが、実際の応答で起こるものか。起こらなければ理由を返す。
 *  - 承認済みの版は、1 からの連番（作業中の版は ECU に1つだけで、承認されてから次の版ができる）
 *  - コメント：見ている版（version）は、承認済みの版のどれか。承認済みの版がなければ null
 *  - 入力の画面：承認済みの版なら最新のもの、作業中の版ならその次の番号 */
export const versionProblem = (view: object): string | null => {
  const { approved_versions: approved, ...rest } = view as {
    approved_versions?: number[];
    version?: number | null;
    assessment?: Version | null;
  };
  if (approved === undefined) return null;
  const list = `承認済みの版 [${approved.join(", ")}]`;
  if (approved.some((v, i) => v !== i + 1))
    return `${list} が、1 からの連番ではない`;
  const { version, assessment } = rest;
  if (version === null && approved.length > 0)
    return `${list} があるのに、見ている版が null`;
  if (typeof version === "number" && !approved.includes(version))
    return `見ている版 ${version} が、${list} にない`;
  return assessment === undefined
    ? null
    : assessmentProblem(assessment, approved, list);
};

/** その版があるときの、承認済みの版の番号の一覧（1 からの連番） */
export const approvedOf = (
  assessment: { version: number; status: string } | null,
): number[] => {
  if (assessment === null) return [];
  const last = assessment.version - (assessment.status === "approved" ? 0 : 1);
  return Array.from({ length: last }, (_, i) => i + 1);
};

/** 実際の応答 real に over を重ねる。real にない欄を重ねようとしたら落とす
 *  （API が欄を消した・名前を変えたのに、手で書いた古い欄が残ってテストが通るのを防ぐ）。
 *  版の番号だけを変えて、起こらない組み合わせになったときも落とす */
export const like = <T extends object>(real: T, over: Partial<T>): T => {
  const unknown = Object.keys(over).filter((key) => !(key in real));
  if (unknown.length > 0)
    throw new Error(`API の実際の応答にない欄：${unknown.join("、")}`);
  const merged = { ...real, ...over };
  const problem = versionProblem(merged);
  if (problem !== null) throw new Error(`起こらない版の組み合わせ：${problem}`);
  return merged;
};

/** 版の中身（/versions/番号）を読む呼び出しには別に答え、ほかは inner に回す。
 *  承認済みの版が2つ以上ある見本では、画面が差分のために版の中身も読む。
 *  その呼び出しで、呼ばれた順に返す応答がずれないようにする */
export const withVersions =
  (inner: typeof fetch): typeof fetch =>
  async (input, init) => {
    const version = /\/versions\/(\d+)$/.exec(String(input))?.[1];
    if (version === undefined) return inner(input, init);
    return new Response(
      JSON.stringify({
        version: Number(version),
        approved_at: "2026-11-30T01:00:00Z",
        entries: [],
      }),
    );
  };

/** 決まった値の文字（状態など）を string に緩めた型。JSON の見本に当てて、欄の不足を型の検査で見つける */
export type Loose<T> = T extends string
  ? string
  : T extends (infer U)[]
    ? Loose<U>[]
    : T extends object
      ? { [K in keyof T]: Loose<T[K]> }
      : T;
