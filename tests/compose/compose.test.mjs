// compose の設定を、3層を起動せずに確かめる（SC3-40）。使い方：node --test tests/compose/
// 手元で docker がないときだけ飛ばす。設定が読めない・壊れているときと、CI で docker がないときは落とす。
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { composeConfig, forwardedProblems, imageProblems, readConfig } from "./config.mjs";

describe("API が中継のヘッダーを信じる相手（FORWARDED_ALLOW_IPS）", () => {
  it("nginx（web）の固定のアドレス1つだけで、ほかの書き方で上書きしていない", (t) => {
    const read = readConfig();
    if (read.skip) return t.skip(read.skip);
    assert.deepEqual(forwardedProblems(read.config), []);
  });

  // 見張りそのものの確かめ：1つずつ緩めると、必ず見つかる
  const good = () => ({
    services: {
      api: {
        environment: { FORWARDED_ALLOW_IPS: "172.30.0.10" },
        command: ["sh", "-c", "uvicorn app.main:create_app --factory"],
      },
      web: { networks: { default: { ipv4_address: "172.30.0.10" } } },
    },
    networks: { default: { ipam: { config: [{ gateway: "172.30.0.1" }] } } },
  });
  const setIps = (v) => (c) => (c.services.api.environment.FORWARDED_ALLOW_IPS = v);
  const loosen = {
    "すべて信じる（*）": setIps("*"),
    範囲: setIps("172.30.0.0/24"),
    "入口のアドレスを足す": setIps("172.30.0.10,172.30.0.1"),
    "空白で足す": setIps("172.30.0.10 172.30.0.1"),
    "入口のアドレス": setIps("172.30.0.1"),
    "IPv6": setIps("::1"),
    "変数で渡す": setIps("${FORWARDED_ALLOW_IPS}"),
    "値なし（外の環境変数を渡す）": setIps(null),
    "書かない": (c) => delete c.services.api.environment.FORWARDED_ALLOW_IPS,
    "環境変数がない": (c) => delete c.services.api.environment,
    "web のアドレスを固定しない": (c) => delete c.services.web.networks.default.ipv4_address,
    "web のアドレスを2つにする": (c) =>
      (c.services.web.networks.other = { ipv4_address: "172.31.0.10" }),
    "両方とも入口のアドレスにする": (c) => {
      setIps("172.30.0.1")(c);
      c.services.web.networks.default.ipv4_address = "172.30.0.1";
    },
    "command の引数で上書き（文字列）": (c) =>
      (c.services.api.command = 'uvicorn x --forwarded-allow-ips "*"'),
    "command の引数で上書き（配列）": (c) =>
      (c.services.api.command = ["uvicorn", "x", "--forwarded-allow-ips=*"]),
    "entrypoint の引数で上書き": (c) =>
      (c.services.api.entrypoint = ["uvicorn", "--forwarded-allow-ips", "*"]),
    "command の中で環境変数を変える": (c) =>
      (c.services.api.command = "sh -c 'FORWARDED_ALLOW_IPS=* uvicorn x'"),
    "uvicorn 用の環境変数": (c) =>
      (c.services.api.environment.UVICORN_FORWARDED_ALLOW_IPS = "*"),
    "ビルドの中の Dockerfile": (c) =>
      (c.services.api.build = { dockerfile_inline: "ENV UVICORN_FORWARDED_ALLOW_IPS=*" }),
    "ビルドの引数": (c) =>
      (c.services.api.build = { args: { FORWARDED_ALLOW_IPS: "*" } }),
    "環境変数のファイル": (c) => (c.services.api.env_file = [{ path: "x" }]),
  };
  const dockerfile = readFileSync(new URL("../../backend/Dockerfile", import.meta.url), "utf8");
  it("API のイメージ（backend/Dockerfile）で決めていない", () => {
    assert.deepEqual(imageProblems(dockerfile), []);
  });
  for (const line of ["ENV UVICORN_FORWARDED_ALLOW_IPS=*", "CMD uvicorn x --forwarded-allow-ips=*"])
    it(`イメージで緩めると見つかる：${line}`, () => {
      assert.notDeepEqual(imageProblems(`${dockerfile}\n${line}\n`), []);
    });
  it("緩めていない見本は通る", () => {
    assert.deepEqual(forwardedProblems(good()), []);
  });
  for (const [name, change] of Object.entries(loosen))
    it(`緩めると見つかる：${name}`, () => {
      const config = good();
      change(config);
      assert.notDeepEqual(forwardedProblems(config), []);
    });
});

describe("設定が読めないときの扱い", () => {
  const missing = () => {
    throw Object.assign(new Error("spawn docker ENOENT"), { code: "ENOENT" });
  };
  const broken = () => {
    throw Object.assign(new Error("yaml: line 3"), { status: 15 });
  };
  it("手元で docker がない：飛ばす", () => {
    assert.ok(readConfig({ env: {}, read: missing }).skip);
  });
  it("CI で docker がない：落とす", () => {
    assert.throws(() => readConfig({ env: { CI: "true" }, read: missing }));
  });
  it("設定が壊れている：手元でも落とす", () => {
    assert.throws(() => readConfig({ env: {}, read: broken }));
  });
  it("docker を本当に見つからなくすると ENOENT になる（PATH を空にする）", () => {
    const read = () => composeConfig({ PATH: "", Path: "" });
    assert.ok(readConfig({ env: {}, read }).skip);
    assert.throws(() => readConfig({ env: { CI: "true" }, read }));
  });
});

describe("DynamoDB Local（SC3-22 の L2。テストのときだけ動かす）", () => {
  const withProfile = () =>
    readConfig({ read: () => composeConfig({ ...process.env, COMPOSE_PROFILES: "dynamodb" }) });

  // profiles の付いたサービスは、その profile を選んだときだけ起動する
  // （出典：https://docs.docker.com/compose/how-tos/profiles/ 。compose config は profile を選ばなくても出す）
  it("既定の起動（docker compose up -d）には入らない（3層の起動は変えない）", (t) => {
    const { config, skip } = readConfig();
    if (skip) return t.skip(skip);
    assert.deepEqual(config.services.dynamodb.profiles, ["dynamodb"]);
    for (const name of ["db", "api", "web"]) assert.equal(config.services[name].profiles, undefined);
  });

  it("profile を選ぶと、版を固定した DynamoDB Local が、保存せず使用状況を送らずに動く", (t) => {
    const { config, skip } = withProfile();
    if (skip) return t.skip(skip);
    const ddb = config.services.dynamodb;
    assert.ok(ddb, "dynamodb のサービスがない");
    assert.match(ddb.image, /^amazon\/dynamodb-local:\d+\.\d+\.\d+$/);
    const command = [ddb.command].flat().join(" ");
    assert.match(command, /-inMemory/);
    assert.match(command, /-disableTelemetry/);
    assert.deepEqual(
      ddb.ports.map((p) => p.host_ip),
      ["127.0.0.1"],
    );
  });
});
