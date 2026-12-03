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
    CREATE TABLE public.matches (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL,
      finished_at BIGINT NOT NULL,
      status TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE public.match_players (
      match_id TEXT NOT NULL REFERENCES public.matches(id) ON DELETE CASCADE,
      player_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
      opponent_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
      outcome TEXT NOT NULL,
      points BIGINT NOT NULL,
      PRIMARY KEY(match_id, player_id)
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
    CREATE TABLE public.ranking_totals (
      player_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
      scope_id TEXT NOT NULL,
      wins BIGINT NOT NULL DEFAULT 0,
      losses BIGINT NOT NULL DEFAULT 0,
      draws BIGINT NOT NULL DEFAULT 0,
      matches BIGINT NOT NULL DEFAULT 0,
      points BIGINT NOT NULL DEFAULT 0,
      PRIMARY KEY(player_id, scope_id)
    );
    CREATE TABLE public.ranking_history (
      match_id TEXT NOT NULL REFERENCES public.matches(id) ON DELETE CASCADE,
      player_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
      scope_id TEXT NOT NULL,
      outcome TEXT NOT NULL,
      points_awarded BIGINT NOT NULL,
      points_after BIGINT NOT NULL,
      created_at BIGINT NOT NULL,
      PRIMARY KEY(match_id, player_id, scope_id)
    );
    CREATE TABLE public.coin_transactions (
      id TEXT PRIMARY KEY,
      player_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
      match_id TEXT NOT NULL REFERENCES public.matches(id) ON DELETE CASCADE,
      coins BIGINT NOT NULL,
      reason TEXT NOT NULL,
      balance_after BIGINT NOT NULL,
      created_at BIGINT NOT NULL,
      UNIQUE(match_id, player_id)
    );
    CREATE TABLE public.coin_economy_transactions (
      id TEXT PRIMARY KEY,
      player_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
      item_id TEXT,
      delta BIGINT NOT NULL,
      reason TEXT NOT NULL,
      source_key TEXT NOT NULL,
      balance_after BIGINT NOT NULL,
      created_at BIGINT NOT NULL,
      UNIQUE(player_id, source_key)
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

test("PostgresPlayerStore creates and retrieves wallets safely", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [{ id: "wallet-id", username: "WalletPlayer" }]);
  const pool = createAuthenticationPool(pg);
  const now = Date.UTC(2026, 5, 1, 12);
  const store = new PostgresPlayerStore({ pool, now: () => now });
  await store.initialize();

  await store.issueSession("wallet-id");
  await store.issueSession("wallet-id");
  assert.deepEqual(await store.getWallet("wallet-id"), { playerId: "wallet-id", balance: 0 });
  await assert.rejects(
    store.getWallet("missing-id"),
    (error) => error?.code === "PLAYER_NOT_FOUND",
  );

  await store.close();
});

test("PostgresPlayerStore purchase, insufficient balance and duplicate purchase behavior", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [{ id: "buyer-id", username: "Buyer" }]);
  await pg.query(
    "INSERT INTO public.coin_wallets(player_id, balance, updated_at) VALUES ($1, 100, $2)",
    ["buyer-id", Date.UTC(2026, 5, 2, 12)],
  );
  const pool = createAuthenticationPool(pg);
  const now = Date.UTC(2026, 5, 2, 12);
  const store = new PostgresPlayerStore({ pool, now: () => now });
  await store.initialize();

  const purchase = await store.purchaseShopItem("buyer-id", "avatar-arcade-ace");
  assert.equal(purchase.wallet.balance, 10);
  assert.equal(purchase.item.id, "avatar-arcade-ace");
  await assert.rejects(
    store.purchaseShopItem("buyer-id", "avatar-arcade-ace"),
    (error) => error?.code === "ITEM_OWNED",
  );
  await assert.rejects(
    store.purchaseShopItem("buyer-id", "board-solar"),
    (error) => error?.code === "INSUFFICIENT_COINS",
  );
  await assert.rejects(
    store.purchaseShopItem("buyer-id", "invalid-shop-item"),
    (error) => error?.code === "ITEM_NOT_FOUND",
  );
  await assert.rejects(
    store.purchaseShopItem("missing-id", "emoji-gg"),
    (error) => error?.code === "PLAYER_NOT_FOUND",
  );

  assert.deepEqual(await store.getWallet("buyer-id"), { playerId: "buyer-id", balance: 10 });
  const history = await store.getCoinHistory("buyer-id");
  assert.equal(history.length, 1);
  assert.equal(history[0].coins, -90);
  assert.equal(history[0].reason, "shop_purchase");
  assert.equal(history[0].itemName, "Arcade Ace");

  await store.close();
});

test("PostgresPlayerStore challenge and milestone claims add coins once and roll back duplicates", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [
    { id: "coin-id", username: "CoinPlayer" },
    { id: "other-id", username: "OtherPlayer" },
  ]);
  await pg.query(
    "INSERT INTO public.coin_wallets(player_id, balance, updated_at) VALUES ($1, 50, $2)",
    ["coin-id", Date.UTC(2026, 5, 3, 12)],
  );
  await pg.query(
    `INSERT INTO public.matches(id, game_id, finished_at, status, details_json)
     VALUES ('match-one', 'tic-tac-toe', $1, 'won', '{}')`,
    [Date.UTC(2026, 5, 3, 11)],
  );
  await pg.query(
    `INSERT INTO public.match_players(match_id, player_id, opponent_id, outcome, points)
     VALUES ('match-one', $1, 'other-id', 'win', 20)`,
    ["coin-id"],
  );
  await pg.query(
    `INSERT INTO public.ranking_totals
     (player_id, scope_id, wins, losses, draws, matches, points)
     VALUES ($1, 'global', 1, 0, 0, 1, 20)`,
    ["coin-id"],
  );
  const pool = createAuthenticationPool(pg);
  const now = Date.UTC(2026, 5, 3, 12);
  const store = new PostgresPlayerStore({ pool, now: () => now });
  await store.initialize();

  const challenge = await store.claimDailyChallenge("coin-id", "play-one");
  assert.equal(challenge.wallet.balance, 65);
  await assert.rejects(
    store.claimDailyChallenge("coin-id", "play-one"),
    (error) => error?.code === "REWARD_CLAIMED",
  );
  const milestone = await store.claimMilestone("coin-id", "first-win");
  assert.equal(milestone.wallet.balance, 90);
  await assert.rejects(
    store.claimMilestone("coin-id", "first-win"),
    (error) => error?.code === "REWARD_CLAIMED",
  );

  assert.equal((await store.getWallet("coin-id")).balance, 90);
  const history = await store.getCoinHistory("coin-id");
  assert.deepEqual(
    history.map(({ reason, coins }) => [reason, coins]).sort(),
    [["daily_challenge", 15], ["milestone_reward", 25]],
  );

  await store.close();
});

test("PostgresPlayerStore handles concurrent deductions and additions safely", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [
    { id: "race-id", username: "RacePlayer" },
    { id: "other-id", username: "OtherPlayer" },
  ]);
  await pg.query(
    "INSERT INTO public.coin_wallets(player_id, balance, updated_at) VALUES ($1, 100, $2)",
    ["race-id", Date.UTC(2026, 5, 4, 12)],
  );
  const pool = createAuthenticationPool(pg);
  const store = new PostgresPlayerStore({ pool, now: () => Date.UTC(2026, 5, 4, 12) });
  await store.initialize();

  const purchases = await Promise.allSettled([
    store.purchaseShopItem("race-id", "emoji-gg"),
    store.purchaseShopItem("race-id", "emoji-gg"),
  ]);
  assert.equal(purchases.every((purchase) => purchase.status === "fulfilled" || purchase.status === "rejected"), true);
  assert.equal((await store.getWallet("race-id")).balance >= 0, true);
  const inventoryCount = await pg.query(
    "SELECT COUNT(*) AS count FROM public.player_inventory WHERE player_id = $1",
    ["race-id"],
  );
  assert.equal(Number(inventoryCount.rows[0].count) <= 1, true);

  await pg.query(
    `INSERT INTO public.matches(id, game_id, finished_at, status, details_json)
     VALUES ('race-match', 'tic-tac-toe', $1, 'won', '{}')`,
    [Date.UTC(2026, 5, 4, 11)],
  );
  await pg.query(
    `INSERT INTO public.match_players(match_id, player_id, opponent_id, outcome, points)
     VALUES ('race-match', $1, 'other-id', 'win', 20)`,
    ["race-id"],
  );
  await pg.query(
    `INSERT INTO public.ranking_totals
     (player_id, scope_id, wins, losses, draws, matches, points)
     VALUES ($1, 'global', 1, 0, 0, 1, 20)`,
    ["race-id"],
  );
  await Promise.all([
    store.claimDailyChallenge("race-id", "play-one"),
    store.claimMilestone("race-id", "first-win"),
  ]);
  const raceBalance = (await store.getWallet("race-id")).balance;
  assert.equal(raceBalance >= 65 && raceBalance <= 140, true);
  const claimCount = await pg.query(
    "SELECT COUNT(*) AS count FROM public.coin_economy_transactions WHERE player_id = $1",
    ["race-id"],
  );
  assert.equal(Number(claimCount.rows[0].count) <= 3, true);

  await store.close();
});

test("PostgresPlayerStore transaction rollback and leaderboard history ordering", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [
    { id: "alice-id", username: "Alice" },
    { id: "bob-id", username: "Bob" },
  ]);
  await pg.query(
    "INSERT INTO public.coin_wallets(player_id, balance, updated_at) VALUES ($1, 20, $2), ($3, 80, $2)",
    ["alice-id", Date.UTC(2026, 5, 5, 12), "bob-id"],
  );
  const pool = createAuthenticationPool(pg);
  const store = new PostgresPlayerStore({ pool, now: () => Date.UTC(2026, 5, 5, 12) });
  await store.initialize();

  await assert.rejects(
    store.purchaseShopItem("alice-id", "avatar-arcade-ace"),
    (error) => error?.code === "INSUFFICIENT_COINS",
  );
  assert.equal((await store.getWallet("alice-id")).balance, 20);
  assert.equal(Number((await pg.query("SELECT COUNT(*) AS count FROM public.player_inventory")).rows[0].count), 0);

  const leaderboard = await store.getCoinLeaderboard({ page: 1, pageSize: 20 });
  assert.deepEqual(
    leaderboard.entries.map(({ username, coins }) => [username, Number(coins)]),
    [["Bob", 80], ["Alice", 20]],
  );
  assert.equal(leaderboard.total, 2);

  await store.close();
});

test("PostgresPlayerStore records matches once and preserves rewards and history", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [
    { id: "winner-id", username: "Winner" },
    { id: "loser-id", username: "Loser" },
  ]);
  await pg.query(
    "INSERT INTO public.coin_wallets(player_id, balance, updated_at) VALUES ($1, 0, $2), ($3, 0, $2)",
    ["winner-id", Date.UTC(2026, 6, 1, 12), "loser-id"],
  );
  const pool = createAuthenticationPool(pg);
  const store = new PostgresPlayerStore({ pool, now: () => Date.UTC(2026, 6, 1, 12) });
  await store.initialize();

  const match = {
    matchId: "match-one",
    gameId: "tic-tac-toe",
    finishedAt: Date.UTC(2026, 6, 1, 11),
    status: "won",
    details: { winner: "winner-id" },
    participants: [
      { playerId: "winner-id", outcome: "win" },
      { playerId: "loser-id", outcome: "loss" },
    ],
  };
  assert.equal(await store.recordCompletedMatch(match), true);
  assert.equal(await store.recordCompletedMatch(match), false);
  assert.equal(await store.recordCompletedMatch(match), false);

  assert.equal((await store.getWallet("winner-id")).balance, 50);
  assert.equal((await store.getWallet("loser-id")).balance, 0);
  assert.equal((await store.getCoinHistory("winner-id")).length, 1);
  assert.equal(Number((await pg.query(
    "SELECT COUNT(*) AS count FROM public.coin_transactions WHERE match_id = $1",
    ["match-one"],
  )).rows[0].count), 1);
  assert.equal(Number((await pg.query(
    "SELECT COUNT(*) AS count FROM public.ranking_history WHERE match_id = $1",
    ["match-one"],
  )).rows[0].count), 4);

  const history = await store.getRecentMatches("winner-id");
  assert.equal(history.length, 1);
  assert.equal(history[0].id, "match-one");
  assert.equal(history[0].gameId, "tic-tac-toe");
  assert.equal(history[0].opponentId, "loser-id");
  assert.equal(history[0].outcome, "win");
  assert.equal(history[0].points, 20);
  assert.deepEqual(history[0].details, { winner: "winner-id" });

  await store.close();
});

test("PostgresPlayerStore validates match outcomes, participants and player IDs", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [
    { id: "alice-id", username: "Alice" },
    { id: "bob-id", username: "Bob" },
  ]);
  const pool = createAuthenticationPool(pg);
  const store = new PostgresPlayerStore({ pool, now: () => Date.UTC(2026, 6, 2, 12) });
  await store.initialize();

  await assert.rejects(
    store.recordCompletedMatch({
      matchId: "abandoned",
      gameId: "tic-tac-toe",
      finishedAt: Date.UTC(2026, 6, 2, 11),
      status: "abandoned",
      participants: [
        { playerId: "alice-id", outcome: "win" },
        { playerId: "bob-id", outcome: "loss" },
      ],
    }),
    (error) => error?.code === "INVALID_MATCH",
  );
  await assert.rejects(
    store.recordCompletedMatch({
      matchId: "self-opponent",
      gameId: "tic-tac-toe",
      finishedAt: Date.UTC(2026, 6, 2, 11),
      status: "won",
      participants: [
        { playerId: "alice-id", outcome: "win" },
        { playerId: "alice-id", outcome: "loss" },
      ],
    }),
    (error) => error?.code === "INVALID_MATCH",
  );
  await assert.rejects(
    store.recordCompletedMatch({
      matchId: "missing-player",
      gameId: "tic-tac-toe",
      finishedAt: Date.UTC(2026, 6, 2, 11),
      status: "won",
      participants: [
        { playerId: "alice-id", outcome: "win" },
        { playerId: "missing-id", outcome: "loss" },
      ],
    }),
    (error) => error?.code === "INVALID_MATCH",
  );
  await assert.rejects(
    store.recordCompletedMatch({
      matchId: "invalid-outcome",
      gameId: "tic-tac-toe",
      finishedAt: Date.UTC(2026, 6, 2, 11),
      status: "won",
      participants: [
        { playerId: "alice-id", outcome: "loss" },
        { playerId: "bob-id", outcome: "loss" },
      ],
    }),
    (error) => error?.code === "INVALID_MATCH",
  );

  await store.close();
});

test("PostgresPlayerStore supports draw matches, ordering and pagination", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [
    { id: "alice-id", username: "Alice" },
    { id: "bob-id", username: "Bob" },
  ]);
  await pg.query(
    "INSERT INTO public.coin_wallets(player_id, balance, updated_at) VALUES ($1, 0, $2), ($3, 0, $2)",
    ["alice-id", Date.UTC(2026, 6, 3, 12), "bob-id"],
  );
  const pool = createAuthenticationPool(pg);
  const store = new PostgresPlayerStore({ pool, now: () => Date.UTC(2026, 6, 3, 12) });
  await store.initialize();

  await store.recordCompletedMatch({
    matchId: "older-match",
    gameId: "tic-tac-toe",
    finishedAt: Date.UTC(2026, 6, 3, 10),
    status: "draw",
    details: { rounds: 3 },
    participants: [
      { playerId: "alice-id", outcome: "draw" },
      { playerId: "bob-id", outcome: "draw" },
    ],
  });
  await store.recordCompletedMatch({
    matchId: "newer-match",
    gameId: "tic-tac-toe",
    finishedAt: Date.UTC(2026, 6, 3, 11),
    status: "draw",
    details: { rounds: 5 },
    participants: [
      { playerId: "alice-id", outcome: "draw" },
      { playerId: "bob-id", outcome: "draw" },
    ],
  });

  assert.equal((await store.getWallet("alice-id")).balance, 20);
  const history = await store.getRecentMatches("alice-id", 30);
  assert.deepEqual(history.map(({ id }) => id), ["newer-match", "older-match"]);
  assert.equal((await store.getRecentMatches("alice-id", 1)).length, 1);
  assert.equal((await store.getRecentMatches("missing-id", 12)).length, 0);

  await store.close();
});

test("PostgresPlayerStore concurrent duplicate match submissions award coins once", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [
    { id: "winner-id", username: "Winner" },
    { id: "loser-id", username: "Loser" },
  ]);
  await pg.query(
    "INSERT INTO public.coin_wallets(player_id, balance, updated_at) VALUES ($1, 0, $2), ($3, 0, $2)",
    ["winner-id", Date.UTC(2026, 6, 4, 12), "loser-id"],
  );
  const pool = createAuthenticationPool(pg);
  const store = new PostgresPlayerStore({ pool, now: () => Date.UTC(2026, 6, 4, 12) });
  await store.initialize();

  const match = {
    matchId: "concurrent-match",
    gameId: "chess",
    finishedAt: Date.UTC(2026, 6, 4, 11),
    status: "won",
    participants: [
      { playerId: "winner-id", outcome: "win" },
      { playerId: "loser-id", outcome: "loss" },
    ],
  };
  const results = await Promise.all([
    store.recordCompletedMatch(match),
    store.recordCompletedMatch(match),
  ]);
  assert.equal(results.filter((result) => result === true).length, 1);
  assert.equal(results.filter((result) => result === false).length, 1);
  assert.equal((await store.getWallet("winner-id")).balance, 50);
  assert.equal(Number((await pg.query(
    "SELECT COUNT(*) AS count FROM public.coin_transactions WHERE match_id = $1",
    ["concurrent-match"],
  )).rows[0].count), 1);

  await store.close();
});

test("PostgresPlayerStore last seen tracking works", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [{ id: "lastseen-id", username: "LastSeen" }]);
  const pool = createAuthenticationPool(pg);
  const now = Date.UTC(2026, 8, 1, 12);
  const store = new PostgresPlayerStore({ pool, now: () => now });
  await store.initialize();

  assert.equal(await store.getLastSeen("lastseen-id"), null);
  assert.equal(await store.getLastSeen("missing-id"), null);

  await store.updateLastSeen("lastseen-id", now);
  assert.equal(await store.getLastSeen("lastseen-id"), now);

  const later = now + 10_000;
  await store.updateLastSeen("lastseen-id", later);
  assert.equal(await store.getLastSeen("lastseen-id"), later);

  await store.close();
});

test("PostgresPlayerStore equipped items and customization work", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [{ id: "custom-id", username: "Custom" }]);
  const pool = createAuthenticationPool(pg);
  const now = Date.UTC(2026, 8, 2, 12);
  const store = new PostgresPlayerStore({ pool, now: () => now });
  await store.initialize();

  assert.deepEqual(await store.getPlayerCustomization("custom-id"), {});
  assert.deepEqual(await store.getEquippedItemsForPlayers(["custom-id"]), new Map([["custom-id", {}]]));
  assert.deepEqual(await store.decoratePlayerRows([{ id: "custom-id", username: "Custom" }]), [
    { id: "custom-id", username: "Custom", avatarUrl: null, customization: {} },
  ]);

  await pg.query(
    `INSERT INTO public.coin_wallets(player_id, balance, updated_at) VALUES ($1, 500, $2)`,
    ["custom-id", now],
  );
  await pg.query(
    `INSERT INTO public.player_inventory(player_id, item_id, purchased_at) VALUES ($1, $2, $3)`,
    ["custom-id", "avatar-arcade-ace", now],
  );

  const equipped = await store.equipShopItem("custom-id", "avatar-arcade-ace");
  assert.equal(equipped.customization["player-avatar"].id, "avatar-arcade-ace");
  assert.equal(equipped.customization["player-avatar"].name, "Arcade Ace");

  const customization = await store.getPlayerCustomization("custom-id");
  assert.equal(customization["player-avatar"].id, "avatar-arcade-ace");

  const decorated = await store.decoratePlayerRows([{ id: "custom-id", username: "Custom" }]);
  assert.equal(decorated[0].customization["player-avatar"].id, "avatar-arcade-ace");

  await store.close();
});

test("PostgresPlayerStore shop snapshot includes wallet, inventory and owned items", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [{ id: "shopper-id", username: "Shopper" }]);
  const pool = createAuthenticationPool(pg);
  const now = Date.UTC(2026, 8, 3, 12);
  const store = new PostgresPlayerStore({ pool, now: () => now });
  await store.initialize();

  await pg.query(
    `INSERT INTO public.coin_wallets(player_id, balance, updated_at) VALUES ($1, 250, $2)`,
    ["shopper-id", now],
  );
  await pg.query(
    `INSERT INTO public.player_inventory(player_id, item_id, purchased_at) VALUES ($1, $2, $3)`,
    ["shopper-id", "emoji-gg", now],
  );

  const snapshot = await store.getShopSnapshot("shopper-id");
  assert.equal(snapshot.wallet.playerId, "shopper-id");
  assert.equal(snapshot.wallet.balance, 250);
  assert.equal(snapshot.inventory.length, 1);
  assert.equal(snapshot.inventory[0].id, "emoji-gg");
  assert.equal(snapshot.inventory[0].name, "GG Spark");
  assert.equal(snapshot.inventory[0].purchasedAt, now);

  const arcadeAce = snapshot.catalog.find((item) => item.id === "avatar-arcade-ace");
  assert.equal(arcadeAce.owned, false);
  assert.equal(arcadeAce.equipped, false);

  const emojiGg = snapshot.catalog.find((item) => item.id === "emoji-gg");
  assert.equal(emojiGg.owned, true);
  assert.equal(emojiGg.equipped, false);

  assert.equal(snapshot.categories.length, 12);
  assert.equal(snapshot.dailyChallenges.length, 3);
  assert.equal(snapshot.milestones.length, 3);

  await store.close();
});

test("PostgresPlayerStore equip rejects unowned item", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [{ id: "unequip-id", username: "Unequip" }]);
  const pool = createAuthenticationPool(pg);
  const store = new PostgresPlayerStore({ pool, now: () => Date.UTC(2026, 8, 4, 12) });
  await store.initialize();

  await assert.rejects(
    store.equipShopItem("unequip-id", "avatar-arcade-ace"),
    (error) => error?.code === "ITEM_NOT_OWNED",
  );
  await assert.rejects(
    store.equipShopItem("unequip-id", "invalid-item"),
    (error) => error?.code === "ITEM_NOT_FOUND",
  );

  await store.close();
});

test("PostgresPlayerStore leaderboard returns empty and paginated results", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [
    { id: "lb-alice", username: "Alice" },
    { id: "lb-bob", username: "Bob" },
  ]);
  await pg.query(
    `INSERT INTO public.coin_wallets(player_id, balance, updated_at) VALUES ($1, 0, $2), ($3, 0, $2)`,
    ["lb-alice", Date.UTC(2026, 8, 5, 12), "lb-bob"],
  );
  const pool = createAuthenticationPool(pg);
  const store = new PostgresPlayerStore({ pool, now: () => Date.UTC(2026, 8, 5, 12) });
  await store.initialize();

  const empty = await store.getLeaderboard({ gameId: "global", period: "all-time" });
  assert.equal(empty.total, 0);
  assert.equal(empty.entries.length, 0);
  assert.equal(empty.currentPlayer, null);

  await assert.rejects(
    store.getLeaderboard({ gameId: "invalid-game", period: "all-time" }),
    (error) => error?.code === "INVALID_FILTER",
  );
  await assert.rejects(
    store.getLeaderboard({ gameId: "global", period: "invalid-period" }),
    (error) => error?.code === "INVALID_FILTER",
  );
  await assert.rejects(
    store.getLeaderboard({ friendsOnly: true }),
    (error) => error?.code === "AUTH_REQUIRED",
  );

  const page1 = await store.getLeaderboard({ page: 1, pageSize: 1 });
  assert.equal(page1.pageSize, 1);
  assert.equal(page1.entries.length, 0);

  await store.close();
});

test("PostgresPlayerStore leaderboard ranks players by points", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [
    { id: "lb-winner", username: "Winner" },
    { id: "lb-loser", username: "Loser" },
  ]);
  await pg.query(
    `INSERT INTO public.coin_wallets(player_id, balance, updated_at) VALUES ($1, 50, $2), ($3, 0, $2)`,
    ["lb-winner", Date.UTC(2026, 8, 6, 12), "lb-loser"],
  );
  await pg.query(
    `INSERT INTO public.matches(id, game_id, finished_at, status, details_json)
     VALUES ('m1', 'tic-tac-toe', $1, 'won', '{}')`,
    [Date.UTC(2026, 8, 6, 11)],
  );
  await pg.query(
    `INSERT INTO public.match_players(match_id, player_id, opponent_id, outcome, points)
     VALUES ('m1', $1, 'lb-loser', 'win', 20)`,
    ["lb-winner"],
  );
  await pg.query(
    `INSERT INTO public.match_players(match_id, player_id, opponent_id, outcome, points)
     VALUES ('m1', $1, 'lb-winner', 'loss', 0)`,
    ["lb-loser"],
  );
  await pg.query(
    `INSERT INTO public.ranking_totals
     (player_id, scope_id, wins, losses, draws, matches, points)
     VALUES ($1, 'global', 1, 0, 0, 1, 20)`,
    ["lb-winner"],
  );
  await pg.query(
    `INSERT INTO public.ranking_totals
     (player_id, scope_id, wins, losses, draws, matches, points)
     VALUES ($1, 'global', 0, 1, 0, 1, 0)`,
    ["lb-loser"],
  );
  const pool = createAuthenticationPool(pg);
  const store = new PostgresPlayerStore({ pool, now: () => Date.UTC(2026, 8, 6, 12) });
  await store.initialize();

  const board = await store.getLeaderboard({ gameId: "global", period: "all-time" });
  assert.equal(board.total, 2);
  assert.equal(board.entries[0].username, "Winner");
  assert.equal(board.entries[0].points, 20);
  assert.equal(board.entries[0].position, 1);
  assert.equal(board.entries[1].username, "Loser");
  assert.equal(board.entries[1].points, 0);
  assert.equal(board.entries[1].position, 2);

  const current = await store.getLeaderboard({
    gameId: "global",
    period: "all-time",
    viewerId: "lb-winner",
  });
  assert.equal(current.currentPlayer.position, 1);

  await store.close();
});

test("PostgresPlayerStore profile returns player data with totals and ranking", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [
    { id: "profile-id", username: "ProfilePlayer" },
    { id: "viewer-id", username: "Viewer" },
  ]);
  await pg.query(
    `INSERT INTO public.coin_wallets(player_id, balance, updated_at) VALUES ($1, 100, $2)`,
    ["profile-id", Date.UTC(2026, 8, 7, 12)],
  );
  await pg.query(
    `INSERT INTO public.matches(id, game_id, finished_at, status, details_json)
     VALUES ('p1', 'tic-tac-toe', $1, 'won', '{}')`,
    [Date.UTC(2026, 8, 7, 11)],
  );
  await pg.query(
    `INSERT INTO public.match_players(match_id, player_id, opponent_id, outcome, points)
     VALUES ('p1', $1, 'viewer-id', 'win', 20)`,
    ["profile-id"],
  );
  await pg.query(
    `INSERT INTO public.ranking_totals
     (player_id, scope_id, wins, losses, draws, matches, points)
     VALUES ($1, 'global', 1, 0, 0, 1, 20)`,
    ["profile-id"],
  );
  const pool = createAuthenticationPool(pg);
  const store = new PostgresPlayerStore({ pool, now: () => Date.UTC(2026, 8, 7, 12) });
  await store.initialize();

  const profile = await store.getProfile("profile-id", "viewer-id");
  assert.equal(profile.player.username, "ProfilePlayer");
  assert.equal(profile.player.coins, 100);
  assert.equal(profile.totals.matches, 1);
  assert.equal(profile.totals.wins, 1);
  assert.equal(profile.totals.points, 20);
  assert.equal(profile.favouriteGameId, "tic-tac-toe");
  assert.equal(profile.friendship.status, "none");

  await assert.rejects(
    store.getProfile("missing-id"),
    (error) => error?.code === "PLAYER_NOT_FOUND",
  );

  await store.close();
});

test("PostgresPlayerStore profile friendship detection works", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [
    { id: "fp-alice", username: "Alice" },
    { id: "fp-bob", username: "Bob" },
  ]);
  const pool = createAuthenticationPool(pg);
  const now = Date.UTC(2026, 8, 8, 12);
  const store = new PostgresPlayerStore({ pool, now: () => now });
  await store.initialize();

  await store.requestFriend("fp-alice", "fp-bob");
  await store.acceptFriend("fp-bob", (await pg.query(
    `SELECT id FROM public.friendships WHERE sender_id = $1 AND receiver_id = $2`,
    ["fp-alice", "fp-bob"],
  )).rows[0].id);

  const profile = await store.getProfile("fp-alice", "fp-bob");
  assert.equal(profile.friendship.status, "accepted");

  const reverse = await store.getProfile("fp-bob", "fp-alice");
  assert.equal(reverse.friendship.status, "accepted");

  await store.close();
});

test("PostgresPlayerStore concurrent shop purchases maintain non-negative balance", async () => {
  const pg = new PGlite();
  await setupAuthenticationSchema(pg);
  await addFriendTestAccounts(pg, [{ id: "concur-id", username: "Concur" }]);
  await pg.query(
    `INSERT INTO public.coin_wallets(player_id, balance, updated_at) VALUES ($1, 100, $2)`,
    ["concur-id", Date.UTC(2026, 8, 9, 12)],
  );
  const pool = createAuthenticationPool(pg);
  const store = new PostgresPlayerStore({ pool, now: () => Date.UTC(2026, 8, 9, 12) });
  await store.initialize();

  const results = await Promise.allSettled([
    store.purchaseShopItem("concur-id", "emoji-gg"),
    store.purchaseShopItem("concur-id", "emoji-wow"),
  ]);
  const fulfilled = results.filter((r) => r.status === "fulfilled").length;
  const rejected = results.filter((r) => r.status === "rejected").length;
  assert.equal(fulfilled + rejected, 2);
  const balance = (await store.getWallet("concur-id")).balance;
  assert.equal(balance >= 0, true);

  const inventoryCount = await pg.query(
    `SELECT COUNT(*) AS count FROM public.player_inventory WHERE player_id = $1`,
    ["concur-id"],
  );
  assert.equal(Number(inventoryCount.rows[0].count) <= 2, true);

  await store.close();
});

async function setupShopSchema(pg) {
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
    CREATE TABLE public.matches (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL,
      finished_at BIGINT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('won', 'draw')),
      details_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE public.match_players (
      match_id TEXT NOT NULL REFERENCES public.matches(id) ON DELETE CASCADE,
      player_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
      opponent_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
      outcome TEXT NOT NULL CHECK(outcome IN ('win', 'loss', 'draw')),
      points BIGINT NOT NULL CHECK(points IN (0, 5, 20)),
      PRIMARY KEY(match_id, player_id)
    );
    CREATE TABLE public.ranking_totals (
      player_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
      scope_id TEXT NOT NULL,
      wins BIGINT NOT NULL DEFAULT 0,
      losses BIGINT NOT NULL DEFAULT 0,
      draws BIGINT NOT NULL DEFAULT 0,
      matches BIGINT NOT NULL DEFAULT 0,
      points BIGINT NOT NULL DEFAULT 0,
      PRIMARY KEY(player_id, scope_id)
    );
    CREATE TABLE public.coin_transactions (
      id TEXT PRIMARY KEY,
      player_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
      match_id TEXT NOT NULL REFERENCES public.matches(id) ON DELETE CASCADE,
      coins BIGINT NOT NULL CHECK(coins IN (10, 50)),
      reason TEXT NOT NULL CHECK(reason IN ('match_win', 'match_draw')),
      balance_after BIGINT NOT NULL CHECK(balance_after >= 0),
      created_at BIGINT NOT NULL,
      UNIQUE(match_id, player_id)
    );
    CREATE TABLE public.coin_economy_transactions (
      id TEXT PRIMARY KEY,
      player_id TEXT NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
      item_id TEXT,
      delta BIGINT NOT NULL CHECK(delta <> 0),
      reason TEXT NOT NULL CHECK(reason IN ('shop_purchase', 'daily_challenge', 'milestone_reward')),
      source_key TEXT NOT NULL,
      balance_after BIGINT NOT NULL CHECK(balance_after >= 0),
      created_at BIGINT NOT NULL,
      UNIQUE(player_id, source_key)
    );
  `);
}
