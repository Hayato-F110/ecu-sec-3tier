// PreToolUse の Hook：長い処理（E2E・npm run check・CI の見張り）を、裏で動かす指定（run_in_background）なしに
// 呼ぼうとしたら、実行の前に止める（スプリント2のふりかえりの改善②。2026-11-13 にオーナーが承認）。
// 理由：表で流すと、終わるまで（数分〜20 分）オーナーのメッセージに答えられない。
//       「まだ?」「今は何の作業中?」と聞かれた（スプリント2で 12 / 19 件の指摘が、状況が見えない・待っていた）。
//       CLAUDE.md の「応答を遅くしない」に書くだけでは止まらなかったので、仕組みで止める。
// 止めたら、標準エラーの文が Claude に渡る（終了コード 2）。

const BLOCK = 2;

// コマンドの先頭（行頭・; && || | ( { のあと）にある呼び出しだけを見る。コミットの文などの説明の中の言葉では止めない
const AT_COMMAND = String.raw`(?:^|[;&|({]\s*|\n\s*)`;
// 前に付く環境変数（CI=1 など）と、命令を包むだけの time・env・command は飛ばす（NORI-92 の /code-review の指摘 2）
const PREFIX = String.raw`(?:(?:[A-Za-z_][A-Za-z0-9_]*=\S*|time|env|command)\s+)*`;

// このプロジェクトの長い処理：全体の検査（tools/check）、pytest、画面の E2E、docker compose のビルド・前面での起動、
// terraform の plan・apply・destroy（RDS は作る・消すのに数分かかる）
const LONG_COMMANDS = [
  [new RegExp(AT_COMMAND + PREFIX + String.raw`npm\s+run\s+(?:check|e2e)\b`), "npm run check / e2e"],
  [new RegExp(AT_COMMAND + PREFIX + String.raw`npx\s+playwright\s+test\b`), "playwright test"],
  [new RegExp(AT_COMMAND + PREFIX + String.raw`(?:bash\s+)?(?:\./)?tools/check(?:\.sh|\.ps1)?\b`), "tools/check"],
  [new RegExp(AT_COMMAND + PREFIX + String.raw`(?:uv\s+run\s+(?:--\S+\s+)*)?(?:python\s+-m\s+)?pytest\b`), "pytest"],
  [new RegExp(AT_COMMAND + PREFIX + String.raw`docker\s+compose\b[^\n;&|]*\s(?:build|pull)\b`), "docker compose build"],
  // up は -d（裏で起動）がなければ、止めるまで終わらない
  [
    new RegExp(AT_COMMAND + PREFIX + String.raw`docker\s+compose\b(?![^\n;&|]*\s(?:-d|--detach)\b)[^\n;&|]*\sup\b`),
    "docker compose up（-d なし）",
  ],
  [new RegExp(AT_COMMAND + PREFIX + String.raw`terraform\b[^\n;&|]*\s(?:plan|apply|destroy)\b`), "terraform plan / apply / destroy"],
  [
    new RegExp(AT_COMMAND + PREFIX + String.raw`gh\s+(?:pr\s+checks\b[^\n;&|]*--watch|run\s+watch)\b`),
    "CI の見張り",
  ],
];

// 見る前に整える：
// - heredoc（<<'EOF' 〜 EOF）の中身はコミットの文などの文章なので取り除く。ただし bash・sh・pwsh などのシェルに渡す
//   heredoc は中身が命令なので残す（NORI-92 の /code-review の指摘 3）
// - 行の終わりの \ による行の続きは 1 行につなぐ（指摘 2）
const SHELL_BEFORE_HEREDOC = /\b(?:ba|z)?sh(?:\.exe)?\b[^\n]*$|\b(?:pwsh|powershell)(?:\.exe)?\b[^\n]*$/i;
const normalize = (command) =>
  command
    .replace(/<<-?\s*['"]?(\w+)['"]?[^\n]*\n[\s\S]*?\n\s*\1(?=\n|$)/g, (match, _tag, offset) => {
      const before = command.slice(command.lastIndexOf("\n", offset - 1) + 1, offset);
      return SHELL_BEFORE_HEREDOC.test(before) ? match : "<<heredoc";
    })
    .replace(/\\\r?\n\s*/g, " ");

// NORI-92：npm run check の出力をパイプ（| 。|| は除く）で別の命令につなぐもの。同じ命令の中（; && || 改行の前）だけを見る。
// 2>&1・&> の & は区切りではないので、命令の続きとして読む
const REDIRECT_OR_ARG = String.raw`(?:[^\n;&|]|[0-9]?>&[0-9]?|&>)*`;
// 検査の命令（このプロジェクトでは tools/check・pytest・npm run check）
const CHECK = String.raw`(?:npm\s+run\s+check|(?:bash\s+)?(?:\./)?tools/check(?:\.sh|\.ps1)?|(?:uv\s+run\s+(?:--\S+\s+)*)?(?:python\s+-m\s+)?pytest)\b`;
const CHECK_PIPES = [
  new RegExp(AT_COMMAND + PREFIX + CHECK + REDIRECT_OR_ARG + String.raw`\|(?!\|)`),
  // { npm run check; } 2>&1 | tail ・ ( npm run check ) | tail のように、まとめた命令の出力をつなぐもの（指摘 2）
  new RegExp(
    String.raw`[({](?:[^(){}]*[;&\n])?\s*` +
      PREFIX +
      CHECK +
      String.raw`[^(){}]*[)}]` +
      REDIRECT_OR_ARG +
      String.raw`\|(?!\|)`,
  ),
];
// 命令としての set で pipefail を入れたもの（set -o pipefail・set -euo pipefail・set -o errexit -o pipefail。
// set +o pipefail は外すので数えない）。パイプより前にあるときだけ通す（指摘 1・4）
const PIPEFAIL = new RegExp(AT_COMMAND + String.raw`set\s+((?:[^\n;&|])*?)\bpipefail\b`, "g");
// 限界：bash -c "npm run check | tail" のように引用の中で別のシェルに渡すものは見ない（引用の中は文章と区別できないため）

/** npm run check をパイプにつないでいれば止める理由（文字列）、なければ null。裏で動かすかどうかによらない */
export const findCheckPipe = (command) => {
  if (typeof command !== "string") return null;
  const code = normalize(command);
  const at = Math.min(...CHECK_PIPES.map((p) => code.search(p)).filter((i) => i >= 0));
  if (!Number.isFinite(at)) return null;
  for (const m of code.matchAll(PIPEFAIL)) {
    if (m.index < at && !/\+o\s*$/.test(m[1])) return null;
  }
  return "検査（tools/check・pytest・npm run check）をパイプ（|）につないでいる";
};

// SC3-67：sleep をくり返す待ち（Bash の for・while・until 〜 done、PowerShell の for・foreach・while・do・ForEach-Object の { }）。
// 2026-12-01 と 12-12 に、短い sleep のくり返しで前で待ち、オーナーのメッセージに答えるのが遅れた。
// 文字列の中は文章と区別できないので見ない。限界：bash -c "…" の中・スクリプトのファイルの中のくり返し、
// sleep を使わずに同じ確かめを何度も呼ぶことは見つけられない
// 文字列とコメントを取り除く形。引用符の書き方が、Bash（\"・引用の外の \'）と PowerShell（`"・""・''・@' 〜 '@）で違う
// （レビュー1回目の3、2回目の2・4）
const STRINGS = {
  Bash: /\\[\s\S]|"(?:\\[\s\S]|[^"\\])*"|'[^']*'|(?<![^\s;])#[^\n]*/g,
  PowerShell: /@'[\s\S]*?\n'@|@"[\s\S]*?\n"@|<#[\s\S]*?#>|"(?:`[\s\S]|""|[^"`])*"|'(?:''|[^'])*'|(?<![^\s;])#[^\n]*/g,
};
// 命令の前に付く time・env・command・環境変数（PREFIX）は飛ばす（レビュー2回目の6）
const BASH_TOKENS = new RegExp(
  String.raw`(?<=^|[;&|(){\n]|\b(?:do|then|else|if|while|until)\s)\s*` +
    PREFIX +
    String.raw`(?:(for|while|until)\b|(done)\b|(?:\S*\/)?(sleep)\s|(case|esac)\b)`,
  "g",
);
const PS_TOKENS = /(?<=^|[;&|(){\n])\s*(sleep|start-sleep)\s|([{}])/gi;
// 前に代入（$r =）・札（:wait）があるものと、ForEach-Object の値つきの指定（-ThrottleLimit 1）も見る（レビュー1回目の4）
const PS_LOOP =
  /(?:^|[;{}|\n(=]|:\w+\s)\s*(?:(?:for|foreach|while|do)|(?:foreach-object|%)(?:\s+-\w+(?:\s+[^\s;|{}-][^\s;|{}]*)?)*)\s*$/i;

/** { の前が PowerShell のくり返しか。（…）の条件は、かっこの対応を数えて飛ばす */
const opensLoop = (before) => {
  let end = before.trimEnd().length;
  if (before[end - 1] === ")") {
    let depth = 0;
    do {
      end -= 1;
      if (before[end] === ")") depth += 1;
      else if (before[end] === "(") depth -= 1;
    } while (depth > 0 && end > 0);
  }
  return PS_LOOP.test(before.slice(0, end));
};

const blankStrings = (code, tool) => code.replace(STRINGS[tool], (m) => (/^["'@\\]/.test(m) ? "''" : ""));

const hasBashSleepLoop = (command) => {
  const code = blankStrings(normalize(command), "Bash");
  let loops = 0; // for・while・until の深さ（done で戻る）
  let cases = 0; // case 〜 esac の深さ
  for (const m of code.matchAll(BASH_TOKENS)) {
    const rest = code.slice(m.index + m[0].length);
    if (m[1]) loops += 1;
    else if (m[4]) cases = Math.max(0, cases + (m[4] === "case" ? 1 : -1));
    else if (m[2]) {
      // case の中の「done)」「done|」は選び分けの言葉で、くり返しの終わりではない（レビュー2回目の1）
      if (cases === 0 || !/^\s*(?:\)|\|(?!\|))/.test(rest)) loops = Math.max(0, loops - 1);
    } else if (loops > 0 && /\bdone\b/.test(rest)) return true;
  }
  return false;
};

const hasPowerShellSleepLoop = (command) => {
  // 行の続きは逆引用符。行の終わりの \ は場所の一部なので、つながない（レビュー2回目の5）
  const code = blankStrings(command, "PowerShell").replace(/`\r?\n\s*/g, " ");
  const braces = []; // { } ごとに、くり返しの中か
  for (const m of code.matchAll(PS_TOKENS)) {
    if (m[2] === "{") braces.push(opensLoop(code.slice(0, m.index)));
    else if (m[2] === "}") braces.pop();
    else if (braces.includes(true)) return true;
  }
  return false;
};

const hasSleepLoop = (command, tool) =>
  tool === "PowerShell" ? hasPowerShellSleepLoop(command) : hasBashSleepLoop(command);

/** 止める理由（文字列）か、止めないなら null */
export const findLongForeground = (command, background, tool = "Bash") => {
  if (background === true || typeof command !== "string") return null;
  const code = normalize(command);
  for (const [pattern, label] of LONG_COMMANDS) {
    if (pattern.test(code)) return label;
  }
  if (hasSleepLoop(command, tool)) return "sleep をくり返す待ち";
  return null;
};

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};

const main = async () => {
  const input = JSON.parse((await readStdin()) || "{}");
  if (!["Bash", "PowerShell"].includes(input.tool_name)) return;
  const pipe = findCheckPipe(input.tool_input?.command);
  if (pipe !== null) {
    process.stderr.write(
      `止めました：${pipe}。終了コードがパイプの最後の命令（tail など）のものになり、検査が落ちても 0（緑）に見えます（NORI-92）。` +
        '出力はファイル（tmp/ の下）に書き、終了コードを見てから、ファイルを読んでください。Bash：uv run pytest > tmp/check.txt 2>&1; echo "exit=$?"。' +
        'PowerShell：uv run pytest *> tmp/check.txt; "exit=$LASTEXITCODE"。検査は長い処理なので、run_in_background: true で裏で動かします。\n',
    );
    process.exit(BLOCK);
  }
  const reason = findLongForeground(input.tool_input?.command, input.tool_input?.run_in_background, input.tool_name);
  if (reason === null) return;
  process.stderr.write(
    `止めました：${reason} は長い処理です。run_in_background: true で裏で動かし、記録はファイルに残してください。` +
      "待つ間に、オーナーへ「何を・いつまでに」と「待つ間に進める課題」を1行で伝え、その課題を進めます（CLAUDE.md「応答を遅くしない」）。" +
      "裏の処理の終わりは通知で分かるので、待つためのくり返しは要りません。" +
      "コミットの前の確かめは、静的解析と関係するテストだけでよい（その場合も裏で動かす）。\n",
  );
  process.exit(BLOCK);
};

// テストから import したときは動かさない（guard-inline-backslash.mjs と同じ書き方）
if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("guard-long-foreground.mjs")) {
  main().catch((error) => {
    // 入力を読めないときは通す（この Hook は進め方の決まりで、秘密を守るものではないため）
    console.error(`guard-long-foreground を実行できませんでした（通します）：${error.message}`);
  });
}
