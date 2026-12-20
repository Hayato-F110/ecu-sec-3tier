// compose の設定を読む部品。tests/compose と tests/web の両方から使う。
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

// 設定を JSON で読む（YAML を自分で解かない）。--no-interpolate：.env の値（パスワード・鍵）を埋め込まない。
// 比べる値（FORWARDED_ALLOW_IPS・ipv4_address）は compose に直接書いてあるので、埋めなくても比べられる。
// 出典：https://docs.docker.com/reference/cli/docker/compose/config/
export const composeConfig = (env = process.env) =>
  JSON.parse(
    execFileSync("docker", ["compose", "config", "--no-interpolate", "--format", "json"], {
      cwd: ROOT,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );

// 手元で docker がないときだけ飛ばす。設定の誤りと、CI（CI=true）で docker がないときは落とす
export const readConfig = ({ env = process.env, read = composeConfig } = {}) => {
  try {
    return { config: read() };
  } catch (e) {
    if (e.code === "ENOENT" && env.CI !== "true") return { skip: "docker がない" };
    // 元の例外は出さない（設定の中身の一部が混ざることがあるため）
    throw new Error(`compose の設定を読めない（${e.code ?? `終了コード ${e.status}`}）`);
  }
};

// compose に書いた web の固定のアドレス（ipv4_address）。ネットワークごとに1つ
export const fixedWebAddresses = (config) =>
  Object.values(config.services.web.networks ?? {})
    .map((n) => n?.ipv4_address)
    .filter(Boolean);

const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/;

// API が中継のヘッダーを信じる相手の決まりに反するところ（空なら問題なし）。
// 「アドレス1つだけ」はローカルの compose だけの決まり。AWS（ALB の後ろ）では、起動の手順が公開側のサブネットを渡す（infra/classic/ のテストで確かめる）
export const forwardedProblems = (config) => {
  const { api } = config.services;
  const env = api.environment ?? {};
  const trusted = env.FORWARDED_ALLOW_IPS;
  const fixed = fixedWebAddresses(config);
  const gateways = Object.values(config.networks ?? {}).flatMap((n) =>
    (n?.ipam?.config ?? []).map((c) => c.gateway),
  );
  const found = [];
  if (typeof trusted !== "string" || !IPV4.test(trusted)) found.push("IPv4 のアドレス1つではない");
  if (fixed.length !== 1 || trusted !== fixed[0]) found.push("web の固定のアドレス1つと同じではない");
  if (gateways.includes(trusted)) found.push("ネットワークの入口を信じている");
  // uvicorn は UVICORN_ で始まる環境変数も引数として読む（uvicorn/main.py の auto_envvar_prefix）
  const names = Object.keys(env).filter((k) => /forwarded_allow_ips/i.test(k));
  if (names.join() !== "FORWARDED_ALLOW_IPS") found.push("ほかの環境変数で上書きしている");
  if (api.env_file) found.push("環境変数のファイルを読んでいる");
  // command は配列のことも文字列のこともある
  if (/forwarded[-_]allow[-_]ips/i.test([api.entrypoint, api.command, JSON.stringify(api.build ?? null)].flat().join(" ")))
    found.push("起動のコマンドかビルドで上書きしている");
  return found;
};

// イメージに焼き込んだ環境変数・引数でも上書きできるので、Dockerfile でも決めない
export const imageProblems = (dockerfile) =>
  /forwarded[-_]allow[-_]ips/i.test(dockerfile) ? ["イメージで決めている"] : [];

// PC に公開するポートの決まりに反するところ（空なら問題なし）。
// 画面と API の入口は nginx（web の 8080番）だけ。API は公開しない。公開するものは、どれも 127.0.0.1 だけ
// 値は「PC のアドレス:PC の番号:コンテナの番号」
const PUBLISHED = { db: "127.0.0.1:5432:5432", dynamodb: "127.0.0.1:8001:8000", web: "127.0.0.1:8080:80" };
export const portProblems = (config) => {
  const found = Object.keys(PUBLISHED)
    .filter((name) => !config.services[name])
    .map((name) => `${name} がない`);
  for (const [name, service] of Object.entries(config.services)) {
    const ports = (service.ports ?? []).map((p) => `${p.host_ip ?? "すべて"}:${p.published ?? "空いた番号"}:${p.target}`);
    if (ports.join() !== (PUBLISHED[name] ?? ""))
      found.push(`${name} の公開が決まりと違う（${ports.join() || "なし"}）`);
    // PC のネットワークをそのまま使うと、ports に書かなくても PC に届く
    if (service.network_mode) found.push(`${name} がネットワークの使い方を変えている`);
  }
  return found;
};

// DB のユーザーの分け方に反するところ（空なら問題なし）。
// API のコンテナは API 用のユーザーだけを持ち、持ち主のパスワードは表の準備（migrate）だけが持つ。
// migrate は1回だけ動き（restart: "no"）、DB の準備ができてから動き、API はその成功を待つ（R7）
export const dbUserProblems = (config) => {
  const { api, migrate } = config.services;
  const found = [];
  const apiEnv = api?.environment ?? {};
  for (const name of ["POSTGRES_USER", "POSTGRES_PASSWORD"])
    if (name in apiEnv) found.push(`API に持ち主の ${name} を渡している`);
  // 値は同じ名前の変数だけ（${名前} か、なければ止める ${名前:?文}）。既定値（:- や -）や、
  // ほかの変数をつなげる書き方は、持ち主の値に戻せるので通さない
  for (const name of ["POSTGRES_APP_USER", "POSTGRES_APP_PASSWORD"])
    if (!new RegExp(`^\\$\\{${name}(:\\?[^$}]*)?\\}$`).test(String(apiEnv[name] ?? "")))
      found.push(`API に ${name} を同じ名前の変数だけから渡していない`);
  // 環境変数のファイルは、持ち主のパスワードを含む .env を読めてしまう
  if (api?.env_file) found.push("API が環境変数のファイルを読んでいる");
  if (/POSTGRES_PASSWORD|POSTGRES_USER\b/.test([api?.entrypoint, api?.command].flat().join(" ")))
    found.push("API の起動のコマンドで持ち主を使っている");
  if (!migrate) return [...found, "表の準備（migrate）がない"];
  if (migrate.restart !== "no") found.push("migrate が起こし直される");
  if (migrate.depends_on?.db?.condition !== "service_healthy")
    found.push("migrate が DB の準備を待たない");
  if (api?.depends_on?.migrate?.condition !== "service_completed_successfully")
    found.push("API が migrate の成功を待たない");
  const steps = [migrate.command].flat().join(" ");
  const order = ["alembic upgrade head", "python -m app.db_roles", "python -m app.seed"].map((s) =>
    steps.indexOf(s),
  );
  if (order.some((i) => i < 0) || order.some((i, n) => n > 0 && i < order[n - 1]))
    found.push("migrate が Alembic → 権限 → ダミーデータの順に流さない");
  return found;
};
