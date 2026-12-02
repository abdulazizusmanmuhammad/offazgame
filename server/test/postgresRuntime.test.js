import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import {
  POSTGRES_PLAYER_STORE_METHODS,
  POSTGRES_RUNTIME_DATABASE_URL,
  PostgresPlayerStore,
  PostgresRuntimeError,
  createPostgresPool,
  readPostgresRuntimeConfig,
} from "../src/postgresRuntime.js";

test("PostgreSQL runtime configuration requires an explicit URL", () => {
  assert.throws(
    () => readPostgresRuntimeConfig({}),
    (error) => error instanceof PostgresRuntimeError
      && error.code === "POSTGRES_DATABASE_URL_REQUIRED",
  );
});

test("PostgreSQL runtime configuration validates URLs and TLS", () => {
  assert.throws(
    () => readPostgresRuntimeConfig({
      [POSTGRES_RUNTIME_DATABASE_URL]: "sqlite:///tmp/offazgame.sqlite",
    }),
    { code: "POSTGRES_DATABASE_URL_INVALID" },
  );

  assert.throws(
    () => readPostgresRuntimeConfig({
      [POSTGRES_RUNTIME_DATABASE_URL]: "postgresql://runtime@db.example.invalid/offazgame?sslmode=require",
    }),
    { code: "POSTGRES_TLS_CONFIG_INVALID" },
  );

  assert.throws(
    () => readPostgresRuntimeConfig({
      [POSTGRES_RUNTIME_DATABASE_URL]: "postgresql://runtime@db.example.invalid/offazgame?sslrootcert=/tmp/ca.pem",
    }),
    { code: "POSTGRES_TLS_CONFIG_INVALID" },
  );

  const remote = readPostgresRuntimeConfig({
    [POSTGRES_RUNTIME_DATABASE_URL]: "postgresql://runtime@db.example.invalid/offazgame",
  });
  assert.deepEqual(remote.ssl, { rejectUnauthorized: true });
  assert.equal(remote.max, 10);

  const verifyFull = readPostgresRuntimeConfig({
    [POSTGRES_RUNTIME_DATABASE_URL]: "postgresql://runtime@db.example.invalid/offazgame?sslmode=verify-full",
  });
  assert.deepEqual(verifyFull.ssl, { rejectUnauthorized: true });
  assert.doesNotMatch(verifyFull.connectionString, /sslmode/i);

  const local = readPostgresRuntimeConfig({
    [POSTGRES_RUNTIME_DATABASE_URL]: "postgresql://runtime@127.0.0.1:5432/offazgame",
  });
  assert.equal(local.ssl, false);

  const localVerifyFull = readPostgresRuntimeConfig({
    [POSTGRES_RUNTIME_DATABASE_URL]: "postgresql://runtime@localhost:5432/offazgame?sslmode=verify-full",
  });
  assert.deepEqual(localVerifyFull.ssl, { rejectUnauthorized: true });
});

test("PostgreSQL runtime pool config validates numeric settings", () => {
  assert.throws(
    () => readPostgresRuntimeConfig({
      [POSTGRES_RUNTIME_DATABASE_URL]: "postgresql://runtime@127.0.0.1/offazgame",
      POSTGRES_POOL_MAX: "0",
    }),
    { code: "POSTGRES_CONFIG_INVALID" },
  );

  const config = readPostgresRuntimeConfig({
    [POSTGRES_RUNTIME_DATABASE_URL]: "postgresql://runtime@127.0.0.1/offazgame",
    POSTGRES_POOL_MAX: "4",
    POSTGRES_IDLE_TIMEOUT_MS: "5000",
    POSTGRES_CONNECTION_TIMEOUT_MS: "2000",
    POSTGRES_STATEMENT_TIMEOUT_MS: "8000",
  });
  assert.equal(config.max, 4);
  assert.equal(config.idleTimeoutMillis, 5000);
  assert.equal(config.connectionTimeoutMillis, 2000);
  assert.equal(config.statement_timeout, 8000);
});

test("PostgreSQL pool creation uses pg.Pool and the supplied settings", () => {
  const config = readPostgresRuntimeConfig({
    [POSTGRES_RUNTIME_DATABASE_URL]: "postgresql://runtime@127.0.0.1/offazgame",
  });
  let received;
  class FakePool {
    constructor(options) {
      received = options;
    }
  }
  const pool = createPostgresPool(config, FakePool);
  assert.ok(pool instanceof FakePool);
  assert.equal(received.application_name, "offazgame-runtime");
  assert.equal(received.ssl, false);
  assert.equal(received.max, 10);
  assert.equal(received.statement_timeout, 30000);
});

test("PostgresPlayerStore initializes against an injected disposable PGlite-compatible pool", async () => {
  const pg = new PGlite();
  const pool = {
    query: (sql, values) => pg.query(sql, values),
    end: () => pg.close(),
  };
  const store = new PostgresPlayerStore({ pool });

  await store.initialize();
  assert.equal(store.initialized, true);
  await store.close();
  await store.close();
});

test("PostgresPlayerStore reports initialization and idle pool errors safely", async () => {
  let idleHandler;
  let idleError;
  const pool = {
    on: (_event, handler) => {
      idleHandler = handler;
    },
    removeListener: () => {},
    query: async () => {
      throw Object.assign(new Error("synthetic connection failure"), { code: "ECONNREFUSED" });
    },
    end: async () => {},
  };
  const store = new PostgresPlayerStore({
    pool,
    onPoolError: (error) => {
      idleError = error;
    },
  });

  await assert.rejects(
    store.initialize(),
    (error) => error instanceof PostgresRuntimeError
      && error.code === "POSTGRES_INITIALIZATION_FAILED"
      && !/password|secret|token_hash|password_hash/i.test(error.message),
  );

  const synthetic = Object.assign(new Error("synthetic"), { code: "57P01" });
  idleHandler(synthetic);
  assert.equal(idleError, synthetic);
  assert.equal(store.poolErrorCode(), "57P01");
  await store.close();
});

test("PostgresPlayerStore exposes every existing PlayerStore method as a foundation stub", async () => {
  const pool = {
    query: async () => ({ rows: [{ "?column?": 1 }] }),
    end: async () => {},
  };
  const store = new PostgresPlayerStore({ pool });

  assert.equal(POSTGRES_PLAYER_STORE_METHODS.length, 35);
  for (const methodName of POSTGRES_PLAYER_STORE_METHODS) {
    assert.equal(typeof store[methodName], "function", methodName);
  }

  await assert.rejects(
    store.createAccount({ username: "Foundation", password: "test-password" }),
    (error) => error instanceof PostgresRuntimeError
      && error.code === "POSTGRES_STORE_METHOD_NOT_IMPLEMENTED",
  );
  await store.close();
});
