import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
  await store.close();
});

test("PostgresPlayerStore rejects initialize after successful close", async () => {
  const pool = {
    query: async () => ({ rows: [{ ok: 1 }] }),
    end: async () => {},
  };
  const store = new PostgresPlayerStore({ pool });

  await store.initialize();
  await store.close();

  await assert.rejects(
    store.initialize(),
    (error) => error instanceof PostgresRuntimeError
      && error.code === "POSTGRES_STORE_CLOSED",
  );
  assert.equal(store.lifecycle, "closed");
});

test("PostgresPlayerStore rejects initialize while closing", async () => {
  let finishShutdown;
  const pool = {
    query: async () => ({ rows: [{ ok: 1 }] }),
    end: () => new Promise((resolve) => {
      finishShutdown = resolve;
    }),
  };
  const store = new PostgresPlayerStore({ pool });
  await store.initialize();

  const closing = store.close();
  assert.equal(store.lifecycle, "closing");

  await assert.rejects(
    store.initialize(),
    (error) => error instanceof PostgresRuntimeError
      && error.code === "POSTGRES_STORE_CLOSING",
  );

  finishShutdown();
  await closing;
});

test("PostgresPlayerStore concurrent and repeated close calls call pool.end once", async () => {
  let shutdowns = 0;
  let finishShutdown;
  const pool = {
    query: async () => ({ rows: [{ ok: 1 }] }),
    end: () => {
      shutdowns += 1;
      return new Promise((resolve) => {
        finishShutdown = resolve;
      });
    },
  };
  const store = new PostgresPlayerStore({ pool });
  await store.initialize();

  const first = store.close();
  const second = store.close();
  assert.equal(store.lifecycle, "closing");
  assert.equal(shutdowns, 1);

  finishShutdown();
  await Promise.all([first, second]);
  await store.close();
  await store.close();

  assert.equal(shutdowns, 1);
  assert.equal(store.lifecycle, "closed");
});

test("PostgresPlayerStore restores lifecycle and pool listener after shutdown failure", async () => {
  let shutdowns = 0;
  let listener;
  let listenerCount = 0;
  const pool = {
    on: (_event, handler) => {
      listener = handler;
      listenerCount += 1;
    },
    removeListener: () => {
      listenerCount -= 1;
      listener = undefined;
    },
    query: async () => ({ rows: [{ ok: 1 }] }),
    end: async () => {
      shutdowns += 1;
      if (shutdowns === 1) throw new Error("synthetic shutdown failure");
    },
  };
  const store = new PostgresPlayerStore({ pool });
  await store.initialize();
  assert.equal(listenerCount, 1);

  await assert.rejects(
    store.close(),
    (error) => error instanceof PostgresRuntimeError
      && error.code === "POSTGRES_POOL_SHUTDOWN_FAILED",
  );

  assert.equal(store.lifecycle, "ready");
  assert.equal(listenerCount, 1);
  assert.equal(typeof listener, "function");

  await store.close();
  assert.equal(shutdowns, 2);
  assert.equal(store.lifecycle, "closed");
  assert.equal(listenerCount, 0);
});

test("PostgresPlayerStore initialization failure can be cleaned up", async () => {
  let listener;
  const pool = {
    on: (_event, handler) => {
      listener = handler;
    },
    removeListener: () => {
      listener = undefined;
    },
    query: async () => {
      throw Object.assign(new Error("synthetic initialization failure"), { code: "ECONNREFUSED" });
    },
    end: async () => {},
  };
  const store = new PostgresPlayerStore({ pool });

  await assert.rejects(
    store.initialize(),
    (error) => error instanceof PostgresRuntimeError
      && error.code === "POSTGRES_INITIALIZATION_FAILED",
  );
  assert.equal(store.lifecycle, "new");

  await store.close();
  assert.equal(store.lifecycle, "closed");
  assert.equal(listener, undefined);

  await assert.rejects(
    store.initialize(),
    (error) => error instanceof PostgresRuntimeError
      && error.code === "POSTGRES_STORE_CLOSED",
  );
});

function createAuthenticationPool(pg) {
  return {
    query: (sql, values) => pg.query(sql, values),
    end: () => pg.close(),
  };
}

async function setupAuthenticationSchema(pg) {
  await pg.exec(`
    CREATE TABLE public.players (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      username_key TEXT NOT NULL UNIQUE,
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      avatar_url TEXT,
      last_seen_at BIGINT,
      created_at BIGINT NOT NULL
    );
    CREATE TABLE public.sessions (
      token_hash TEXT PRIMARY KEY,
      player_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
      expires_at BIGINT NOT NULL,
      created_at BIGINT NOT NULL
    );
    CREATE TABLE public.coin_wallets (
      player_id TEXT PRIMARY KEY REFERENCES public.players(id) ON DELETE CASCADE,
      balance BIGINT NOT NULL DEFAULT 0 CHECK(balance >= 0),
      updated_at BIGINT NOT NULL
    );
    CREATE TABLE public.player_inventory (
      player_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      purchased_at BIGINT NOT NULL,
      PRIMARY KEY(player_id, item_id)
    );
    CREATE TABLE public.player_equipped_items (
      player_id TEXT NOT NULL,
      category TEXT NOT NULL,
      item_id TEXT NOT NULL,
      equipped_at BIGINT NOT NULL,
      PRIMARY KEY(player_id, category),
      FOREIGN KEY(player_id, item_id)
        REFERENCES public.player_inventory(player_id, item_id) ON DELETE CASCADE
    );
    CREATE TABLE public.friendships (
      id TEXT PRIMARY KEY,
      player_low_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
      player_high_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
      sender_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
      receiver_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN ('pending', 'accepted', 'declined', 'cancelled', 'removed')),
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      accepted_at BIGINT,
      UNIQUE(player_low_id, player_high_id),
      CHECK(player_low_id < player_high_id),
      CHECK(sender_id <> receiver_id),
      CHECK((sender_id = player_low_id AND receiver_id = player_high_id)
        OR (sender_id = player_high_id AND receiver_id = player_low_id))
    );
  `);
}

test("PostgresPlayerStore implements create, login, session validation and logout", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  const now = Date.UTC(2026, 0, 15, 12);
  const pool = createAuthenticationPool(pg);
  const store = new PostgresPlayerStore({ pool, now: () => now });
  await store.initialize();

  const alice = await store.createAccount({
    username: "Persisted",
    password: "a strong password",
  });
  assert.equal(typeof alice.token, "string");
  assert.equal(alice.token.length >= 32, true);
  assert.equal(alice.player.username, "Persisted");
  assert.equal(alice.player.avatarUrl, null);
  assert.equal(alice.player.coins, 0);
  assert.equal(alice.player.createdAt, now);
  assert.deepEqual(alice.player.customization, {});

  assert.deepEqual(
    await store.getAccountForToken(alice.token),
    alice.player,
  );

  await assert.rejects(
    store.createAccount({ username: "persisted", password: "another strong password" }),
    (error) => error?.code === "USERNAME_TAKEN",
  );

  await assert.rejects(
    store.login({ username: "Persisted", password: "wrong password" }),
    (error) => error?.code === "INVALID_CREDENTIALS",
  );

  const loggedIn = await store.login({
    username: "persisted",
    password: "a strong password",
  });
  assert.equal(loggedIn.player.id, alice.player.id);
  assert.equal(loggedIn.player.username, "Persisted");

  await store.logout(loggedIn.token);
  assert.equal(await store.getAccountForToken(loggedIn.token), null);
  assert.equal(await store.getAccountForToken(alice.token) !== null, true);

  await store.close();
});

test("PostgresPlayerStore preserves credential validation and session hashing", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  const now = Date.UTC(2026, 1, 1, 12);
  const pool = createAuthenticationPool(pg);
  const store = new PostgresPlayerStore({ pool, now: () => now });
  await store.initialize();

  await assert.rejects(
    store.createAccount({ username: "x", password: "short" }),
    (error) => error?.code === "INVALID_USERNAME",
  );
  await assert.rejects(
    store.createAccount({ username: "ValidName", password: "short" }),
    (error) => error?.code === "INVALID_PASSWORD",
  );
  await assert.rejects(
    store.login({ username: "ValidName", password: null }),
    (error) => error?.code === "INVALID_CREDENTIALS",
  );
  assert.equal(await store.getAccountForToken("short"), null);

  const session = await store.createAccount({
    username: "HashTest",
    password: "a strong password",
  });
  const stored = await pg.query(
    "SELECT token_hash FROM public.sessions WHERE player_id = $1",
    [session.player.id],
  );
  assert.equal(stored.rows.length, 1);
  assert.equal(stored.rows[0].token_hash, createHash("sha256").update(session.token).digest("hex"));
  assert.notEqual(stored.rows[0].token_hash, session.token);

  await pg.query(
    "UPDATE public.sessions SET expires_at = $1 WHERE token_hash = $2",
    [now - 1, createHash("sha256").update(session.token).digest("hex")],
  );
  assert.equal(await store.getAccountForToken(session.token), null);

  await store.close();
});

test("PostgresPlayerStore issueSession creates wallet and session together", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  const now = Date.UTC(2026, 2, 1, 12);
  const pool = createAuthenticationPool(pg);
  const store = new PostgresPlayerStore({ pool, now: () => now });
  await store.initialize();

  const account = await store.createAccount({
    username: "SessionTest",
    password: "a strong password",
  });
  const second = await store.issueSession(account.player.id);
  assert.equal(second.player.id, account.player.id);
  assert.notEqual(second.token, account.token);

  const sessions = await pg.query(
    "SELECT expires_at, created_at FROM public.sessions WHERE player_id = $1",
    [account.player.id],
  );
  assert.equal(sessions.rows.length, 2);
  for (const session of sessions.rows) {
    assert.equal(Number(session.created_at), now);
    assert.equal(Number(session.expires_at), now + 30 * 24 * 60 * 60 * 1000);
  }

  const wallets = await pg.query(
    "SELECT balance FROM public.coin_wallets WHERE player_id = $1",
    [account.player.id],
  );
  assert.equal(Number(wallets.rows[0].balance), 0);

  await store.close();
});

async function addFriendTestAccounts(pg, accounts) {
  for (const account of accounts) {
    await pg.query(
      `INSERT INTO public.players
       (id, username, username_key, password_salt, password_hash, created_at)
       VALUES ($1, $2, $3, 'salt', 'hash', $4)`,
      [account.id, account.username, account.username.toLowerCase("en-US"), account.createdAt ?? 1700000000000],
    );
  }
}

test("PostgresPlayerStore implements friend request, acceptance and listing", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [
    { id: "alice-id", username: "Alice" },
    { id: "bob-id", username: "Bob" },
  ]);
  const pool = createAuthenticationPool(pg);
  const now = Date.UTC(2026, 3, 1, 12);
  const store = new PostgresPlayerStore({ pool, now: () => now });
  await store.initialize();

  const pending = await store.requestFriend("alice-id", "bob-id");
  assert.equal(pending.status, "pending");
  assert.equal(pending.created, true);

  const duplicate = await store.requestFriend("alice-id", "bob-id");
  assert.deepEqual(duplicate, { status: "pending", friendshipId: pending.friendshipId, created: false });

  const reverse = await store.requestFriend("bob-id", "alice-id");
  assert.equal(reverse.status, "accepted");
  assert.equal(reverse.friendshipId, pending.friendshipId);

  const list = await store.getFriends("alice-id");
  assert.equal(list.friends.length, 1);
  assert.equal(list.friends[0].id, "bob-id");
  assert.equal(list.friends[0].acceptedAt, now);
  assert.equal(list.incoming.length, 0);
  assert.equal(list.outgoing.length, 0);
  assert.equal(await store.areFriends("alice-id", "bob-id"), true);
  assert.deepEqual(await store.getFriendIds("alice-id"), ["bob-id"]);
  assert.deepEqual(await store.getRelatedPlayerIds("alice-id"), ["bob-id"]);

  await store.close();
});

test("PostgresPlayerStore supports cancel, decline and remove friend actions", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [
    { id: "alice-id", username: "Alice" },
    { id: "bob-id", username: "Bob" },
    { id: "cara-id", username: "Cara" },
  ]);
  const pool = createAuthenticationPool(pg);
  const now = Date.UTC(2026, 3, 2, 12);
  const store = new PostgresPlayerStore({ pool, now: () => now });
  await store.initialize();

  const cancelledRequest = await store.requestFriend("alice-id", "bob-id");
  await assert.rejects(
    store.cancelFriendRequest("bob-id", cancelledRequest.friendshipId),
    (error) => error?.code === "REQUEST_NOT_FOUND",
  );
  const cancelled = await store.cancelFriendRequest("alice-id", cancelledRequest.friendshipId);
  assert.deepEqual(cancelled, {
    status: "cancelled",
    friendshipId: cancelledRequest.friendshipId,
    playerId: "bob-id",
  });

  const declinedRequest = await store.requestFriend("alice-id", "cara-id");
  await assert.rejects(
    store.declineFriendRequest("alice-id", declinedRequest.friendshipId),
    (error) => error?.code === "REQUEST_NOT_FOUND",
  );
  const declined = await store.declineFriendRequest("cara-id", declinedRequest.friendshipId);
  assert.equal(declined.status, "declined");
  assert.equal(declined.playerId, "alice-id");

  const acceptedRequest = await store.requestFriend("alice-id", "bob-id");
  const accepted = await store.acceptFriend("bob-id", acceptedRequest.friendshipId);
  assert.equal(accepted.status, "accepted");
  assert.equal(accepted.playerId, "alice-id");

  await assert.rejects(
    store.removeFriend("cara-id", acceptedRequest.friendshipId),
    (error) => error?.code === "FRIEND_NOT_FOUND",
  );
  const removed = await store.removeFriend("alice-id", acceptedRequest.friendshipId);
  assert.deepEqual(removed, {
    removed: true,
    friendshipId: acceptedRequest.friendshipId,
    playerId: "bob-id",
  });

  await store.close();
});

test("PostgresPlayerStore preserves friend request validation and authorization", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [
    { id: "alice-id", username: "Alice" },
    { id: "bob-id", username: "Bob" },
  ]);
  const pool = createAuthenticationPool(pg);
  const store = new PostgresPlayerStore({ pool, now: () => Date.UTC(2026, 3, 3, 12) });
  await store.initialize();

  await assert.rejects(
    store.requestFriend("alice-id", "alice-id"),
    (error) => error?.code === "INVALID_FRIEND",
  );
  await assert.rejects(
    store.requestFriend("alice-id", "missing-id"),
    (error) => error?.code === "PLAYER_NOT_FOUND",
  );
  await assert.rejects(
    store.requestFriend("missing-id", "bob-id"),
    (error) => error?.code === "PLAYER_NOT_FOUND",
  );

  const pending = await store.requestFriend("alice-id", "bob-id");
  await assert.rejects(
    store.acceptFriend("alice-id", pending.friendshipId),
    (error) => error?.code === "REQUEST_NOT_FOUND",
  );
  await assert.rejects(
    store.declineFriendRequest("alice-id", pending.friendshipId),
    (error) => error?.code === "REQUEST_NOT_FOUND",
  );
  await assert.rejects(
    store.cancelFriendRequest("bob-id", pending.friendshipId),
    (error) => error?.code === "REQUEST_NOT_FOUND",
  );

  await store.close();
});

test("PostgresPlayerStore lists incoming and outgoing requests and searches players", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [
    { id: "alice-id", username: "Alice" },
    { id: "bob-id", username: "Bob" },
    { id: "cara-id", username: "Cara" },
  ]);
  const pool = createAuthenticationPool(pg);
  const store = new PostgresPlayerStore({ pool, now: () => Date.UTC(2026, 3, 4, 12) });
  await store.initialize();

  await store.requestFriend("alice-id", "bob-id");
  await store.requestFriend("cara-id", "alice-id");

  const alice = await store.getFriends("alice-id");
  assert.equal(alice.incoming.length, 1);
  assert.equal(alice.incoming[0].playerId, "cara-id");
  assert.equal(alice.outgoing.length, 1);
  assert.equal(alice.outgoing[0].playerId, "bob-id");
  assert.equal(alice.friends.length, 0);

  const search = await store.searchPlayers("alice-id", "ca", 20);
  assert.deepEqual(search.map(({ username }) => username), ["Cara"]);
  assert.equal((await store.searchPlayers("alice-id", "A")).length, 0);
  assert.equal((await store.searchPlayers("alice-id", "x")).length, 0);

  await store.close();
});

test("PostgresPlayerStore handles concurrent opposite friend requests safely", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [
    { id: "alice-id", username: "Alice" },
    { id: "bob-id", username: "Bob" },
  ]);
  const pool = createAuthenticationPool(pg);
  const store = new PostgresPlayerStore({ pool, now: () => Date.UTC(2026, 3, 5, 12) });
  await store.initialize();

  const results = await Promise.all([
    store.requestFriend("alice-id", "bob-id"),
    store.requestFriend("bob-id", "alice-id"),
  ]);
  assert.equal(results[0].friendshipId, results[1].friendshipId);
  assert.equal(results.filter(({ status }) => status === "accepted").length, 1);

  const row = await pg.query(
    "SELECT status, COUNT(*) AS count FROM public.friendships GROUP BY status",
  );
  assert.equal(row.rows.length, 1);
  assert.equal(row.rows[0].status, "accepted");
  assert.equal(Number(row.rows[0].count), 1);

  await store.close();
});
