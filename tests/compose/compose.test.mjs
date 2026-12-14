// compose の設定を、3層を起動せずに確かめる（SC3-40）。使い方：node --test tests/compose/
// 手元で docker がないときだけ飛ばす。設定が読めない・壊れているときと、CI で docker がないときは落とす。
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { composeConfig, dbUserProblems, forwardedProblems, imageProblems, portProblems, readConfig } from "./config.mjs";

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

describe("PC に公開するポート（SC3-41）", () => {
  it("画面と API の入口は nginx だけ（API は公開しない）。公開するものは 127.0.0.1 だけ", (t) => {
    // "*"：どの profile のサービスも出す（profile を付けたサービスが公開しても見つけるため）
    const read = readConfig({ read: () => composeConfig({ ...process.env, COMPOSE_PROFILES: "*" }) });
    if (read.skip) return t.skip(read.skip);
    assert.deepEqual(portProblems(read.config), []);
  });

  it("npm run dev の /api/ の中継先は、公開している入口（nginx の 8080番）", () => {
    const vite = readFileSync(new URL("../../frontend/vite.config.ts", import.meta.url), "utf8");
    assert.match(vite, /proxy: \{ "\/api\/": "http:\/\/127\.0\.0\.1:8080" \}/);
  });

  it("API だけを PC で動かす案内は、中継のヘッダー（X-Forwarded-For）を信じない指定を付ける", () => {
    for (const path of ["docker-compose.yml", "backend/app/main.py"]) {
      const text = readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
      const lines = text.split("\n").filter((line) => line.includes("uv run uvicorn"));
      assert.ok(lines.length > 0, `${path} に案内がない`);
      for (const line of lines) assert.match(line, / --no-proxy-headers( |$)/, path);
    }
  });

  // 見張りそのものの確かめ：1つずつ緩めると、必ず見つかる
  const port = (published, target, host_ip = "127.0.0.1") => ({ published, target, host_ip });
  const good = () => ({
    services: {
      db: { ports: [port("5432", 5432)] },
      dynamodb: { ports: [port("8001", 8000)] },
      migrate: {},
      api: {},
      web: { ports: [port("8080", 80)] },
    },
  });
  const loosen = {
    "API を公開する": (c) => (c.services.api.ports = [port("8000", 8000)]),
    "API を空いた番号で公開する": (c) => (c.services.api.ports = [{ target: 8000 }]),
    "API が PC のネットワークを使う": (c) => (c.services.api.network_mode = "host"),
    "画面をほかの機械にも公開する": (c) => (c.services.web.ports = [{ published: "8080", target: 80 }]),
    "画面の入口を足す": (c) => c.services.web.ports.push(port("8000", 80)),
    "決めていないサービスが公開する": (c) => (c.services.proxy = { ports: [port("8000", 80)] }),
    "画面のつなぎ先を間違える": (c) => (c.services.web.ports = [port("8080", 8081)]),
    "画面の公開をなくす": (c) => delete c.services.web.ports,
    "画面のサービスがない": (c) => delete c.services.web,
  };
  it("緩めていない見本は通る", () => {
    assert.deepEqual(portProblems(good()), []);
  });
  for (const [name, change] of Object.entries(loosen))
    it(`緩めると見つかる：${name}`, () => {
      const config = good();
      change(config);
      assert.notDeepEqual(portProblems(config), []);
    });
});

describe("DB のユーザーの分け方（SC3-27）", () => {
  it("API は API 用のユーザーだけを持ち、migrate が1回だけ準備し、API はその成功を待つ", (t) => {
    const read = readConfig();
    if (read.skip) return t.skip(read.skip);
    assert.deepEqual(dbUserProblems(read.config), []);
  });

  // 見張りそのものの確かめ：1つずつ崩すと、必ず見つかる
  const good = () => ({
    services: {
      migrate: {
        restart: "no",
        command: "sh -c \"alembic upgrade head && python -m app.db_roles && python -m app.seed\"",
        depends_on: { db: { condition: "service_healthy" } },
      },
      api: {
        environment: {
          POSTGRES_APP_USER: "${POSTGRES_APP_USER:?x}",
          POSTGRES_APP_PASSWORD: "${POSTGRES_APP_PASSWORD:?x}",
        },
        command: "uvicorn app.main:create_app --factory",
        depends_on: { migrate: { condition: "service_completed_successfully" } },
      },
    },
  });
  const breakIt = {
    "API に持ち主のパスワード": (c) =>
      (c.services.api.environment.POSTGRES_PASSWORD = "${POSTGRES_PASSWORD}"),
    "API に持ち主のユーザー": (c) => (c.services.api.environment.POSTGRES_USER = "${POSTGRES_USER}"),
    "API 用のパスワードを持ち主のものにする": (c) =>
      (c.services.api.environment.POSTGRES_APP_PASSWORD = "${POSTGRES_PASSWORD}"),
    "API 用のユーザーを書かない": (c) => delete c.services.api.environment.POSTGRES_APP_USER,
    // レビュー2回目の指摘8：同じ名前の変数から始まっていても、既定値で持ち主に戻せる
    "API 用のパスワードの既定値を持ち主のものにする": (c) =>
      (c.services.api.environment.POSTGRES_APP_PASSWORD =
        "${POSTGRES_APP_PASSWORD:-${POSTGRES_PASSWORD}}"),
    "API 用のユーザーの既定値を持ち主にする": (c) =>
      (c.services.api.environment.POSTGRES_APP_USER = "${POSTGRES_APP_USER-${POSTGRES_USER}}"),
    "API 用のパスワードに別の変数をつなげる": (c) =>
      (c.services.api.environment.POSTGRES_APP_PASSWORD = "${POSTGRES_APP_PASSWORD:?x}${POSTGRES_PASSWORD}"),
    "API が環境変数のファイルを読む": (c) => (c.services.api.env_file = [{ path: ".env" }]),
    "起動のコマンドで持ち主のパスワードを使う": (c) =>
      (c.services.api.command = "sh -c 'POSTGRES_APP_PASSWORD=$POSTGRES_PASSWORD uvicorn x'"),
    "migrate がない": (c) => delete c.services.migrate,
    "migrate を起こし直す": (c) => (c.services.migrate.restart = "unless-stopped"),
    "migrate が DB を待たない": (c) => delete c.services.migrate.depends_on,
    "API が migrate の成功を待たない": (c) =>
      (c.services.api.depends_on = { migrate: { condition: "service_started" } }),
    "権限の付け直しを流さない": (c) =>
      (c.services.migrate.command = "sh -c \"alembic upgrade head && python -m app.seed\""),
    "権限を Alembic の前に流す": (c) =>
      (c.services.migrate.command =
        "sh -c \"python -m app.db_roles && alembic upgrade head && python -m app.seed\""),
  };
  it("崩していない見本は通る", () => {
    assert.deepEqual(dbUserProblems(good()), []);
  });
  for (const [name, change] of Object.entries(breakIt))
    it(`崩すと見つかる：${name}`, () => {
      const config = good();
      change(config);
      assert.notDeepEqual(dbUserProblems(config), []);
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
