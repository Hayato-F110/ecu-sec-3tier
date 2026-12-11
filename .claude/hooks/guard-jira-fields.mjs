// PreToolUse の Hook：Jira（このプロジェクトのキー。project.json）の課題を作るとき、ポイント・期限・開始日が入っていなければ、作る前に止める
// （スプリント2のふりかえりの改善③。2026-11-13 にオーナーが承認）。
// 理由：メモリー（jira-new-issue-fields）に書いても、11/13 に NORI-63・64 で開始日を入れ忘れた。文章の決まりでは止まらないので、仕組みで止める。
// あわせて、作るときにスプリントを指定したら止める（NORI-90。スプリント3のふりかえり I1。途中で見つけた課題はバックログへ）。
// 止めたら、標準エラーの文が Claude に渡る（終了コード 2）。

// このプロジェクトへの引き継ぎ：課題キーと欄の ID は .claude/hooks/project.json から読む（1 か所で変えられるように）。
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BLOCK = 2;

const here = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = JSON.parse(readFileSync(path.join(here, "project.json"), "utf8"));
export const JIRA_KEY = String(PROJECT.jiraKey).toUpperCase();
const F = PROJECT.jiraFields;

// 欄の ID は Jira のサイトの設定（project.json とメモリー jira-new-issue-fields と同じ）
const REQUIRED = [
  [F.storyPoints, `ポイント（${F.storyPoints}）`],
  ["duedate", "期限（duedate）"],
  [F.startDate, `開始日（${F.startDate}。予定の日）`],
];
// 取り違えやすい欄（チームの管理のボードでは使われない）
const WRONG = [[F.wrongStoryPoints, `${F.wrongStoryPoints} は使わない。ポイントは ${F.storyPoints}`]];
// ポイント・期限を付けない種類
const EXEMPT_TYPES = new Set(["epic", "エピック"]);

// 空白だけの文字列・空の配列・空のオブジェクトも空とみなす（SC3-80 レビュー1回目の指摘4）
const isEmpty = (value) =>
  value === undefined ||
  value === null ||
  (typeof value === "string" && value.trim() === "") ||
  (Array.isArray(value) && value.length === 0) ||
  (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0);

// 欄の表示の名前 → ID（fields の一覧は名前でも書けるため。小文字で比べる）。
// 名前は Jira の画面の表示（getJiraIssue の customFields の名前）と、英語の画面の名前。
// 「Story Points」は SC3 のポイントの欄（Story point estimate）と別の欄の名前なので、読み替えない（レビュー1回目の指摘1。止める側に倒す）
const NAMES = new Map([
  ["story point estimate", F.storyPoints],
  ["期限", "duedate"],
  ["due date", "duedate"],
  ["duedate", "duedate"],
  ["開始日", F.startDate],
  ["start date", F.startDate],
]);

/**
 * 一覧の1件が指す欄の ID（重なりなし）。id・key・name のすべてを見て、前後の空白を外し小文字にしてから名前を ID に読み替える
 * （空の id のあとの name や、空白・大文字で、スプリントの確かめをすり抜けないように。レビュー2回目の指摘2）
 */
const entryKeys = (entry) => {
  const selectors = [entry.id, entry.key, entry.name]
    .filter((s) => s !== undefined && s !== null)
    .map((s) => String(s).trim().toLowerCase())
    .filter((s) => s !== "");
  return [...new Set(selectors.map((s) => NAMES.get(s) ?? s))];
};

/** 作るときの欄を [欄の ID, 値] の組の一覧にする（additional_fields の分と、fields の一覧の分。同じ欄が2回あってもそのまま並べる） */
const createEntries = (toolInput) => {
  const entries = Object.entries(toolInput?.additional_fields ?? {});
  const list = Array.isArray(toolInput?.fields) ? toolInput.fields : [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    for (const key of entryKeys(entry)) entries.push([key, entry.value]);
  }
  return entries;
};

/**
 * 作るときの欄を「欄の ID → 値」の形にする（SC3-80）。createJiraIssue の今の書き方は fields の一覧
 * （{id か key か name, value}。2026-12-08 に確かめた）、前の書き方は additional_fields（名前か ID → 値）。両方を合わせる
 */
export const createFields = (toolInput) => Object.fromEntries(createEntries(toolInput));

/** 2回以上書いた欄の ID（後の値だけで判断すると、前の値を見落とすため。レビュー1回目の指摘2） */
const duplicateKeys = (entries) => {
  const seen = new Set();
  const twice = new Set();
  for (const [key] of entries) (seen.has(key) ? twice : seen).add(key);
  return [...twice];
};

/** 止める理由（文字列の配列。空なら通す） */
export const findMissingJiraFields = (toolInput) => {
  if (!toolInput || String(toolInput.projectKey ?? "").toUpperCase() !== JIRA_KEY) return [];
  if (EXEMPT_TYPES.has(String(toolInput.issueType ?? "").toLowerCase())) return [];
  const fields = createFields(toolInput);
  const reasons = duplicateKeys(createEntries(toolInput)).map((key) => `同じ欄（${key}）が2回ある`);
  reasons.push(...REQUIRED.filter(([key]) => isEmpty(fields[key])).map(([, label]) => `${label} がない`));
  for (const [key, label] of WRONG) {
    if (key in fields) reasons.push(label);
  }
  return reasons;
};

// スプリントの欄（NORI-90）。欄は名前でも ID でも書ける（今の createJiraIssue の fields の一覧、編集の fields・前の additional_fields）ので、両方を見る
const SPRINT_KEYS = new Set([F.sprint, "sprint", "スプリント"]);

/** スプリントを指定していれば、止める理由を返す（NORI-90。途中で見つけた課題はバックログへ） */
export const findSprintAssignment = (toolInput) => {
  if (!toolInput || String(toolInput.projectKey ?? "").toUpperCase() !== JIRA_KEY) return [];
  // 欄の組を1つずつ見る（同じ欄を2回書いて、スプリントの値を後の空の値で隠せないように。レビュー1回目の指摘2）
  const sprintInEntries = createEntries(toolInput).some(([key, value]) => hasSprintField({ [key]: value }));
  return noSprint(toolInput.assignToSprint) && !sprintInEntries ? [] : ["スプリントの指定がある"];
};

/** 欄が足りないときの文（SC3-80：今の書き方 fields の一覧を案内する） */
export const missingFieldsMessage = (reasons) =>
  `Jira の課題に ${reasons.join("・")}。fields の一覧（例：{"id":"${F.storyPoints}","value":2}・` +
  `{"key":"duedate","value":"YYYY-MM-DD"}・{"id":"${F.startDate}","value":"YYYY-MM-DD"}）に入れて作り直してください。` +
  "作ったあとは getJiraIssue で読み直して確かめます（スプリントはオーナーが入れる）。";

// 空（isEmpty：空の配列・空白だけの文字列を含む）と false は「指定しない」として扱う（スプリントを外すときの書き方のため）
const noSprint = (value) => isEmpty(value) || value === false;
const hasSprintField = (fields) =>
  Object.keys(fields ?? {}).some((key) => SPRINT_KEYS.has(key.toLowerCase()) && !noSprint(fields[key]));
/** 入れ子の中も含めて、スプリントの欄か sprintId に値があるか（executeWrite の inputs の形は操作ごとに違うため） */
const hasSprintDeep = (value) => {
  if (!value || typeof value !== "object") return false;
  // fields の一覧の1件（{id か key か name, value}）は、欄の名前が値の側にある（レビュー2回目の指摘1）
  if (
    !Array.isArray(value) &&
    "value" in value &&
    entryKeys(value).some((key) => SPRINT_KEYS.has(key) || key === "sprintid") &&
    !noSprint(value.value)
  )
    return true;
  return Object.entries(value).some(
    ([key, v]) =>
      ((SPRINT_KEYS.has(key.toLowerCase()) || key.toLowerCase() === "sprintid") && !noSprint(v)) ||
      hasSprintDeep(v),
  );
};
// 調べないのは、よそのプロジェクトのキーとはっきり分かるものだけ（番号の ID は NORI の課題かもしれないので調べる）
const isOtherProjectKey = (key) => {
  const k = String(key ?? "");
  return /^[A-Z][A-Z0-9_]*-\d+$/i.test(k) && !k.toUpperCase().startsWith(`${JIRA_KEY}-`);
};

/**
 * 作ったあとにスプリントへ入れる操作なら、止める理由を返す（NORI-90。2026-11-19 にオーナーが範囲を広げた）
 * editJiraIssue のスプリントの欄、transitionJiraIssue の sprintId、executeWrite のスプリントの操作・指定。
 * スプリントから外す（null・バックログへ）操作は通す
 */
export const findSprintMove = (toolName, toolInput) => {
  const name = String(toolName ?? "");
  const input = toolInput ?? {};
  if (name.endsWith("__editJiraIssue")) {
    if (isOtherProjectKey(input.issueIdOrKey)) return [];
    return hasSprintField(input.fields) || hasSprintField(input.additional_fields)
      ? ["編集でスプリントの欄を入れている"]
      : [];
  }
  if (name.endsWith("__transitionJiraIssue")) {
    if (isOtherProjectKey(input.issueIdOrKey)) return [];
    // sprintId のほか、遷移と一緒に送る fields・update のスプリントの欄も見る
    return noSprint(input.sprintId) && !hasSprintField(input.fields) && !hasSprintField(input.update)
      ? []
      : ["遷移でスプリントを指定している"];
  }
  if (name.endsWith("__executeWrite")) {
    const op = String(input.name ?? "");
    // スプリントから外す操作（remove…・…FromSprint）は通す
    const intoSprint = /sprint/i.test(op) && !/(remove|from)/i.test(op);
    return intoSprint || hasSprintDeep(input.inputs) ? ["汎用の書き込みでスプリントに入れている"] : [];
  }
  return [];
};

/**
 * 課題を作る操作なら、その入力を返す（SC3-82）。createJiraIssue はそのまま、汎用の書き込み（executeWrite）で
 * name が createJiraIssue のものは inputs（2026-12-10 に discover で確かめた。課題を作る操作は createJiraIssue だけで、
 * createJiraIssueLink・createJiraIssueRemoteIssueLink は課題を作らない）。それ以外は null
 */
export const createInputOf = (toolName, toolInput) => {
  const name = String(toolName ?? "");
  if (name.endsWith("__createJiraIssue")) return toolInput ?? {};
  if (name.endsWith("__executeWrite") && String(toolInput?.name ?? "").trim().toLowerCase() === "createjiraissue")
    return toolInput.inputs;
  return null;
};

// 課題を作らないと discover で確かめた操作（名前に create と issue を含むが、課題は作らない）
const NOT_CREATING = new Set(["createjiraissuelink", "createjiraissueremoteissuelink"]);
/**
 * 汎用の書き込みで、課題を作るらしいが、確かめ方を知らない操作か（createJiraIssues など。読めないとして止める。
 * SC3-82 レビュー1回目の指摘6）
 */
const unknownCreate = (toolName, toolInput) => {
  if (!String(toolName ?? "").endsWith("__executeWrite")) return false;
  const op = String(toolInput?.name ?? "").trim().toLowerCase();
  return /create.*issue/.test(op) && op !== "createjiraissue" && !NOT_CREATING.has(op);
};

/**
 * 汎用の書き込みで作るときに、プロジェクトのキーが読めるか（読めなければ止める側に倒す。SC3-82）。
 * 数字だけ（プロジェクトの ID）は、このプロジェクトかを見分けられないので読めないとする（レビュー1回目の指摘5）
 */
const readable = (input) =>
  !!input && typeof input === "object" && typeof input.projectKey === "string" && /^[A-Z][A-Z0-9_]*$/i.test(input.projectKey.trim());

/** プロジェクトのキーの前後の空白を外す（空白でこのプロジェクトの確かめをすり抜けないように。レビュー1回目の指摘5） */
const trimmedKey = (input) =>
  input && typeof input === "object" && typeof input.projectKey === "string" ? { ...input, projectKey: input.projectKey.trim() } : input;

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};

const main = async () => {
  const input = JSON.parse((await readStdin()) || "{}");
  const raw = createInputOf(input.tool_name, input.tool_input);
  // 課題を作る操作は、スプリントの指定も下の作成の確かめで欄の抜けと一緒に伝える（レビュー1回目の指摘4）
  const moves = raw === null ? findSprintMove(input.tool_name, input.tool_input) : [];
  if (moves.length > 0) {
    process.stderr.write(
      `止めました：${moves.join("・")}。スプリントに入れるのはオーナーです（スプリント3のふりかえり I1・NORI-90）。` +
        "スプリントの指定を外して操作し直してください。入れたいときはオーナーに聞き、オーナーが Jira の画面で入れます。\n",
    );
    process.exit(BLOCK);
  }
  if ((raw === null && unknownCreate(input.tool_name, input.tool_input)) ||
      (raw !== null && String(input.tool_name ?? "").endsWith("__executeWrite") && !readable(raw))) {
    process.stderr.write(
      "止めました（SC3-82）：汎用の書き込み（executeWrite）で課題を作る入力の形が読めないため、ポイント・期限・開始日を確かめられません。" +
        "inputs に projectKey（文字列）と fields の一覧を入れるか、createJiraIssue で作ってください。\n",
    );
    process.exit(BLOCK);
  }
  if (raw === null) return;
  const create = trimmedKey(raw);
  // 両方の理由を 1 つの文にまとめる（片方を直して、もう片方でまた止まらないように）
  const messages = [];
  // 汎用の書き込みの入れ子のスプリントの指定（sprintId など）も、ここで一緒に見る（上で findSprintMove を飛ばしたため）
  const sprintDeep = findSprintMove(input.tool_name, input.tool_input).length > 0;
  if (findSprintAssignment(create).length > 0 || sprintDeep) {
    messages.push(
      "Jira の課題を作るときに、スプリントを指定しています（assignToSprint かスプリントの欄）。" +
        "途中で見つけた課題は、今のスプリントに入れずバックログへ置きます（スプリント3のふりかえり I1・NORI-90）。" +
        "スプリントの指定を外して作り直してください。スプリントに入れたいときは、作ったあとでオーナーに聞き、オーナーが入れます。",
    );
  }
  const reasons = findMissingJiraFields(create);
  if (reasons.length > 0) {
    messages.push(missingFieldsMessage(reasons));
  }
  if (messages.length === 0) return;
  process.stderr.write(`止めました：${messages.join("\nあわせて：")}\n`);
  process.exit(BLOCK);
};

// テストから import したときは動かさない（guard-inline-backslash.mjs と同じ書き方）
if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("guard-jira-fields.mjs")) {
  main().catch((error) => {
    // 入力を読めないときは通す（この Hook は進め方の決まりで、秘密を守るものではないため）
    console.error(`guard-jira-fields を実行できませんでした（通します）：${error.message}`);
  });
}
