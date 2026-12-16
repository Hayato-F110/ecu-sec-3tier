// PreToolUse の Hook（Bash・PowerShell）：コードを変える PR を出す前に、Claude が自分で /code-review を呼んだかを確かめる。
// 決まり：CLAUDE.md「進め方」の「コードを変える PR は、出す前に Claude が自分で /code-review を呼ぶ」（2026-11-16）。
// gh pr create のとき、PR のブランチと origin/main の差分に CODE_DIRS（下）のファイルがあれば、
// 会話の記録（ファイル全体）で、その場所の最後のコミットのあとに、その場所で成功した code-review の呼び出しがあるかを見る。
// なければ止める（終了コード 2）。記録にその場所のコミットがなければ、その場所のレビューが 1 つあれば通す。
// 例外（2026-11-22 にオーナーが決めた。nori の NORI-83 の残り）：このブランチの最初のコミットよりあとに、その場所で
// レビューを1回以上していて、PR の説明（--body-file のファイル）に「直しの証拠の表」があれば通す。最後のレビューのあとの
// 直しは、回し直さずに表でオーナーが判断するため。
// 前の会話のレビュー（SC3-48。2026-11-30 にオーナーが承認）：同じフォルダの、ほかの会話の記録にあるレビューも数える。会話を
// またぐと記録の行の順では比べられないので、最後のコミットの時刻を git から読み、それより後のレビューがあれば通す。
// 同じ場所でもブランチが違うレビューは数えない。作業場所（.claude/worktrees/）は、記録のブランチ名が実際とずれるので場所だけで見る。
// PR の説明の1行目（SC3-93。2026-12-16 にオーナーが承認）：レビューの確かめの前に、説明の1行目に「Jira の課題：[SC3-数字]」が
// あるかを見て、なければ止める。コードを変えない PR も対象（jiraKeyDecision）。
// 差分が取れないとき（origin/main がないなど）は止めずに通し、通したことを Claude に知らせる（Hook の故障で PR を止めない）。
// 場所の比べ方（SC3-73。2026-12-04 にオーナーが承認）：レビューもコミットも「PR の場所と同じか、その下のフォルダ」を
// その場所のものとみなす（backend/ で呼んだレビュー・cd frontend && git commit も数える）。名前の先頭が同じ別の
// フォルダ（SC3-17 と SC3-17b）と、PR の場所の下の作業場所（.claude/worktrees/ の中）と tmp/ の中（確かめ用の
// 別のリポジトリを置く所）は数えない。PR の場所は git のいちばん上（rev-parse --show-toplevel）にそろえる。
// 限界（レビュー2回目。止める側に倒れる）：junction・subst などで開いて、git の場所と記録の場所の書き方が違うと、
// レビューを数えずに止める。tmp/ の中のただのフォルダで呼んだレビューも数えない（作業場所の中で呼び直す）。
// レビューの対象のブランチ（SC3-66・76。2026-12-06 にオーナーが承認）：/code-review の引数に対象のブランチ（X...feature/… など）が
// あれば、PR のブランチと同じときだけ数え、場所は元のリポジトリの中（作業場所も含む。tmp/ の中は外す）なら問わない（cd と
// 同じ返答で呼ぶと、記録の場所は移る前になる）。HEAD・コミットの番号・ファイルの住所は対象のブランチとみなさない。引数に
// なければ「その場所」で数え（上の 4〜5 行目）、そのあとに PR の場所で git switch・git checkout <ブランチ> をしていれば数えない。
// 切り替えは git switch・git checkout <ブランチ>・gh pr checkout を、コマンドの中の全部で見る。前の会話の引数なしの
// レビューも、どの記録でも PR の場所で最後に切り替えた時刻より前なら数えない（SC3-66 のレビュー2回目の1・3・4）。
// 残るリスク：引数なしで呼び、ほかの方法（人の操作・git reset --hard <ほかのブランチ> など）でブランチの中身を変えたときは
// 見分けられない。
// 止める側に倒れる限界（SC3-66 のレビュー1回目の4・5。直さない）：引数なしのレビューのあと、ほかのブランチへ移って戻った・
// git checkout . でファイルを戻したときも数えない（引数にブランチを付けて呼び直せば通る）。
// git checkout --detach <コミット>（古いコミットを取り出す）も切り替えに数える。12/8 の SC3-27 で、直しを戻すと落ちるかを
// 確かめるために取り出したあと、その前の ...HEAD のレビューを数えずに止めたのはこのため（SC3-81。テスト B21・B22）。
// nori-adventure（NORI-78）から引き継いだ。テストは tests/hooks/。
// レビューの時刻（SC3-90。2026-12-14 にオーナーが承認）：git のコミットの時刻とは、レビューの「結果」の時刻で
// 比べる。「呼び出し」の時刻は Claude が書いた時刻なので、コミットと同じ返答で続けて呼ぶと、実行の順と逆になる
// （12/13 の SC3-28 で、レビュー済みの PR を3回止めた）。ブランチの切り替えとは、どちらも呼び出しの時刻で比べる。
// 「結果」の時刻は Skill の道具が返った時刻。別の作業として動くレビュー（今の /code-review）では終わった時刻だが、
// その場で手順を読み込む形なら読み込んだ時刻になり、レビューの途中のコミットを見分けられない（レビュー1回目の指摘2）
// 記録の中の順（SC3-91。2026-12-16 にオーナーが承認）：同じ記録の中では、時刻でなく記録の順で比べる。レビューの呼び出しの
// あとに PR の場所でのコミットの呼び出しがあれば、そのレビューは最後のコミットを見ていない（前の会話の記録でも）。
// 同じ記録の切り替えとレビューも記録の順（同じ時刻でも、切り替え → レビューなら数える）。ほかの記録とは時刻で比べる。
// 裏で動く形・読み込む形のレビューのあとのコミットは止める（止めすぎ。呼び直すか、直しの証拠の表で通る）
// 見ないもの：指摘を仕分けて PR の説明に書いたか（人が見る）、merge・pull で足したコミット（レビュー済みのほかの PR）、
// 何回目のレビューのあとに表を書いたか（Hook には見分けられない。表は最後の回のあとだけ書く決まり。CLAUDE.md）、
// 表のコミットが最後のレビューのあとのコミットを全部覆っているか（オーナーが表を見て判断する）。

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const BLOCK = 2;
// このプロジェクトのコードの場所：画面（frontend/）・API（backend/）・インフラ（infra/）・テスト・道具・Hook・CI
const CODE_DIRS = ["frontend/", "backend/", "infra/", "tests/", "tools/", ".claude/hooks/", ".github/workflows/"];
// コマンドの位置（行の頭か ; & | ( のあと）。前に付けた環境の指定（GH_PROMPT_DISABLED=1 など）も許す
const AT_COMMAND = String.raw`(?:^|[;&|\n(]\s*)(?:[A-Za-z_]\w*=\S*\s+)*`;
const PATH_ARG = String.raw`("([^"]+)"|'([^']+)'|(\S+?))`;
// git と commit の間の指定（-C 場所、-c 設定、--no-pager など）
const GIT_OPTS = String.raw`((?:\s+(?:-C\s+(?:"[^"]+"|'[^']+'|\S+)|-c\s+\S+|--[\w-]+(?:=\S+)?))*)`;

export const isCodeFile = (file) => CODE_DIRS.some((d) => String(file).replace(/\\/g, "/").startsWith(d));

/** heredoc（<<'EOF' … EOF）と PowerShell のヒアストリング（@' … '@）の中身を取り除く（中の語をコマンドとみなさない） */
export const stripQuoted = (command) =>
  String(command ?? "")
    .replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2[ \t]*(?=\n|$)/g, "")
    .replace(/@(['"])\r?\n[\s\S]*?\r?\n\1@/g, "");

/**
 * 場所を「c:/a/b」の形にそろえる（小文字・/ 区切り）。Git Bash の「/c/a」も「c:/a」とみなす。
 * Node の path.resolve は OS で結果が変わる（CI は Linux）ので使わず、Windows の書き方として扱う
 */
const slash = (p) =>
  String(p ?? ".")
    .replace(/\\/g, "/")
    .replace(/^\/([a-zA-Z])(?=\/|$)/, "$1:");
const isAbs = (p) => /^[a-zA-Z]:(\/|$)/.test(p) || p.startsWith("/");
const resolveIn = (base, p) => {
  const s = slash(p);
  const full = isAbs(s) ? s : `${slash(base)}/${s}`;
  return path.posix.normalize(full).replace(/(.)\/$/, "$1");
};
const norm = (p) => resolveIn(".", p).toLowerCase();

/**
 * here（そろえた場所）が place と同じか、その下のフォルダか（SC3-73）。名前の先頭が同じ別のフォルダ
 * （SC3-17 と SC3-17b）は、区切りの / まで比べて外す。place の下でも、作業場所（.claude/worktrees/）の中は
 * 別の作業場所なので外す（リポジトリのいちばん上の PR に、作業場所のレビュー・コミットを数えない）
 */
const within = (here, place) => {
  if (typeof here !== "string") return false;
  if (here === place) return true;
  if (!here.startsWith(`${place}/`)) return false;
  // tmp/ の中も外す：確かめ用の別のリポジトリ・作業場所を置く所（レビュー1回目の指摘 2）
  const rest = `${here.slice(place.length)}/`;
  return !rest.includes("/.claude/worktrees/") && !rest.startsWith("/tmp/");
};
const unquote = (m) => m?.[2] ?? m?.[3] ?? m?.[4] ?? m?.[1] ?? null;

/** コマンドの先頭の cd X && ／ cd X; ／ Set-Location X; ／ Push-Location X; の場所（なければ null） */
const leadingDir = (command) => {
  const m = String(command ?? "").match(
    new RegExp(String.raw`^\s*(?:cd|Set-Location|Push-Location|sl|pushd)\s+${PATH_ARG}\s*(?:&&|;)`, "i"),
  );
  return m ? unquote(m) : null;
};

export const isPrCreate = (command) =>
  new RegExp(`${AT_COMMAND}gh\\s+pr\\s+create\\b`, "m").test(stripQuoted(command));

/** PR のブランチの場所（先頭の cd などか、入力の cwd）と、--head で指したブランチ */
export const prPlace = (command, cwd) => {
  const s = stripQuoted(command);
  const dir = leadingDir(s);
  const m = s.match(/(?:--head[=\s]+|\s-H\s+)("([^"]+)"|'([^']+)'|(\S+))/);
  // owner:branch の形は、: のあとをブランチとする
  const head = m ? unquote(m).replace(/^[^:]*:/, "") : null;
  return { dir: norm(resolveIn(cwd ?? ".", dir ?? ".")), head };
};

/** コマンドがコミットなら、その場所（git -C、先頭の cd など、入力の cwd の順）。コミットでなければ null */
export const commitPlace = (command, cwd) => {
  const s = stripQuoted(command);
  const m = s.match(new RegExp(String.raw`${AT_COMMAND}git${GIT_OPTS}\s+commit\b`, "m"));
  if (m === null) return null;
  const base = resolveIn(cwd ?? ".", leadingDir(s) ?? ".");
  const c = unquote(String(m[1] ?? "").match(new RegExp(String.raw`-C\s+${PATH_ARG}(?=\s|$)`)));
  return norm(c === null ? base : resolveIn(base, c));
};

/**
 * コマンドの中のブランチの切り替え（git switch・git checkout <ブランチ>・gh pr checkout）の場所の一覧。
 * ファイルを戻す checkout（-- のあるもの）は数えない。1つのコマンドの中を全部見る（SC3-66 のレビュー2回目の3・4）
 */
export const switchPlaces = (command, cwd) => {
  const s = stripQuoted(command);
  const base = resolveIn(cwd ?? ".", leadingDir(s) ?? ".");
  const places = [];
  const git = new RegExp(String.raw`${AT_COMMAND}git${GIT_OPTS}\s+(switch|checkout)\b([^\n;&|]*)`, "gm");
  for (const m of s.matchAll(git)) {
    if (m[2] === "checkout" && /(^|\s)--(\s|$)/.test(m[3])) continue;
    const c = unquote(String(m[1] ?? "").match(new RegExp(String.raw`-C\s+${PATH_ARG}(?=\s|$)`)));
    places.push(norm(c === null ? base : resolveIn(base, c)));
  }
  if (new RegExp(`${AT_COMMAND}gh\\s+pr\\s+checkout\\b`, "m").test(s)) places.push(norm(base));
  return places;
};

const isReview = (input) => {
  const name = String(input?.skill ?? "");
  return name === "code-review" || name.endsWith(":code-review");
};

// レビューの重さの指定（/code-review の最初の語）。対象のブランチではない
const LEVELS = /^(low|medium|high|xhigh|max|ultra)$/i;
// ブランチ名とみなす形：このプロジェクトのブランチ feature/SC3-xx-短い説明 だけ（CLAUDE.md「進め方」）。HEAD・コミットの
// 番号・ファイルの住所（docs/…・../backend/…）は対象にせず、場所で数える（SC3-66 のレビュー1回目の1・2）
const BRANCH_NAME = /^feature\/[A-Za-z0-9_-]+$/;

/** PR のブランチ（--head）の前置き（refs/heads/・origin/）を外してそろえる（レビュー1回目の6） */
export const branchName = (name) =>
  name === null || name === undefined ? null : String(name).replace(/^refs\/heads\//, "").replace(/^origin\//, "");

/**
 * /code-review の引数から、対象のブランチを読む（SC3-66・76）。「X...B」「X..B」の B か、feature/… の語。
 * 重さ・--comment などの指定・PR の番号は飛ばす。対象がブランチ名でなければ null（場所で数える）。
 * origin/feature/…（GitHub 側の写し。手元より古いことがある）は、手元のブランチのレビューとみなさない（レビュー2回目の2）
 */
export const reviewTarget = (args) => {
  for (const word of String(args ?? "").trim().split(/\s+/)) {
    if (word === "" || word.startsWith("-") || word.startsWith("#") || LEVELS.test(word)) continue;
    // 左側は点を含んでもよい（v0.1...feature/… 。レビュー2回目の7）
    const range = word.match(/^(.+?)\.\.\.?([^.].*)$/);
    const name = (range ? range[2] : word).replace(/^refs\/heads\//, "");
    if (BRANCH_NAME.test(name)) return name;
  }
  return null;
};

/**
 * here が元のリポジトリ（root。作業場所を含む）の中か。tmp/ の中（確かめ用の別のリポジトリを置く所）は外す。
 * root が分からなければ false（ブランチ名つきのレビューも、PR の場所の中だけで数える。レビュー1回目の3）
 */
const inRepo = (here, root) => {
  if (typeof here !== "string" || root === null) return false;
  if (here === root) return true;
  // 作業場所の中の tmp/ も外す（レビュー2回目の5）
  return here.startsWith(`${root}/`) && !`${here.slice(root.length)}/`.includes("/tmp/");
};

/**
 * 記録の中の順：何行目か × 1000 ＋ 行の中の何番目の呼び出しか。1つの行に「レビュー → コミット」が並んでも順を比べられる
 * （SC3-91 のレビュー1回目の指摘2）
 */
const pos = (i, j) => i * 1000 + j;
const contentOf = (entry) => (Array.isArray(entry?.message?.content) ? entry.message.content : []);

/** PR の場所でのブランチの切り替え（i は記録の中の順、t は時刻） */
const switchesAt = (entries, place, startCwd) => {
  const found = [];
  let here = startCwd;
  entries.forEach((entry, i) => {
    if (typeof entry?.cwd === "string") here = entry.cwd;
    contentOf(entry).forEach((c, j) => {
      if (c?.type !== "tool_use" || (c.name !== "Bash" && c.name !== "PowerShell")) return;
      if (switchPlaces(c.input?.command, here).some((p) => within(p, place))) found.push({ i: pos(i, j), t: Date.parse(entry?.timestamp ?? "") });
    });
  });
  return found;
};

/**
 * PR の場所でのコミットの呼び出しの、記録の中の順の一覧。skipFailed なら、結果がエラーの呼び出し（検査が落ちて && で
 * 止まった、Hook に止められた）は数えない。結果のない呼び出しは数える（した側に倒す。SC3-91 のレビュー2回目の指摘2）
 */
const commitsAt = (entries, place, startCwd, skipFailed = false) => {
  const failed = new Set();
  for (const e of entries) {
    for (const c of contentOf(e)) if (c?.type === "tool_result" && c.is_error === true) failed.add(c.tool_use_id);
  }
  const found = [];
  let here = startCwd;
  entries.forEach((entry, i) => {
    if (typeof entry?.cwd === "string") here = entry.cwd;
    contentOf(entry).forEach((c, j) => {
      if (c?.type !== "tool_use" || (c.name !== "Bash" && c.name !== "PowerShell")) return;
      if (skipFailed && failed.has(c.id)) return;
      if (within(commitPlace(c.input?.command, here), place)) found.push(pos(i, j));
    });
  });
  return found;
};

/**
 * 会話の行だけにする。記録には、同じ呼び出しを写した行（type が api-request-blob。時刻も場所もない）があり、数えると
 * レビューとコミットの順が入れ替わる（SC3-48 のレビュー2回目。実際の記録4つで確かめた）
 */
const talkOnly = (entries) => entries.filter((e) => e?.type === undefined || e.type === "assistant" || e.type === "user");

/**
 * 成功した code-review の呼び出しのうち、この PR のもの。i は記録の中の順、entry は記録の行、target は引数の対象のブランチ、
 * doneAt は結果が出た時刻（分からなければ NaN。どの時刻と比べても「あと」にならない）。
 * 対象のブランチがあれば、PR のブランチ（branch）と同じときだけ数え、場所は見ない（cd と同じ返答で呼ぶと、記録の場所は
 * 移る前になるため。SC3-76）。PR のブランチが分からなければ数えない。対象のブランチがなければ、場所で数え、そのあとに
 * PR の場所でブランチを切り替えていれば数えない（ほかのブランチのレビューで通さない。SC3-66）
 */
const reviewsAt = (entries, place, startCwd, branch = null, repoRoot = null) => {
  const results = new Map(); // tool_use の id → エラーだったかと、結果の時刻（記録のファイルごとに見る）
  for (const e of entries) {
    for (const c of Array.isArray(e?.message?.content) ? e.message.content : []) {
      if (c?.type === "tool_result") results.set(c.tool_use_id, { failed: c.is_error === true, at: e?.timestamp ?? "" });
    }
  }
  const found = [];
  // PR の場所での最後のブランチの切り替え
  const lastSwitch = Math.max(-1, ...switchesAt(entries, place, startCwd).map((s) => s.i));
  let here = startCwd;
  entries.forEach((entry, i) => {
    if (typeof entry?.cwd === "string") here = entry.cwd;
    contentOf(entry).forEach((c, j) => {
      if (c?.type !== "tool_use") return;
      if (c.name !== "Skill" || !isReview(c.input) || results.get(c.id)?.failed !== false) return;
      const target = reviewTarget(c.input?.args);
      const at = norm(here ?? ".");
      const named = branch !== null && target === branch && (inRepo(at, repoRoot) || within(at, place));
      if (target !== null ? named : within(at, place)) {
        found.push({ i: pos(i, j), entry, target, doneAt: Date.parse(results.get(c.id).at) });
      }
    });
  });
  return found.filter((r) => r.target !== null || r.i > lastSwitch);
};

/** 前の会話の記録のファイル：同じフォルダの、ブランチの始まりより後に変わった、今の会話でない jsonl */
export const pastTranscripts = (current, branchStart) => {
  const start = Date.parse(branchStart ?? "");
  if (Number.isNaN(start)) return [];
  const dir = path.dirname(current);
  try {
    return readdirSync(dir)
      .filter((n) => n.endsWith(".jsonl") && n !== path.basename(current))
      .map((n) => path.join(dir, n))
      .filter((p) => {
        const st = statSync(p);
        return st.isFile() && st.mtimeMs > start;
      });
  } catch {
    return [];
  }
};

/** 止めるか通すか。diffFiles が null なら差分が取れなかった（通して知らせる） */
export const reviewDecision = ({
  command,
  cwd,
  entries,
  diffFiles,
  prBody = "",
  branchStart = null,
  pastEntries = [], // 前の会話の記録（ファイルごとの行の一覧）
  branch = null, // PR のブランチ
  lastCommit: lastCommitAt = null, // そのブランチの最後のコミットの時刻（git から）
  placeDir = null, // PR のリポジトリ（作業場所）のいちばん上（git から）。分からなければシェルのフォルダ
  repoRoot = null, // 元のリポジトリのいちばん上（git の共通の場所から。作業場所でも元の場所を指す）
}) => {
  branch = branchName(branch);
  const root = repoRoot === null ? null : norm(repoRoot);
  if (!isPrCreate(command)) return { block: false, reason: "" };
  entries = talkOnly(entries);
  // 下のフォルダ（backend/ など）から PR を出しても、作業場所のいちばん上で比べる（レビュー1回目の指摘 1）
  const place = placeDir === null ? prPlace(command, cwd).dir : norm(placeDir);
  if (diffFiles === null) {
    return {
      block: false,
      reason:
        "review-before-pr：PR の差分が取れなかったので、/code-review を呼んだかを確かめずに通しました。" +
        "コードを変える PR なら、出す前に /code-review を呼んだか確かめてください（CLAUDE.md「進め方」）。",
    };
  }
  const code = diffFiles.filter(isCodeFile);
  if (code.length === 0) return { block: false, reason: "" };

  const lastCommit = Math.max(-1, ...commitsAt(entries, place, cwd));
  const reviews = reviewsAt(entries, place, cwd, branch, root);
  const ok = lastCommit >= 0 ? reviews.some((r) => r.i > lastCommit) : reviews.length > 0;
  if (ok) return { block: false, reason: "" };
  // 前の会話のレビュー（SC3-48）。ブランチが分からなければ数えない（安全な側）
  const inWorktree = place.includes("/.claude/worktrees/");
  const start = Date.parse(branchStart ?? "");
  // 時刻の使い分け（SC3-90）：git の時刻とは結果の時刻、記録の中の切り替えとは呼び出しの時刻で比べる
  // git の時刻は秒で切り捨てるので、結果が git の時刻の次の秒より前なら「あと」と数えない（レビュー1回目の指摘1。
  // 09:00:00.800 のコミットは git では 09:00:00 になり、09:00:00.300 の結果のほうがあとに見えるため）
  const afterGit = (r, gitTime) => r.doneAt >= gitTime + 1000;
  const callTime = (r) => Date.parse(r.entry?.timestamp ?? "");
  // 記録ごとの、PR の場所での切り替えの時刻（時刻のない行は比べられないので除く。除かないと NaN になり、絞り込みが効かない）
  const switchTimes = (list, startCwd) => switchesAt(list, place, startCwd).map((s) => s.t).filter(Number.isFinite);
  const pastLists = pastEntries.map(talkOnly);
  const switchTimesOf = [switchTimes(entries, cwd), ...pastLists.map((list) => switchTimes(list, null))];
  const pastReviews = pastLists
    .flatMap((list, k) => {
      // 同じ記録の中は、記録の順で比べる（SC3-91。2026-12-16 にオーナーが承認）。レビューの呼び出しより後に、PR の場所での
      // コミットの呼び出しがあれば、そのレビューは最後のコミットを見ていない（呼び出し < コミット < 結果 の順も含む）。
      // 同じ記録の切り替えは reviewsAt が記録の順で見ているので、下の時刻の比べには使わない
      // 数えるのは、レビューのあと、その場所で次に切り替えるまでのコミットだけ。切り替えたあとのコミットは別のブランチの
      // ものかもしれない（ブランチ名つきのレビューは切り替えても残る）。戻ってからのコミットは git の時刻で見る（レビュー1回目の指摘1）
      const commits = commitsAt(list, place, null, true);
      const switches = switchesAt(list, place, null).map((s) => s.i);
      const staleBy = (r) => commits.some((c) => c > r.i && !switches.some((s) => s > r.i && s < c));
      // ほかの記録の切り替えとは時刻で比べる。同じ時刻なら捨てる（止める側。レビュー2回目の1）
      const otherSwitchAt = Math.max(-Infinity, ...switchTimesOf.filter((_, j) => j !== k + 1).flat());
      // 「最後のコミットのあと」の判定だけに使う。表の例外の「このブランチでレビューした」には、あとにコミットがあっても数える
      return reviewsAt(list, place, null, branch, root)
        .filter((r) => r.target !== null || !(callTime(r) <= otherSwitchAt))
        .map((r) => ({ ...r, commitAfter: staleBy(r) }));
    })
    // 対象のブランチを指したレビューは、記録のブランチ名より引数を使う（SC3-66・76）
    .filter((r) => branch !== null && (r.target !== null || inWorktree || r.entry.gitBranch === branch) && afterGit(r, start));
  // このコマンドの中でコミットするなら、git から読んだ時刻はまだ古い
  const commitsNow = within(commitPlace(command, cwd), place);
  if (!commitsNow && pastReviews.some((r) => !r.commitAfter && afterGit(r, Date.parse(lastCommitAt ?? "")))) return { block: false, reason: "" };
  // 最後のレビューのあとに直した PR（2026-11-22 にオーナーが決めた。nori の NORI-83 の残り）：
  // このブランチの最初のコミット（branchStart）よりあとに、その場所でレビューを1回以上していて、PR の説明に
  // 「直しの証拠の表」があれば通す（オーナーが表で判断する）。前の PR のときのレビューは数えない（/code-review の指摘 1）。
  // branchStart が分からないときは、例外を使わない（安全な側）
  const reviewedOnBranch = pastReviews.length > 0 || reviews.some((r) => afterGit(r, start));
  if (reviewedOnBranch && hasFixEvidenceTable(prBody)) return { block: false, reason: "" };
  return {
    block: true,
    reason:
      "止めました：コードを変える PR です（例：" +
      code.slice(0, 3).join("、") +
      "）。この場所の最後のコミットのあとに /code-review を呼んでいません（CLAUDE.md「進め方」：" +
      "コードを変える PR は、出す前に Claude が自分で /code-review を呼ぶ）。\n" +
      "Skill の道具で code-review を、引数に PR のブランチ（例：origin/main...feature/SC3-xx-…）を付けて、このリポジトリの中で呼び" +
      "（引数のブランチが違うレビュー・tmp/ の中・ほかのリポジトリで呼んだレビューは数えません。引数にブランチがなければ、" +
      "PR の作業場所かその下のフォルダで呼んだものだけを数え、そのあとにブランチを切り替えていれば数えません）、指摘を「直す／直さない（理由）」に仕分けて PR の説明に書いてから、" +
      "もう一度 gh pr create を流してください。\n" +
      "最後のレビューのあと（回数の上限に達したあと）の直しなら、回し直さずに、PR の説明（--body-file）に「## 直しの証拠の表」" +
      "（列：コミット・どの指摘の直しか・一般的な言葉で何が変わるか・直しを戻すと落ちるテスト）を書けば通します。\n",
  };
};

/**
 * PR の説明の1行目に Jira の課題があるか（SC3-93。2026-12-16 にオーナーが承認）。gh pr create のすべてが対象で、
 * コードを変えない PR も止める。1行目は「Jira の課題：[SC3-数字]」。課題が2つ以上なら「・」「、」「,」で続けてよい。
 * コロンは全角・半角のどちらでもよく、先頭の BOM・行末の空白・CRLF は問わない。説明がない・読めないときも止める。
 * 角かっこ付きにするのは、GitHub for Jira のアプリが Jira の課題へのリンクにするため（SC3-56）
 */
export const jiraKeyDecision = ({ command, prBody, jiraKey }) => {
  // 引用（"…"・'…'）の中の gh pr create は見ない（git grep "x|gh pr create" などの読み取りを止めない。レビュー1回目の指摘1）。
  // レビューの確かめ（isPrCreate）は変えない（緩めない）。\" を逃がしとみなさない：PowerShell では \ で終わる場所
  // （"C:\repo\"）で引用が閉じるため。bash の "a\"b" は早く閉じたとみなし、止めすぎる側に倒れる（レビュー2回目の指摘1）
  const outside = stripQuoted(command).replace(/"[^"]*"|'[^']*'/g, '""');
  if (!isPrCreate(outside)) return { block: false, reason: "" };
  const first = String(prBody ?? "").replace(/^\uFEFF/, "").split(/\r?\n/)[0].trimEnd();
  const key = String.raw`\[${String(jiraKey).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-\d+\]`;
  if (new RegExp(String.raw`^Jira の課題[：:]\s*${key}(\s*[・、,]\s*${key})*$`).test(first)) return { block: false, reason: "" };
  return {
    block: true,
    reason:
      `止めました（SC3-93）：PR の説明の1行目に「Jira の課題：[${jiraKey}-数字]」がありません（CLAUDE.md「進め方」。` +
      "角かっこ付きで書くと、GitHub for Jira のアプリが Jira の課題へのリンクにします）。\n" +
      `説明をファイルに書き、1行目を「Jira の課題：[${jiraKey}-93]」の形にして、--body-file で渡してください。` +
      `課題が2つ以上なら「Jira の課題：[${jiraKey}-62]・[${jiraKey}-63]」。\n`,
  };
};

/**
 * PR の説明に「直しの証拠の表」があるか：見出し「直しの証拠の表」のあとに、「コミット」と「落ちるテスト」の列がある表があり、
 * 中身の行が1つ以上あること
 */
export const hasFixEvidenceTable = (body) => {
  // コードブロック（``` 〜 ```）の中の見本の表は数えない（/code-review の指摘 5）
  const text = String(body ?? "").replace(/^```[\s\S]*?^```/gm, "");
  const at = text.search(/^#+\s*.*直しの証拠の表/m);
  if (at < 0) return false;
  const lines = text.slice(at).split(/\r?\n/).slice(1);
  let header = false;
  for (const line of lines) {
    if (/^#+\s/.test(line)) break; // 次の見出しまで
    if (!line.trim().startsWith("|")) {
      if (header) break;
      continue;
    }
    if (!header) {
      header = line.includes("コミット") && line.includes("落ちるテスト");
      if (!header) return false;
      continue;
    }
    if (/^\|[\s:|-]+\|?\s*$/.test(line.trim())) continue; // 表の区切りの行
    return true;
  }
  return false;
};

/**
 * gh pr create の説明の本文：--body-file（-F）ならそのファイル、--body（-b）ならその文字列。なければ ""。
 * 見るのは gh pr create より後ろだけ（前の git commit -F を取り違えない。/code-review の指摘 3）。
 * dir は小文字にしていない場所を渡す（大文字と小文字を区別する OS でも読めるように。指摘 2）
 */
export const prBodyOf = (command, dir, read = (f) => readFileSync(f, "utf8")) => {
  const all = stripQuoted(command);
  const at = all.search(/gh\s+pr\s+create\b/);
  const s = at < 0 ? "" : all.slice(at);
  const file = s.match(/(?:--body-file|\s-F)[=\s]+("([^"]+)"|'([^']+)'|(\S+))/);
  if (file) {
    const p = file[2] ?? file[3] ?? file[4];
    try {
      return read(resolveIn(dir, p));
    } catch {
      return "";
    }
  }
  const body = s.match(/(?:--body|\s-b)[=\s]+("((?:[^"\\]|\\.)*)"|'([^']*)')/);
  return body ? (body[2] ?? body[3] ?? "") : "";
};

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};

/** 記録（jsonl）を読む。壊れた行は飛ばし、読めないファイルは空とする */
const readEntries = (file) => {
  try {
    return readFileSync(file, "utf8")
      .split("\n")
      .flatMap((l) => {
        try {
          return [JSON.parse(l)];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
};

const main = async () => {
  const input = JSON.parse((await readStdin()) || "{}");
  if (input.tool_name !== "Bash" && input.tool_name !== "PowerShell") return;
  const command = String(input.tool_input?.command ?? "");
  if (!isPrCreate(command)) return;
  const cwd = typeof input.cwd === "string" ? input.cwd : process.cwd();
  // 説明のファイルは、小文字にしていない場所から読む（prPlace の dir は比べるために小文字にしてある）
  const bodyDir = resolveIn(cwd, leadingDir(stripQuoted(command)) ?? ".");
  const prBody = prBodyOf(command, bodyDir);
  // 先に、説明の1行目の Jira の課題を見る（SC3-93）。課題キーの頭は project.json から読む
  const jiraKey = JSON.parse(readFileSync(new URL("./project.json", import.meta.url), "utf8")).jiraKey;
  const keyCheck = jiraKeyDecision({ command, prBody, jiraKey });
  if (keyCheck.block) {
    process.stderr.write(keyCheck.reason);
    process.exit(BLOCK);
  }
  const { dir, head } = prPlace(command, cwd);
  let diffFiles = null;
  try {
    diffFiles = execFileSync("git", ["-C", dir, "diff", "--name-only", `origin/main...${head ?? "HEAD"}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  } catch {
    diffFiles = null;
  }
  const transcript = typeof input.transcript_path === "string" ? input.transcript_path : null;
  const entries = transcript === null ? [] : readEntries(transcript);
  // このブランチの最初と最後のコミットの時刻。最初は、前の PR のときのレビューを数えないため。
  // マージは、git が自動で作る中身と違う（衝突を直したなど）ときだけ、最後のコミットに数える。確かめられないときは数える
  const git = (...args) => {
    try {
      return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      return null;
    }
  };
  const range = `origin/main..${head ?? "HEAD"}`;
  const branchStart = (git("log", "--reverse", "--format=%cI", range) ?? "").split("\n")[0] || null;
  const commits = (git("log", "--format=%H %cI %P", range) ?? "").split("\n").map((l) => l.split(" "));
  const isOwn = ([sha, , ...parents]) =>
    parents.length < 2 || git("show", "--remerge-diff", "--format=", "--name-only", sha) !== "";
  const lastCommit = commits.find((c) => c[0] !== "" && isOwn(c))?.[1] ?? null;
  const placeDir = git("rev-parse", "--show-toplevel") || null;
  // 元のリポジトリのいちばん上：git の共通の場所（作業場所でも元の .git を指す）の親（SC3-66 のレビュー1回目の3）
  const common = git("rev-parse", "--path-format=absolute", "--git-common-dir") || null;
  const repoRoot = common === null ? null : path.dirname(common);
  const branch = head ?? (git("branch", "--show-current") || null);
  const pastEntries = transcript === null ? [] : pastTranscripts(transcript, branchStart).map(readEntries);
  const d = reviewDecision({
    command,
    cwd,
    entries,
    diffFiles,
    prBody,
    branchStart,
    pastEntries,
    branch,
    lastCommit,
    placeDir,
    repoRoot,
  });
  if (d.block) {
    process.stderr.write(d.reason);
    process.exit(BLOCK);
  }
  if (d.reason) {
    process.stdout.write(
      JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: d.reason } }),
    );
  }
};

// テストから import したときは動かさない（ほかの Hook と同じ書き方）
if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("review-before-pr.mjs")) {
  main().catch((error) => {
    // 読めないときは通す（PR の作成を Hook の故障で止めない）
    console.error(`review-before-pr を実行できませんでした（通します）：${error.message}`);
  });
}
