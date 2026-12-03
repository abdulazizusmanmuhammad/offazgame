import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { Pool } from "pg";
import { AccountError } from "./playerStore.js";
import { getShopItem, SHOP_CATEGORIES, SHOP_ITEMS } from "./shopCatalog.js";
import { gameCatalog } from "./gameCatalog.js";

export const POSTGRES_RUNTIME_DATABASE_URL = "OFFAZGAME_POSTGRES_DATABASE_URL";
const SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
const DAILY_CHALLENGE_DEFINITIONS = Object.freeze([
  { id: "play-one", title: "Warm-up", description: "Complete one multiplayer match.", metric: "matches", target: 1, reward: 15 },
  { id: "win-one", title: "Daily victory", description: "Win one multiplayer match.", metric: "wins", target: 1, reward: 25 },
  { id: "play-three", title: "Game night", description: "Complete three multiplayer matches.", metric: "matches", target: 3, reward: 40 },
]);
const MILESTONE_DEFINITIONS = Object.freeze([
  { id: "first-win", title: "First victory", description: "Record your first ranked win.", metric: "wins", target: 1, reward: 25 },
  { id: "ten-matches", title: "Regular player", description: "Complete ten ranked matches.", metric: "matches", target: 10, reward: 50 },
  { id: "twenty-five-wins", title: "Arena legend", description: "Win twenty-five ranked matches.", metric: "wins", target: 25, reward: 150 },
]);

export class PostgresRuntimeError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = "PostgresRuntimeError";
    this.code = code;
  }
}

function positiveInteger(value, name, fallback, { allowZero = false } = {}) {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < (allowZero ? 0 : 1)) {
    throw new PostgresRuntimeError(
      "POSTGRES_CONFIG_INVALID",
      `${name} must be a ${allowZero ? "non-negative" : "positive"} integer.`,
    );
  }
  return parsed;
}

function firstPoolError(error) {
  if (!error) return "unknown";
  if (typeof error.code === "string") return error.code;
  if (typeof error.message === "string") return "connection failed";
  return "unknown";
}

function normalizeCredentials(username, password) {
  if (typeof username !== "string" || !/^[a-zA-Z0-9_]{3,20}$/.test(username.trim())) {
    throw new AccountError("INVALID_USERNAME", "Usernames must be 3–20 letters, numbers, or underscores.");
  }
  if (typeof password !== "string" || password.length < 10 || password.length > 128) {
    throw new AccountError("INVALID_PASSWORD", "Passwords must be 10–128 characters long.");
  }
  return { username: username.trim(), usernameKey: username.trim().toLocaleLowerCase("en-US") };
}

function tokenHash(token) {
  return createHash("sha256").update(token).digest("hex");
}

function safeBigIntNumber(value, fieldName) {
  if (value === null || value === undefined) return value;
  const number = typeof value === "bigint" ? Number(value) : Number(value);
  if (!Number.isSafeInteger(number)) {
    throw new PostgresRuntimeError(
      "POSTGRES_BIGINT_OUT_OF_RANGE",
      `The PostgreSQL ${fieldName} value is outside the supported JavaScript integer range.`,
    );
  }
  return number;
}

function publicPlayer(player) {
  if (!player) return null;
  return {
    id: player.id,
    username: player.username,
    avatarUrl: player.avatar_url ?? null,
    coins: safeBigIntNumber(player.coins ?? player.balance, "coin balance"),
    createdAt: safeBigIntNumber(player.created_at, "created_at"),
  };
}

function utcDateKey(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

export function readPostgresRuntimeConfig(environment = process.env) {
  const value = environment[POSTGRES_RUNTIME_DATABASE_URL];
  if (typeof value !== "string" || value.trim() === "") {
    throw new PostgresRuntimeError(
      "POSTGRES_DATABASE_URL_REQUIRED",
      `Set ${POSTGRES_RUNTIME_DATABASE_URL} explicitly before using the PostgreSQL runtime store.`,
    );
  }

  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw new PostgresRuntimeError("POSTGRES_DATABASE_URL_INVALID", "The PostgreSQL runtime database URL is invalid.");
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname) {
    throw new PostgresRuntimeError("POSTGRES_DATABASE_URL_INVALID", "The PostgreSQL runtime database URL must use PostgreSQL.");
  }

  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const isLoopback = host === "localhost" || host === "127.0.0.1" || host === "::1";
  const sslParameters = [...url.searchParams.entries()]
    .filter(([name]) => name.toLowerCase().startsWith("ssl") || name.toLowerCase() === "uselibpqcompat");
  const sslModes = sslParameters.filter(([name]) => name.toLowerCase() === "sslmode");
  const sslMode = sslModes[0]?.[1].toLowerCase();

  if (sslParameters.some(([name]) => name.toLowerCase() !== "sslmode")
    || sslModes.length > 1
    || (!isLoopback && sslMode !== undefined && sslMode !== "verify-full")
    || (isLoopback && sslMode !== undefined && sslMode !== "disable" && sslMode !== "verify-full")) {
    throw new PostgresRuntimeError(
      "POSTGRES_TLS_CONFIG_INVALID",
      "PostgreSQL runtime TLS settings are invalid.",
    );
  }

  for (const [name] of sslModes) url.searchParams.delete(name);

  return {
    connectionString: url.toString(),
    ssl: !isLoopback || sslMode === "verify-full" ? { rejectUnauthorized: true } : false,
    max: positiveInteger(environment.POSTGRES_POOL_MAX, "POSTGRES_POOL_MAX", 10),
    idleTimeoutMillis: positiveInteger(environment.POSTGRES_IDLE_TIMEOUT_MS, "POSTGRES_IDLE_TIMEOUT_MS", 30_000),
    connectionTimeoutMillis: positiveInteger(environment.POSTGRES_CONNECTION_TIMEOUT_MS, "POSTGRES_CONNECTION_TIMEOUT_MS", 10_000),
    statement_timeout: positiveInteger(environment.POSTGRES_STATEMENT_TIMEOUT_MS, "POSTGRES_STATEMENT_TIMEOUT_MS", 30_000),
  };
}

function utcPeriodStart(period, now) {
  const date = new Date(now);
  if (period === "weekly") {
    const mondayOffset = (date.getUTCDay() + 6) % 7;
    date.setUTCDate(date.getUTCDate() - mondayOffset);
    date.setUTCHours(0, 0, 0, 0);
  } else if (period === "monthly") {
    date.setUTCDate(1);
    date.setUTCHours(0, 0, 0, 0);
  }
  return period === "all-time" ? null : date.getTime();
}

export function createPostgresPool(config, PoolImpl = Pool) {
  if (!config || typeof config.connectionString !== "string") {
    throw new PostgresRuntimeError("POSTGRES_CONFIG_INVALID", "A validated PostgreSQL runtime configuration is required.");
  }
  return new PoolImpl({
    connectionString: config.connectionString,
    ssl: config.ssl,
    max: config.max,
    idleTimeoutMillis: config.idleTimeoutMillis,
    connectionTimeoutMillis: config.connectionTimeoutMillis,
    statement_timeout: config.statement_timeout,
    application_name: "offazgame-runtime",
  });
}

export const POSTGRES_PLAYER_STORE_METHODS = Object.freeze([
  "createAccount",
  "login",
  "issueSession",
  "getAccountForToken",
  "logout",
  "recordCompletedMatch",
  "getLeaderboard",
  "getFriendIds",
  "getRelatedPlayerIds",
  "areFriends",
  "updateLastSeen",
  "getLastSeen",
  "searchPlayers",
  "getWallet",
  "getEquippedItemsForPlayers",
  "getPlayerCustomization",
  "decoratePlayerRows",
  "getShopSnapshot",
  "purchaseShopItem",
  "equipShopItem",
  "ownsShopItem",
  "getDailyChallenges",
  "claimDailyChallenge",
  "getMilestones",
  "claimMilestone",
  "getCoinHistory",
  "getCoinLeaderboard",
  "getFriends",
  "requestFriend",
  "acceptFriend",
  "cancelFriendRequest",
  "declineFriendRequest",
  "removeFriend",
  "getRecentMatches",
  "getProfile",
]);

export class PostgresPlayerStore {
  constructor({
    pool = null,
    config = null,
    PoolImpl = Pool,
    now = Date.now,
    onPoolError = null,
  } = {}) {
    this.now = now;
    this.pool = pool ?? createPostgresPool(config ?? readPostgresRuntimeConfig(), PoolImpl);
    this.lifecycle = "new";
    this.initialized = false;
    this.closePromise = null;
    this.lastPoolError = null;
    this.onPoolError = typeof onPoolError === "function" ? onPoolError : null;
    this.poolErrorHandler = (error) => {
      this.lastPoolError = error;
      this.onPoolError?.(error);
    };
    if (typeof this.pool.on === "function") this.pool.on("error", this.poolErrorHandler);
  }

  async initialize() {
    if (this.lifecycle === "ready") return;
    if (this.lifecycle === "closing") {
      throw new PostgresRuntimeError(
        "POSTGRES_STORE_CLOSING",
        "The PostgreSQL PlayerStore is closing and cannot be initialized.",
      );
    }
    if (this.lifecycle === "closed") {
      throw new PostgresRuntimeError(
        "POSTGRES_STORE_CLOSED",
        "The PostgreSQL PlayerStore is closed and cannot be initialized.",
      );
    }
    let result;
    try {
      result = await this.pool.query("SELECT 1");
    } catch (error) {
      throw new PostgresRuntimeError(
        "POSTGRES_INITIALIZATION_FAILED",
        "The PostgreSQL runtime connection could not be initialized.",
        { cause: error },
      );
    }
    if (this.lifecycle === "closing") {
      throw new PostgresRuntimeError(
        "POSTGRES_STORE_CLOSING",
        "The PostgreSQL PlayerStore is closing and cannot be initialized.",
      );
    }
    if (this.lifecycle === "closed") {
      throw new PostgresRuntimeError(
        "POSTGRES_STORE_CLOSED",
        "The PostgreSQL PlayerStore is closed and cannot be initialized.",
      );
    }
    this.lifecycle = "ready";
    this.initialized = true;
    return result;
  }

  async close() {
    if (this.lifecycle === "closed") return;
    if (this.closePromise) return this.closePromise;

    const previousLifecycle = this.lifecycle;
    this.lifecycle = "closing";
    this.closePromise = (async () => {
      if (typeof this.pool.end !== "function") {
        this.lifecycle = previousLifecycle;
        this.closePromise = null;
        throw new PostgresRuntimeError("POSTGRES_POOL_INVALID", "The PostgreSQL pool cannot be shut down cleanly.");
      }
      try {
        await this.pool.end();
      } catch (error) {
        this.lifecycle = previousLifecycle;
        this.closePromise = null;
        if (typeof this.pool.removeListener === "function") {
          this.pool.removeListener("error", this.poolErrorHandler);
        }
        if (typeof this.pool.on === "function") {
          this.pool.on("error", this.poolErrorHandler);
        }
        throw new PostgresRuntimeError(
          "POSTGRES_POOL_SHUTDOWN_FAILED",
          "The PostgreSQL pool could not be shut down cleanly.",
          { cause: error },
        );
      }
      if (typeof this.pool.removeListener === "function") {
        this.pool.removeListener("error", this.poolErrorHandler);
      }
      this.initialized = false;
      this.lifecycle = "closed";
      this.closePromise = null;
    })();
    return this.closePromise;
  }

  async withTransaction(callback) {
    if (typeof this.pool.connect === "function") {
      const client = await this.pool.connect();
      try {
        await client.query("BEGIN");
        try {
          const result = await callback(client);
          await client.query("COMMIT");
          return result;
        } catch (error) {
          try {
            await client.query("ROLLBACK");
          } catch {
            // Preserve the original application or database error.
          }
          throw error;
        }
      } finally {
        client.release();
      }
    }

    await this.pool.query("BEGIN");
    try {
      const result = await callback(this.pool);
      await this.pool.query("COMMIT");
      return result;
    } catch (error) {
      try {
        await this.pool.query("ROLLBACK");
      } catch {
        // Preserve the original application or database error.
      }
      throw error;
    }
  }

  async getPlayerCustomizationInternal(playerId, client) {
    const result = await client.query(
      "SELECT item_id AS \"itemId\" FROM public.player_equipped_items WHERE player_id = $1",
      [playerId],
    );
    const customization = {};
    for (const row of result.rows ?? []) {
      const item = getShopItem(row.itemId);
      if (item) customization[item.category] = item;
    }
    return customization;
  }

  async issueSessionInternal(playerId, client) {
    const token = randomBytes(32).toString("base64url");
    const now = safeBigIntNumber(this.now(), "created_at");
    await client.query(
      `INSERT INTO public.sessions(token_hash, player_id, expires_at, created_at)
       VALUES ($1, $2, $3, $4)`,
      [tokenHash(token), playerId, now + SESSION_LIFETIME_MS, now],
    );
    await client.query(
      `INSERT INTO public.coin_wallets(player_id, balance, updated_at)
       VALUES ($1, 0, $2)
       ON CONFLICT (player_id) DO NOTHING`,
      [playerId, now],
    );
    const playerResult = await client.query(
      `SELECT p.id, p.username, p.avatar_url, p.created_at,
              COALESCE(w.balance, 0) AS coins
       FROM public.players p
       LEFT JOIN public.coin_wallets w ON w.player_id = p.id
       WHERE p.id = $1`,
      [playerId],
    );
    const player = playerResult.rows[0];
    if (!player) {
      throw new AccountError("PLAYER_NOT_FOUND", "That player could not be found.");
    }
    return {
      token,
      player: {
        ...publicPlayer(player),
        customization: await this.getPlayerCustomizationInternal(playerId, client),
      },
    };
  }

  async createAccount({ username, password } = {}) {
    const credentials = normalizeCredentials(username, password);
    const id = randomUUID();
    const salt = randomBytes(16).toString("hex");
    const passwordHash = scryptSync(password, salt, 64).toString("hex");
    const createdAt = safeBigIntNumber(this.now(), "created_at");

    return this.withTransaction(async (client) => {
      try {
        await client.query(
          `INSERT INTO public.players
           (id, username, username_key, password_salt, password_hash, created_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [id, credentials.username, credentials.usernameKey, salt, passwordHash, createdAt],
        );
      } catch (error) {
        if (error?.code === "23505") {
          throw new AccountError("USERNAME_TAKEN", "That username is already registered.");
        }
        throw error;
      }
      return this.issueSessionInternal(id, client);
    });
  }

  async login({ username, password } = {}) {
    if (typeof username !== "string" || typeof password !== "string" || password.length > 128) {
      throw new AccountError("INVALID_CREDENTIALS", "Username or password is incorrect.");
    }
    return this.withTransaction(async (client) => {
      const playerResult = await client.query(
        `SELECT id, username_key, password_salt, password_hash
         FROM public.players
         WHERE username_key = $1`,
        [username.trim().toLocaleLowerCase("en-US")],
      );
      const player = playerResult.rows[0];
      const candidate = scryptSync(password, player?.password_salt ?? "offazgame-invalid", 64);
      const saved = Buffer.from(player?.password_hash ?? Buffer.alloc(64).toString("hex"), "hex");
      if (!player || saved.length !== candidate.length || !timingSafeEqual(saved, candidate)) {
        throw new AccountError("INVALID_CREDENTIALS", "Username or password is incorrect.");
      }
      return this.issueSessionInternal(player.id, client);
    });
  }

  async issueSession(playerId) {
    return this.withTransaction((client) => this.issueSessionInternal(playerId, client));
  }

  async getAccountForToken(token) {
    if (typeof token !== "string" || token.length < 32 || token.length > 128) return null;
    const result = await this.pool.query(
      `SELECT p.id, p.username, p.avatar_url, p.created_at,
              COALESCE(w.balance, 0) AS coins
       FROM public.sessions s
       JOIN public.players p ON p.id = s.player_id
       LEFT JOIN public.coin_wallets w ON w.player_id = p.id
       WHERE s.token_hash = $1 AND s.expires_at > $2`,
      [tokenHash(token), safeBigIntNumber(this.now(), "expires_at")],
    );
    const player = result.rows[0];
    if (!player) return null;
    return {
      ...publicPlayer(player),
      customization: await this.getPlayerCustomizationInternal(player.id, this.pool),
    };
  }

  async logout(token) {
    if (typeof token === "string" && token.length <= 128) {
      await this.pool.query(
        "DELETE FROM public.sessions WHERE token_hash = $1",
        [tokenHash(token)],
      );
    }
  }

  async getFriendIds(playerId) {
    const result = await this.pool.query(
      `SELECT CASE
         WHEN player_low_id = $1 THEN player_high_id
         ELSE player_low_id
       END AS friend_id
       FROM public.friendships
       WHERE (player_low_id = $1 OR player_high_id = $1)
         AND status = 'accepted'`,
      [playerId],
    );
    return result.rows.map((row) => row.friend_id);
  }

  async getRelatedPlayerIds(playerId) {
    const result = await this.pool.query(
      `SELECT CASE
         WHEN player_low_id = $1 THEN player_high_id
         ELSE player_low_id
       END AS player_id
       FROM public.friendships
       WHERE (player_low_id = $1 OR player_high_id = $1)
         AND status IN ('pending', 'accepted')`,
      [playerId],
    );
    return result.rows.map((row) => row.player_id);
  }

  async areFriends(playerId, otherPlayerId) {
    const result = await this.pool.query(
      `SELECT 1
       FROM public.friendships
       WHERE status = 'accepted'
         AND ((player_low_id = $1 AND player_high_id = $2)
           OR (player_low_id = $2 AND player_high_id = $1))`,
      [playerId, otherPlayerId],
    );
    return result.rows.length > 0;
  }

  async decoratePlayerRowsInternal(players) {
    if (!players.length) return [];
    const ids = [...new Set(players.map((player) => player.id).filter(Boolean))];
    const customizationById = new Map(ids.map((id) => [id, {}]));
    if (ids.length > 0) {
      const placeholders = ids.map((_, index) => `$${index + 1}`).join(", ");
      const result = await this.pool.query(
        `SELECT player_id AS "playerId", item_id AS "itemId"
         FROM public.player_equipped_items
         WHERE player_id IN (${placeholders})`,
        ids,
      );
      for (const row of result.rows ?? []) {
        const item = getShopItem(row.itemId);
        if (item) customizationById.get(row.playerId)[item.category] = item;
      }
    }
    return players.map((player) => {
      const { avatar_url: avatarUrlFromDb, ...rest } = player;
      return {
        ...rest,
        avatarUrl: player.avatarUrl ?? avatarUrlFromDb ?? null,
        customization: customizationById.get(player.id) ?? {},
      };
    });
  }

  async searchPlayers(playerId, query, limit = 20) {
    if (typeof query !== "string") throw new AccountError("INVALID_SEARCH", "Enter a username to search.");
    const safeQuery = query.trim().slice(0, 40);
    if (safeQuery.length < 2) return [];
    const escaped = safeQuery.replace(/[\\%_]/g, "\\$&");
    const safeLimit = Math.min(50, Math.max(1, limit));
    const result = await this.pool.query(
      `SELECT p.id, p.username, p.avatar_url, f.id AS "requestId",
              p.last_seen_at AS "lastSeenAt",
              CASE
                WHEN f.status = 'accepted' THEN 'accepted'
                WHEN f.status = 'pending' AND f.sender_id = $1 THEN 'outgoing'
                WHEN f.status = 'pending' THEN 'incoming'
                ELSE 'none'
              END AS friendship
       FROM public.players p
       LEFT JOIN public.friendships f
         ON f.player_low_id = CASE
              WHEN p.id < $1 THEN p.id ELSE $1
            END
         AND f.player_high_id = CASE
              WHEN p.id < $1 THEN $1 ELSE p.id
            END
         AND f.status IN ('pending', 'accepted')
       WHERE p.id <> $1
         AND p.username ILIKE $2 ESCAPE '\\'
       ORDER BY lower(p.username) ASC, p.username ASC, p.id ASC
       LIMIT $3`,
      [playerId, `%${escaped}%`, safeLimit],
    );
    const lastSeenSafe = result.rows.map((row) => ({
      ...row,
      lastSeenAt: row.lastSeenAt === null || row.lastSeenAt === undefined
        ? null
        : safeBigIntNumber(row.lastSeenAt, "last_seen_at"),
    }));
    return this.decoratePlayerRowsInternal(lastSeenSafe);
  }

  async getFriends(playerId) {
    const [friendsResult, incomingResult, outgoingResult] = await Promise.all([
      this.pool.query(
        `SELECT f.id AS "friendshipId", p.id, p.username, p.avatar_url,
                p.last_seen_at AS "lastSeenAt", f.accepted_at AS "acceptedAt"
         FROM public.friendships f
         JOIN public.players p
           ON p.id = CASE
                WHEN f.player_low_id = $1 THEN f.player_high_id
                ELSE f.player_low_id
              END
         WHERE (f.player_low_id = $1 OR f.player_high_id = $1)
           AND f.status = 'accepted'
         ORDER BY lower(p.username) ASC, p.username ASC, p.id ASC`,
        [playerId],
      ),
      this.pool.query(
        `SELECT f.id AS "requestId", p.id AS "playerId", p.username, p.avatar_url,
                p.last_seen_at AS "lastSeenAt", f.created_at AS "createdAt"
         FROM public.friendships f
         JOIN public.players p ON p.id = f.sender_id
         WHERE f.receiver_id = $1 AND f.status = 'pending'
         ORDER BY f.created_at DESC, f.id DESC`,
        [playerId],
      ),
      this.pool.query(
        `SELECT f.id AS "requestId", p.id AS "playerId", p.username, p.avatar_url,
                p.last_seen_at AS "lastSeenAt", f.created_at AS "createdAt"
         FROM public.friendships f
         JOIN public.players p
           ON p.id = CASE
                WHEN f.player_low_id = $1 THEN f.player_high_id
                ELSE f.player_low_id
              END
         WHERE (f.player_low_id = $1 OR f.player_high_id = $1)
           AND f.status = 'pending'
           AND f.sender_id = $1
         ORDER BY f.created_at DESC, f.id DESC`,
        [playerId],
      ),
    ]);

    const normalizeRows = (rows) => rows.map((row) => ({
      ...row,
      acceptedAt: row.acceptedAt === null || row.acceptedAt === undefined
        ? null
        : safeBigIntNumber(row.acceptedAt, "accepted_at"),
      createdAt: row.createdAt === null || row.createdAt === undefined
        ? null
        : safeBigIntNumber(row.createdAt, "created_at"),
      lastSeenAt: row.lastSeenAt === null || row.lastSeenAt === undefined
        ? null
        : safeBigIntNumber(row.lastSeenAt, "last_seen_at"),
    }));

    const friends = normalizeRows(friendsResult.rows);
    const incoming = normalizeRows(incomingResult.rows).map((row) => ({ ...row, id: row.playerId }));
    const outgoing = normalizeRows(outgoingResult.rows).map((row) => ({ ...row, id: row.playerId }));

    return {
      friends: await this.decoratePlayerRowsInternal(friends),
      incoming: await this.decoratePlayerRowsInternal(incoming),
      outgoing: await this.decoratePlayerRowsInternal(outgoing),
    };
  }

  async requestFriend(playerId, targetId) {
    if (typeof targetId !== "string" || targetId === playerId) {
      throw new AccountError("INVALID_FRIEND", "Choose another registered player.");
    }

    return this.withTransaction(async (client) => {
      const requesting = await client.query(
        "SELECT 1 FROM public.players WHERE id = $1",
        [playerId],
      );
      if (!requesting.rows.length) {
        throw new AccountError("PLAYER_NOT_FOUND", "That player could not be found.");
      }
      const receiving = await client.query(
        "SELECT 1 FROM public.players WHERE id = $1",
        [targetId],
      );
      if (!receiving.rows.length) {
        throw new AccountError("PLAYER_NOT_FOUND", "That player could not be found.");
      }

      const low = playerId < targetId ? playerId : targetId;
      const high = playerId < targetId ? targetId : playerId;
      let created = false;
      let existing = await client.query(
        `SELECT id, sender_id, receiver_id, status
         FROM public.friendships
         WHERE player_low_id = $1 AND player_high_id = $2
         FOR UPDATE`,
        [low, high],
      );
      let row = existing.rows[0];

      if (!row) {
        try {
          row = (await client.query(
            `INSERT INTO public.friendships
             (id, player_low_id, player_high_id, sender_id, receiver_id,
              status, created_at, updated_at, accepted_at)
             VALUES ($1, $2, $3, $4, $5, 'pending', $6, $6, NULL)
             ON CONFLICT (player_low_id, player_high_id) DO NOTHING
             RETURNING id, sender_id, receiver_id, status`,
            [randomUUID(), low, high, playerId, targetId, safeBigIntNumber(this.now(), "created_at")],
          )).rows[0];
        } catch (error) {
          if (error?.code === "23505") row = null;
          else throw error;
        }
        if (row) created = true;
        if (!row) {
          existing = await client.query(
            `SELECT id, sender_id, receiver_id, status
             FROM public.friendships
             WHERE player_low_id = $1 AND player_high_id = $2
             FOR UPDATE`,
            [low, high],
          );
          row = existing.rows[0];
        }
      }

      if (!row) {
        throw new AccountError("PLAYER_NOT_FOUND", "That player could not be found.");
      }
      if (row.status === "accepted") {
        return { status: "accepted", friendshipId: row.id, created: false };
      }
      if (row.status === "pending") {
        if (row.sender_id !== playerId) {
          const now = safeBigIntNumber(this.now(), "updated_at");
          await client.query(
            `UPDATE public.friendships
             SET status = 'accepted', accepted_at = $1, updated_at = $1
             WHERE id = $2`,
            [now, row.id],
          );
          return { status: "accepted", friendshipId: row.id, created: false };
        }
        return { status: "pending", friendshipId: row.id, created };
      }

      const now = safeBigIntNumber(this.now(), "updated_at");
      await client.query(
        `UPDATE public.friendships
         SET sender_id = $1, receiver_id = $2, status = 'pending',
             created_at = $3, updated_at = $3, accepted_at = NULL
         WHERE id = $4`,
        [playerId, targetId, now, row.id],
      );
      return { status: "pending", friendshipId: row.id, created: true };
    });
  }

  async acceptFriend(playerId, requestId) {
    return this.withTransaction(async (client) => {
      const request = await client.query(
        `SELECT id, sender_id
         FROM public.friendships
         WHERE id = $1 AND receiver_id = $2 AND status = 'pending'
         FOR UPDATE`,
        [requestId, playerId],
      );
      if (!request.rows.length) {
        throw new AccountError("REQUEST_NOT_FOUND", "That friend request is no longer available.");
      }
      const acceptedAt = safeBigIntNumber(this.now(), "accepted_at");
      await client.query(
        `UPDATE public.friendships
         SET status = 'accepted', accepted_at = $1, updated_at = $1
         WHERE id = $2`,
        [acceptedAt, request.rows[0].id],
      );
      return {
        status: "accepted",
        friendshipId: request.rows[0].id,
        playerId: request.rows[0].sender_id,
      };
    });
  }

  async cancelFriendRequest(playerId, requestId) {
    return this.withTransaction(async (client) => {
      const request = await client.query(
        `SELECT id, receiver_id
         FROM public.friendships
         WHERE id = $1 AND sender_id = $2 AND status = 'pending'
         FOR UPDATE`,
        [requestId, playerId],
      );
      if (!request.rows.length) {
        throw new AccountError("REQUEST_NOT_FOUND", "That sent request is no longer available.");
      }
      await client.query(
        `UPDATE public.friendships
         SET status = 'cancelled', updated_at = $1
         WHERE id = $2`,
        [safeBigIntNumber(this.now(), "updated_at"), request.rows[0].id],
      );
      return {
        status: "cancelled",
        friendshipId: request.rows[0].id,
        playerId: request.rows[0].receiver_id,
      };
    });
  }

  async declineFriendRequest(playerId, requestId) {
    return this.withTransaction(async (client) => {
      const request = await client.query(
        `SELECT id, sender_id
         FROM public.friendships
         WHERE id = $1 AND receiver_id = $2 AND status = 'pending'
         FOR UPDATE`,
        [requestId, playerId],
      );
      if (!request.rows.length) {
        throw new AccountError("REQUEST_NOT_FOUND", "That incoming request is no longer available.");
      }
      await client.query(
        `UPDATE public.friendships
         SET status = 'declined', updated_at = $1
         WHERE id = $2`,
        [safeBigIntNumber(this.now(), "updated_at"), request.rows[0].id],
      );
      return {
        status: "declined",
        friendshipId: request.rows[0].id,
        playerId: request.rows[0].sender_id,
      };
    });
  }

  async removeFriend(playerId, friendshipId) {
    return this.withTransaction(async (client) => {
      const relation = await client.query(
        `SELECT player_low_id, player_high_id
         FROM public.friendships
         WHERE id = $1
           AND status = 'accepted'
           AND (player_low_id = $2 OR player_high_id = $2)
         FOR UPDATE`,
        [friendshipId, playerId],
      );
      if (!relation.rows.length) {
        throw new AccountError("FRIEND_NOT_FOUND", "That friend connection could not be found.");
      }
      const result = await client.query(
        `UPDATE public.friendships
         SET status = 'removed', updated_at = $1
         WHERE id = $2
           AND status = 'accepted'
           AND (player_low_id = $3 OR player_high_id = $3)
         RETURNING id`,
        [safeBigIntNumber(this.now(), "updated_at"), friendshipId, playerId],
      );
      if (!result.rows.length) {
        throw new AccountError("FRIEND_NOT_FOUND", "That friend connection could not be found.");
      }
      const relationRow = relation.rows[0];
      return {
        removed: true,
        friendshipId,
        playerId: relationRow.player_low_id === playerId
          ? relationRow.player_high_id
          : relationRow.player_low_id,
      };
    });
  }

  async getWallet(playerId) {
    const result = await this.pool.query(
      `SELECT COALESCE(w.balance, 0) AS balance
       FROM public.players p
       LEFT JOIN public.coin_wallets w ON w.player_id = p.id
       WHERE p.id = $1`,
      [playerId],
    );
    if (!result.rows.length) {
      throw new AccountError("PLAYER_NOT_FOUND", "That player could not be found.");
    }
    return {
      playerId,
      balance: safeBigIntNumber(result.rows[0].balance, "coin balance"),
    };
  }

  async purchaseShopItem(playerId, itemId) {
    const item = getShopItem(itemId);
    if (!item) throw new AccountError("ITEM_NOT_FOUND", "That shop item is unavailable.");
    const purchasedAt = safeBigIntNumber(this.now(), "purchased_at");

    return this.withTransaction(async (client) => {
      const wallet = await client.query(
        `SELECT balance
         FROM public.coin_wallets
         WHERE player_id = $1
         FOR UPDATE`,
        [playerId],
      );
      if (!wallet.rows.length) {
        throw new AccountError("PLAYER_NOT_FOUND", "That player could not be found.");
      }

      const owned = await client.query(
        "SELECT 1 FROM public.player_inventory WHERE player_id = $1 AND item_id = $2",
        [playerId, item.id],
      );
      if (owned.rows.length) {
        throw new AccountError("ITEM_OWNED", "You already own this item.");
      }

      const balance = safeBigIntNumber(wallet.rows[0].balance, "coin balance");
      if (balance < item.price) {
        throw new AccountError("INSUFFICIENT_COINS", "You do not have enough coins for this item.");
      }

      await client.query(
        "INSERT INTO public.player_inventory(player_id, item_id, purchased_at) VALUES ($1, $2, $3)",
        [playerId, item.id, purchasedAt],
      );
      const deducted = await client.query(
        `UPDATE public.coin_wallets
         SET balance = balance - $1, updated_at = $2
         WHERE player_id = $3 AND balance >= $1
         RETURNING balance`,
        [item.price, purchasedAt, playerId],
      );
      if (!deducted.rows.length) {
        throw new AccountError("INSUFFICIENT_COINS", "You do not have enough coins for this item.");
      }
      const balanceAfter = safeBigIntNumber(deducted.rows[0].balance, "coin balance");
      await client.query(
        `INSERT INTO public.coin_economy_transactions
         (id, player_id, item_id, delta, reason, source_key, balance_after, created_at)
         VALUES ($1, $2, $3, $4, 'shop_purchase', $5, $6, $7)`,
        [randomUUID(), playerId, item.id, -item.price, `purchase:${item.id}`, balanceAfter, purchasedAt],
      );
      return {
        wallet: { playerId, balance: balanceAfter },
        item,
      };
    });
  }

  async ownsShopItem(playerId, itemId) {
    if (!getShopItem(itemId)) return false;
    const result = await this.pool.query(
      "SELECT 1 FROM public.player_inventory WHERE player_id = $1 AND item_id = $2",
      [playerId, itemId],
    );
    return result.rows.length > 0;
  }

  async getCoinHistory(playerId, limit = 50) {
    const result = await this.pool.query(
      `SELECT * FROM (
         SELECT ct.id, ct.player_id AS "playerId", ct.match_id AS "matchId", ct.coins,
                ct.reason, ct.created_at AS "createdAt", ct.balance_after AS "balanceAfter",
                m.game_id AS "gameId", opponent.id AS "opponentId",
                opponent.username AS "opponentUsername", NULL AS "itemId"
         FROM public.coin_transactions ct
         JOIN public.matches m ON m.id = ct.match_id
         JOIN public.match_players mine
           ON mine.match_id = ct.match_id AND mine.player_id = ct.player_id
         JOIN public.players opponent ON opponent.id = mine.opponent_id
         WHERE ct.player_id = $1
         UNION ALL
         SELECT et.id, et.player_id AS "playerId", NULL AS "matchId", et.delta AS coins,
                et.reason, et.created_at AS "createdAt", et.balance_after AS "balanceAfter",
                NULL AS "gameId", NULL AS "opponentId", NULL AS "opponentUsername",
                et.item_id AS "itemId"
         FROM public.coin_economy_transactions et
         WHERE et.player_id = $1
       ) history
       ORDER BY "createdAt" DESC, id DESC
       LIMIT $2`,
      [playerId, Math.min(100, Math.max(1, Number.isInteger(limit) ? limit : 50))],
    );
    return result.rows.map((row) => ({
      ...row,
      coins: safeBigIntNumber(row.coins, "coins"),
      createdAt: safeBigIntNumber(row.createdAt, "created_at"),
      balanceAfter: safeBigIntNumber(row.balanceAfter, "balance_after"),
      itemName: getShopItem(row.itemId)?.name ?? null,
    }));
  }

  async getCoinLeaderboard({ viewerId = null, search = "", page = 1, pageSize = 20 } = {}) {
    const safePage = Number.isInteger(page) ? Math.min(1_000_000, Math.max(1, page)) : 1;
    const safePageSize = Number.isInteger(pageSize) ? Math.min(50, Math.max(1, pageSize)) : 20;
    const safeSearch = typeof search === "string" ? search.trim().slice(0, 40) : "";
    const searchPattern = safeSearch.replace(/[\\%_]/g, "\\$&");
    const ranked = `WITH ranked AS (
      SELECT p.id, p.username, p.avatar_url, COALESCE(w.balance, 0) AS coins,
        ROW_NUMBER() OVER (
          ORDER BY COALESCE(w.balance, 0) DESC,
                   lower(p.username) ASC,
                   p.username ASC,
                   p.id ASC
        ) AS position
      FROM public.players p
      LEFT JOIN public.coin_wallets w ON w.player_id = p.id
    )`;
    const searchParams = safeSearch ? [`%${searchPattern}%`] : [];
    const searchClause = safeSearch ? "WHERE username ILIKE $1 ESCAPE '\\'" : "";

    const entriesResult = await this.pool.query(
      `${ranked}
       SELECT *, COUNT(*) OVER() AS total
       FROM ranked
       ${searchClause}
       ORDER BY position
       LIMIT ${safePageSize} OFFSET ${(safePage - 1) * safePageSize}`,
      searchParams,
    );
    let total = entriesResult.rows[0]?.total;
    if (total === undefined) {
      const countResult = await this.pool.query(
        `${ranked} SELECT COUNT(*) AS total FROM ranked ${searchClause}`,
        searchParams,
      );
      total = countResult.rows[0].total;
    }

    let currentPlayer = null;
    if (viewerId) {
      const currentResult = await this.pool.query(
        `${ranked} SELECT * FROM ranked WHERE id = $1`,
        [viewerId],
      );
      currentPlayer = currentResult.rows[0] ?? null;
    }
    const entries = await this.decoratePlayerRowsInternal(
      entriesResult.rows.map((row) => {
        const { total: _total, ...entry } = row;
        return {
          ...entry,
          coins: safeBigIntNumber(entry.coins, "coin balance"),
        };
      }),
    );
    let currentPlayerDecorated = null;
    if (currentPlayer) {
      currentPlayer = {
        ...currentPlayer,
        coins: safeBigIntNumber(currentPlayer.coins, "coin balance"),
      };
      [currentPlayerDecorated] = await this.decoratePlayerRowsInternal([currentPlayer]);
    }
    return {
      page: safePage,
      pageSize: safePageSize,
      total: safeBigIntNumber(total, "total"),
      entries,
      currentPlayer: currentPlayerDecorated,
    };
  }

  async getDailyChallenges(playerId) {
    const now = safeBigIntNumber(this.now(), "challenge timestamp");
    const date = utcDateKey(now);
    const start = Date.parse(`${date}T00:00:00.000Z`);
    const progressResult = await this.pool.query(
      `SELECT COUNT(*) AS matches,
              COALESCE(SUM(CASE WHEN mp.outcome = 'win' THEN 1 ELSE 0 END), 0) AS wins
       FROM public.match_players mp
       JOIN public.matches m ON m.id = mp.match_id
       WHERE mp.player_id = $1
         AND m.finished_at >= $2
         AND m.finished_at <= $3`,
      [playerId, start, now],
    );
    const progress = progressResult.rows[0] ?? { matches: 0, wins: 0 };
    const claimsResult = await this.pool.query(
      `SELECT source_key
       FROM public.coin_economy_transactions
       WHERE player_id = $1
         AND reason = 'daily_challenge'
         AND source_key LIKE $2 ESCAPE '\\'`,
      [playerId, `daily:${date}:%`],
    );
    const claims = new Set(claimsResult.rows.map((row) => row.source_key));
    return DAILY_CHALLENGE_DEFINITIONS.map((challenge) => {
      const current = safeBigIntNumber(progress[challenge.metric], "challenge progress");
      const claimed = claims.has(`daily:${date}:${challenge.id}`);
      return {
        ...challenge,
        date,
        progress: current,
        claimed,
        available: current >= challenge.target && !claimed,
      };
    });
  }

  async claimDailyChallenge(playerId, challengeId) {
    const challenge = DAILY_CHALLENGE_DEFINITIONS.find(({ id }) => id === challengeId);
    if (!challenge) throw new AccountError("CHALLENGE_NOT_FOUND", "That daily challenge is unavailable.");
    const now = safeBigIntNumber(this.now(), "challenge timestamp");
    const date = utcDateKey(now);
    const sourceKey = `daily:${date}:${challenge.id}`;
    const start = Date.parse(`${date}T00:00:00.000Z`);

    return this.withTransaction(async (client) => {
      const progressResult = await client.query(
        `SELECT COUNT(*) AS matches,
                COALESCE(SUM(CASE WHEN mp.outcome = 'win' THEN 1 ELSE 0 END), 0) AS wins
         FROM public.match_players mp
         JOIN public.matches m ON m.id = mp.match_id
         WHERE mp.player_id = $1
           AND m.finished_at >= $2
           AND m.finished_at <= $3`,
        [playerId, start, now],
      );
      const progress = progressResult.rows[0];
      if (safeBigIntNumber(progress[challenge.metric], "challenge progress") < challenge.target) {
        throw new AccountError("CHALLENGE_INCOMPLETE", "Complete the challenge in multiplayer matches before claiming it.");
      }

      const existingClaim = await client.query(
        `SELECT 1 FROM public.coin_economy_transactions
         WHERE player_id = $1 AND source_key = $2
         FOR UPDATE`,
        [playerId, sourceKey],
      );
      if (existingClaim.rows.length) {
        throw new AccountError("REWARD_CLAIMED", "You already claimed this daily challenge.");
      }

      const wallet = await client.query(
        `SELECT balance FROM public.coin_wallets
         WHERE player_id = $1
         FOR UPDATE`,
        [playerId],
      );
      if (!wallet.rows.length) {
        throw new AccountError("PLAYER_NOT_FOUND", "That player could not be found.");
      }
      const balanceAfter = safeBigIntNumber(wallet.rows[0].balance, "coin balance") + challenge.reward;
      await client.query(
        `UPDATE public.coin_wallets
         SET balance = $1, updated_at = $2
         WHERE player_id = $3`,
        [balanceAfter, now, playerId],
      );
      await client.query(
        `INSERT INTO public.coin_economy_transactions
         (id, player_id, item_id, delta, reason, source_key, balance_after, created_at)
         VALUES ($1, $2, NULL, $3, 'daily_challenge', $4, $5, $6)`,
        [randomUUID(), playerId, challenge.reward, sourceKey, balanceAfter, now],
      );
      return {
        wallet: { playerId, balance: balanceAfter },
        challenge: { ...challenge, date },
      };
    });
  }

  async getMilestones(playerId) {
    const totals = await this.pool.query(
      `SELECT COALESCE(wins, 0) AS wins, COALESCE(matches, 0) AS matches
       FROM public.ranking_totals
       WHERE player_id = $1 AND scope_id = 'global'`,
      [playerId],
    );
    const row = totals.rows[0] ?? { wins: 0, matches: 0 };
    const claims = await this.pool.query(
      `SELECT source_key
       FROM public.coin_economy_transactions
       WHERE player_id = $1 AND reason = 'milestone_reward'`,
      [playerId],
    );
    const claimedKeys = new Set(claims.rows.map((row) => row.source_key));
    return MILESTONE_DEFINITIONS.map((milestone) => {
      const progress = safeBigIntNumber(row[milestone.metric], "milestone progress");
      const claimed = claimedKeys.has(`milestone:${milestone.id}`);
      return {
        ...milestone,
        progress,
        claimed,
        available: progress >= milestone.target && !claimed,
      };
    });
  }

  async claimMilestone(playerId, milestoneId) {
    const milestone = MILESTONE_DEFINITIONS.find(({ id }) => id === milestoneId);
    if (!milestone) throw new AccountError("MILESTONE_NOT_FOUND", "That milestone is unavailable.");
    const now = safeBigIntNumber(this.now(), "milestone timestamp");
    const sourceKey = `milestone:${milestone.id}`;

    return this.withTransaction(async (client) => {
      const totals = await client.query(
        `SELECT COALESCE(wins, 0) AS wins, COALESCE(matches, 0) AS matches
         FROM public.ranking_totals
         WHERE player_id = $1 AND scope_id = 'global'
         FOR UPDATE`,
        [playerId],
      );
      const row = totals.rows[0] ?? { wins: 0, matches: 0 };
      if (safeBigIntNumber(row[milestone.metric], "milestone progress") < milestone.target) {
        throw new AccountError("MILESTONE_INCOMPLETE", "Reach the milestone in completed multiplayer matches before claiming it.");
      }

      const existingClaim = await client.query(
        `SELECT 1 FROM public.coin_economy_transactions
         WHERE player_id = $1 AND source_key = $2
         FOR UPDATE`,
        [playerId, sourceKey],
      );
      if (existingClaim.rows.length) {
        throw new AccountError("REWARD_CLAIMED", "You already claimed this milestone.");
      }

      const wallet = await client.query(
        `SELECT balance FROM public.coin_wallets
         WHERE player_id = $1
         FOR UPDATE`,
        [playerId],
      );
      if (!wallet.rows.length) {
        throw new AccountError("PLAYER_NOT_FOUND", "That player could not be found.");
      }
      const balanceAfter = safeBigIntNumber(wallet.rows[0].balance, "coin balance") + milestone.reward;
      await client.query(
        `UPDATE public.coin_wallets
         SET balance = $1, updated_at = $2
         WHERE player_id = $3`,
        [balanceAfter, now, playerId],
      );
      await client.query(
        `INSERT INTO public.coin_economy_transactions
         (id, player_id, item_id, delta, reason, source_key, balance_after, created_at)
         VALUES ($1, $2, NULL, $3, 'milestone_reward', $4, $5, $6)`,
        [randomUUID(), playerId, milestone.reward, sourceKey, balanceAfter, now],
      );
      return {
        wallet: { playerId, balance: balanceAfter },
        milestone,
      };
    });
  }

  async recordCompletedMatch({ matchId, gameId, finishedAt, participants, status, details = {} } = {}) {
    if (typeof matchId !== "string" || !matchId || !Object.hasOwn(gameCatalog, gameId)) {
      throw new AccountError("INVALID_MATCH", "The completed match data is invalid.");
    }
    if (!details || typeof details !== "object" || Array.isArray(details)) {
      throw new AccountError("INVALID_MATCH", "Match details are invalid.");
    }
    const detailsJson = JSON.stringify(details);
    if (detailsJson.length > 16_384) {
      throw new AccountError("INVALID_MATCH", "Match details are too large to save.");
    }
    const validParticipantCount = Array.isArray(participants)
      && participants.length >= 2
      && participants.length <= (["ludo", "snake-and-ladders", "car-racing"].includes(gameId) ? 4 : 2);
    if (!Number.isSafeInteger(finishedAt) || !["won", "draw"].includes(status) || !validParticipantCount) {
      throw new AccountError("INVALID_MATCH", "The completed match data is invalid.");
    }

    const players = participants.map((participant) => ({
      id: participant?.playerId,
      outcome: participant?.outcome,
      points: participant?.outcome === "win" ? 20 : participant?.outcome === "draw" ? 5 : 0,
      coins: participant?.outcome === "win" ? 50 : participant?.outcome === "draw" ? 10 : 0,
      coinReason: participant?.outcome === "win" ? "match_win" : participant?.outcome === "draw" ? "match_draw" : null,
    }));
    if (players.some(({ id }) => !id) || new Set(players.map(({ id }) => id)).size !== players.length) {
      throw new AccountError("INVALID_MATCH", "A ranked match requires different registered players.");
    }
    const validOutcomes = status === "draw"
      ? players.every(({ outcome }) => outcome === "draw")
      : players.filter(({ outcome }) => outcome === "win").length === 1
        && players.filter(({ outcome }) => outcome === "loss").length === players.length - 1;
    if (!validOutcomes) {
      throw new AccountError("INVALID_MATCH", "Match results do not form a valid win or draw.");
    }

    return this.withTransaction(async (client) => {
      const existing = await client.query(
        "SELECT 1 FROM public.matches WHERE id = $1 FOR UPDATE",
        [matchId],
      );
      if (existing.rows.length) return false;

      for (const player of players) {
        const playerRow = await client.query(
          "SELECT 1 FROM public.players WHERE id = $1",
          [player.id],
        );
        if (!playerRow.rows.length) {
          throw new AccountError("INVALID_MATCH", "Ranked matches require registered players.");
        }
      }

      const matchInsert = await client.query(
        `INSERT INTO public.matches(id, game_id, finished_at, status, details_json)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (id) DO NOTHING
         RETURNING id`,
        [matchId, gameId, safeBigIntNumber(finishedAt, "finished_at"), status, detailsJson],
      );
      if (!matchInsert.rows.length) return false;

      for (const player of players) {
        const opponent = players.find((candidate) => candidate.id !== player.id && (
          player.outcome === "win" ? candidate.outcome === "loss" : candidate.outcome === "win"
        )) ?? players.find((candidate) => candidate.id !== player.id);
        await client.query(
          `INSERT INTO public.match_players(match_id, player_id, opponent_id, outcome, points)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (match_id, player_id) DO NOTHING`,
          [matchId, player.id, opponent.id, player.outcome, player.points],
        );

        for (const scopeId of ["global", gameId]) {
          await client.query(
            `INSERT INTO public.ranking_totals
             (player_id, scope_id, wins, losses, draws, matches, points)
             VALUES ($1, $2, $3, $4, $5, 1, $6)
             ON CONFLICT (player_id, scope_id) DO UPDATE SET
               wins = public.ranking_totals.wins + EXCLUDED.wins,
               losses = public.ranking_totals.losses + EXCLUDED.losses,
               draws = public.ranking_totals.draws + EXCLUDED.draws,
               matches = public.ranking_totals.matches + 1,
               points = public.ranking_totals.points + EXCLUDED.points`,
            [
              player.id,
              scopeId,
              player.outcome === "win" ? 1 : 0,
              player.outcome === "loss" ? 1 : 0,
              player.outcome === "draw" ? 1 : 0,
              player.points,
            ],
          );
          const totals = await client.query(
            "SELECT points FROM public.ranking_totals WHERE player_id = $1 AND scope_id = $2",
            [player.id, scopeId],
          );
          const pointsAfter = safeBigIntNumber(totals.rows[0]?.points, "ranking points");
          await client.query(
            `INSERT INTO public.ranking_history
             (match_id, player_id, scope_id, outcome, points_awarded, points_after, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (match_id, player_id, scope_id) DO NOTHING`,
            [
              matchId,
              player.id,
              scopeId,
              player.outcome,
              player.points,
              pointsAfter,
              safeBigIntNumber(finishedAt, "created_at"),
            ],
          );
        }

        if (player.coins > 0) {
          await client.query(
            `INSERT INTO public.coin_wallets(player_id, balance, updated_at)
             VALUES ($1, 0, $2)
             ON CONFLICT (player_id) DO NOTHING`,
            [player.id, safeBigIntNumber(finishedAt, "updated_at")],
          );
          const reward = await client.query(
            `INSERT INTO public.coin_transactions
             (id, player_id, match_id, coins, reason, balance_after, created_at)
             VALUES ($1, $2, $3, $4, $5, 0, $6)
             ON CONFLICT (match_id, player_id) DO NOTHING
             RETURNING id`,
            [randomUUID(), player.id, matchId, player.coins, player.coinReason, safeBigIntNumber(finishedAt, "created_at")],
          );
          if (reward.rows.length) {
            const wallet = await client.query(
              `SELECT balance
               FROM public.coin_wallets
               WHERE player_id = $1
               FOR UPDATE`,
              [player.id],
            );
            if (!wallet.rows.length) {
              throw new AccountError("PLAYER_NOT_FOUND", "That player could not be found.");
            }
            const balanceAfter = safeBigIntNumber(wallet.rows[0].balance, "coin balance") + player.coins;
            await client.query(
              `UPDATE public.coin_wallets
               SET balance = $1, updated_at = $2
               WHERE player_id = $3`,
              [balanceAfter, safeBigIntNumber(finishedAt, "updated_at"), player.id],
            );
            await client.query(
              `UPDATE public.coin_transactions
               SET balance_after = $1
               WHERE match_id = $2 AND player_id = $3`,
              [balanceAfter, matchId, player.id],
            );
          }
        }
      }
      return true;
    });
  }

  async getRecentMatches(playerId, limit = 12) {
    const result = await this.pool.query(
      `SELECT m.id, m.game_id AS "gameId", m.finished_at AS "finishedAt",
              m.details_json AS "detailsJson", mine.outcome, mine.points,
              opponent.id AS "opponentId", opponent.username AS "opponentUsername",
              opponent.avatar_url AS "opponentAvatarUrl"
       FROM public.match_players mine
       JOIN public.matches m ON m.id = mine.match_id
       JOIN public.players opponent ON opponent.id = mine.opponent_id
       WHERE mine.player_id = $1
       ORDER BY m.finished_at DESC, m.id DESC
       LIMIT $2`,
      [playerId, Math.min(30, Math.max(1, limit))],
    );
    return result.rows.map(({ detailsJson: savedDetails, ...match }) => ({
      ...match,
      finishedAt: safeBigIntNumber(match.finishedAt, "finished_at"),
      points: safeBigIntNumber(match.points, "match points"),
      details: JSON.parse(savedDetails),
    }));
  }

  async updateLastSeen(playerId, timestamp = this.now()) {
    await this.pool.query(
      "UPDATE public.players SET last_seen_at = $1 WHERE id = $2",
      [safeBigIntNumber(timestamp, "last_seen_at"), playerId],
    );
  }

  async getLastSeen(playerId) {
    const result = await this.pool.query(
      "SELECT last_seen_at AS \"lastSeenAt\" FROM public.players WHERE id = $1",
      [playerId],
    );
    if (!result.rows.length) return null;
    return safeBigIntNumber(result.rows[0].lastSeenAt, "last_seen_at");
  }

  async getEquippedItemsForPlayers(playerIds) {
    const ids = [...new Set(playerIds.filter((id) => typeof id === "string" && id))];
    const result = new Map(ids.map((id) => [id, {}]));
    if (!ids.length) return result;
    const placeholders = ids.map((_, index) => `$${index + 1}`).join(", ");
    const rows = await this.pool.query(
      `SELECT player_id AS "playerId", item_id AS "itemId"
       FROM public.player_equipped_items
       WHERE player_id IN (${placeholders})`,
      ids,
    );
    for (const row of rows.rows ?? []) {
      const item = getShopItem(row.itemId);
      if (item) result.get(row.playerId)[item.category] = item;
    }
    return result;
  }

  async getPlayerCustomization(playerId) {
    const equipped = await this.getEquippedItemsForPlayers([playerId]);
    return equipped.get(playerId) ?? {};
  }

  async decoratePlayerRows(players) {
    if (!players.length) return [];
    const customizationById = await this.getEquippedItemsForPlayers(
      players.map((player) => player.id),
    );
    return players.map((player) => {
      const { avatar_url: avatarUrlFromDb, ...rest } = player;
      return {
        ...rest,
        avatarUrl: player.avatarUrl ?? avatarUrlFromDb ?? null,
        customization: customizationById.get(player.id) ?? {},
      };
    });
  }

  async getShopSnapshot(playerId) {
    const wallet = await this.getWallet(playerId);
    const inventoryRows = await this.pool.query(
      `SELECT item_id AS "itemId", purchased_at AS "purchasedAt"
       FROM public.player_inventory
       WHERE player_id = $1
       ORDER BY purchased_at DESC, item_id`,
      [playerId],
    );
    const inventory = inventoryRows.rows.map((row) => ({
      ...getShopItem(row.itemId),
      purchasedAt: safeBigIntNumber(row.purchasedAt, "purchased_at"),
    }));
    const ownedIds = new Set(inventoryRows.rows.map(({ itemId }) => itemId));
    const equipped = await this.getPlayerCustomization(playerId);
    const equippedIds = new Set(Object.values(equipped).map(({ id }) => id));
    return {
      wallet,
      categories: SHOP_CATEGORIES,
      catalog: SHOP_ITEMS.map((item) => ({
        ...item,
        owned: ownedIds.has(item.id),
        equipped: equippedIds.has(item.id),
      })),
      inventory,
      equipped,
      dailyChallenges: await this.getDailyChallenges(playerId),
      milestones: await this.getMilestones(playerId),
    };
  }

  async equipShopItem(playerId, itemId) {
    const item = getShopItem(itemId);
    if (!item) throw new AccountError("ITEM_NOT_FOUND", "That shop item is unavailable.");
    const equippedAt = safeBigIntNumber(this.now(), "equipped_at");

    return this.withTransaction(async (client) => {
      const owned = await client.query(
        "SELECT 1 FROM public.player_inventory WHERE player_id = $1 AND item_id = $2",
        [playerId, itemId],
      );
      if (!owned.rows.length) {
        throw new AccountError("ITEM_NOT_OWNED", "Purchase this item before equipping it.");
      }
      await client.query(
        `INSERT INTO public.player_equipped_items(player_id, category, item_id, equipped_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (player_id, category) DO UPDATE SET
           item_id = EXCLUDED.item_id, equipped_at = EXCLUDED.equipped_at`,
        [playerId, item.category, itemId, equippedAt],
      );
      return { customization: await this.getPlayerCustomization(playerId) };
    });
  }

  async getLeaderboard({
    gameId = "global", period = "all-time", friendsOnly = false, viewerId = null,
    search = "", page = 1, pageSize = 20,
  } = {}) {
    const ALLOWED_PERIODS = new Set(["all-time", "weekly", "monthly"]);
    if (!ALLOWED_PERIODS.has(period)) {
      throw new AccountError("INVALID_FILTER", "Choose all-time, weekly, or monthly rankings.");
    }
    if (gameId !== "global" && !Object.hasOwn(gameCatalog, gameId)) {
      throw new AccountError("INVALID_FILTER", "Choose a supported game.");
    }
    const start = utcPeriodStart(period, this.now());
    const filters = [];
    const params = [];
    filters.push("m.finished_at <= $1");
    params.push(safeBigIntNumber(this.now(), "finished_at"));
    if (start !== null) {
      filters.push(`m.finished_at >= $${params.length + 1}`);
      params.push(start);
    }
    if (gameId !== "global") {
      filters.push(`m.game_id = $${params.length + 1}`);
      params.push(gameId);
    }
    if (friendsOnly) {
      if (!viewerId) {
        throw new AccountError("AUTH_REQUIRED", "Sign in to view your friends leaderboard.");
      }
      filters.push(`(mp.player_id = $${params.length + 1} OR mp.player_id IN (
        SELECT CASE WHEN player_low_id = $${params.length + 2} THEN player_high_id ELSE player_low_id END
        FROM public.friendships
        WHERE (player_low_id = $${params.length + 3} OR player_high_id = $${params.length + 4})
          AND status = 'accepted'
      ))`);
      params.push(viewerId, viewerId, viewerId, viewerId);
    }
    const safeSearch = typeof search === "string" ? search.trim().slice(0, 40) : "";
    const escaped = safeSearch.replace(/[\\%_]/g, "\\$&");
    let searchClause = "";
    let searchParams = params;
    if (safeSearch) {
      filters.push(`p.username ILIKE $${params.length + 1} ESCAPE '\\\\'`);
      searchParams = [...params, `%${escaped}%`];
    }
    const where = filters.length ? filters.join(" AND ") : "1 = 1";
    const cteSql = `WITH aggregates AS (
        SELECT mp.player_id,
          SUM(mp.points) AS points,
          SUM(CASE WHEN mp.outcome = 'win' THEN 1 ELSE 0 END) AS wins,
          SUM(CASE WHEN mp.outcome = 'loss' THEN 1 ELSE 0 END) AS losses,
          SUM(CASE WHEN mp.outcome = 'draw' THEN 1 ELSE 0 END) AS draws,
          COUNT(*) AS matches
        FROM public.match_players mp
        JOIN public.matches m ON m.id = mp.match_id
        WHERE ${where}
        GROUP BY mp.player_id
      ), ranked AS (
        SELECT p.id, p.username, p.avatar_url,
          a.wins, a.losses, a.draws, a.matches, a.points,
          COALESCE(w.balance, 0) AS coins,
          ROW_NUMBER() OVER (
            ORDER BY a.points DESC, a.wins DESC, a.matches DESC,
                     lower(p.username) ASC, p.username ASC, p.id ASC
          ) AS position
        FROM aggregates a
        JOIN public.players p ON p.id = a.player_id
        LEFT JOIN public.coin_wallets w ON w.player_id = p.id
      )`;

    const safePage = Number.isInteger(page) ? Math.max(1, page) : 1;
    const safePageSize = Number.isInteger(pageSize) ? Math.min(50, Math.max(1, pageSize)) : 20;

    const entriesResult = await this.pool.query(
      `${cteSql}
       SELECT *, ROUND(wins * 100.0 / NULLIF(matches, 0), 1) AS "winPercentage"
       FROM ranked
       ${searchClause ? `WHERE username ILIKE $${searchParams.length + 1} ESCAPE '\\\\'` : ""}
       ORDER BY position
       LIMIT $${searchParams.length + (safeSearch ? 2 : 1)} OFFSET $${searchParams.length + (safeSearch ? 3 : 2)}`,
      safeSearch
        ? [...searchParams, `%${escaped}%`, safePageSize, (safePage - 1) * safePageSize]
        : [...searchParams, safePageSize, (safePage - 1) * safePageSize],
    );

    const countResult = await this.pool.query(
      `${cteSql} SELECT COUNT(*) AS total FROM ranked${searchClause ? ` WHERE username ILIKE $${searchParams.length + 1} ESCAPE '\\\\'` : ""}`,
      safeSearch ? [...searchParams, `%${escaped}%`] : searchParams,
    );
    const total = Number(countResult.rows[0]?.total ?? 0);

    let currentPlayer = null;
    if (viewerId) {
      const currentResult = await this.pool.query(
        `${cteSql} SELECT *, ROUND(wins * 100.0 / NULLIF(matches, 0), 1) AS "winPercentage" FROM ranked WHERE id = $${searchParams.length + (safeSearch ? 2 : 1)}`,
        safeSearch ? [...searchParams, `%${escaped}%`, viewerId] : [...searchParams, viewerId],
      );
      currentPlayer = currentResult.rows[0] ?? null;
    }

    const entries = await this.decoratePlayerRows(
      entriesResult.rows.map((row) => {
        const { total: _total, ...entry } = row;
        return {
          ...entry,
          winPercentage: entry.winPercentage ?? null,
          points: safeBigIntNumber(entry.points, "points"),
          wins: safeBigIntNumber(entry.wins, "wins"),
          losses: safeBigIntNumber(entry.losses, "losses"),
          draws: safeBigIntNumber(entry.draws, "draws"),
          matches: safeBigIntNumber(entry.matches, "matches"),
          coins: safeBigIntNumber(entry.coins, "coin balance"),
        };
      }),
    );

    let currentPlayerDecorated = null;
    if (currentPlayer) {
      currentPlayer = {
        ...currentPlayer,
        winPercentage: currentPlayer.winPercentage ?? null,
        points: safeBigIntNumber(currentPlayer.points, "points"),
        wins: safeBigIntNumber(currentPlayer.wins, "wins"),
        losses: safeBigIntNumber(currentPlayer.losses, "losses"),
        draws: safeBigIntNumber(currentPlayer.draws, "draws"),
        matches: safeBigIntNumber(currentPlayer.matches, "matches"),
        coins: safeBigIntNumber(currentPlayer.coins, "coin balance"),
      };
      [currentPlayerDecorated] = await this.decoratePlayerRows([currentPlayer]);
    }

    return {
      gameId,
      period,
      periodStart: start,
      page: safePage,
      pageSize: safePageSize,
      total,
      entries,
      currentPlayer: currentPlayerDecorated,
    };
  }

  async getProfile(playerId, viewerId = null) {
    const playerResult = await this.pool.query(
      `SELECT p.id, p.username, p.avatar_url, p.created_at,
              COALESCE(w.balance, 0) AS coins
       FROM public.players p
       LEFT JOIN public.coin_wallets w ON w.player_id = p.id
       WHERE p.id = $1`,
      [playerId],
    );
    const playerRow = playerResult.rows[0];
    if (!playerRow) {
      throw new AccountError("PLAYER_NOT_FOUND", "That player could not be found.");
    }
    const player = {
      ...publicPlayer(playerRow),
      customization: await this.getPlayerCustomization(playerId),
    };

    const totalsResult = await this.pool.query(
      `SELECT scope_id, wins, losses, draws, matches, points
       FROM public.ranking_totals
       WHERE player_id = $1
       ORDER BY scope_id`,
      [playerId],
    );
    const totals = totalsResult.rows;
    const global = totals.find(({ scope_id }) => scope_id === "global") ?? {
      wins: 0, losses: 0, draws: 0, matches: 0, points: 0,
    };
    const gameStats = totals
      .filter(({ scope_id }) => scope_id !== "global")
      .map((row) => ({
        gameId: row.scope_id,
        wins: safeBigIntNumber(row.wins, "wins"),
        losses: safeBigIntNumber(row.losses, "losses"),
        draws: safeBigIntNumber(row.draws, "draws"),
        matches: safeBigIntNumber(row.matches, "matches"),
        points: safeBigIntNumber(row.points, "points"),
        winPercentage: row.matches
          ? Number(((Number(row.wins) * 100) / Number(row.matches)).toFixed(1))
          : 0,
      }));

    const favouriteResult = await this.pool.query(
      `SELECT m.game_id AS "gameId", COUNT(*) AS matches
       FROM public.matches m
       JOIN public.match_players mp ON mp.match_id = m.id
       WHERE mp.player_id = $1
       GROUP BY m.game_id
       ORDER BY matches DESC, m.game_id ASC
       LIMIT 1`,
      [playerId],
    );
    const favourite = favouriteResult.rows[0] ?? null;

    let friendship = { status: "none", requestId: null };
    if (viewerId && viewerId !== playerId) {
      const low = viewerId < playerId ? viewerId : playerId;
      const high = viewerId < playerId ? playerId : viewerId;
      const relationResult = await this.pool.query(
        `SELECT id, status, sender_id
         FROM public.friendships
         WHERE player_low_id = $1 AND player_high_id = $2`,
        [low, high],
      );
      const relation = relationResult.rows[0];
      if (relation?.status === "accepted") {
        friendship = { status: "accepted", requestId: relation.id };
      } else if (relation?.status === "pending") {
        friendship = {
          status: relation.sender_id === viewerId ? "outgoing" : "incoming",
          requestId: relation.id,
        };
      }
    }

    const ranking = (await this.getLeaderboard({
      gameId: "global",
      period: "all-time",
      viewerId: playerId,
      pageSize: 1,
    })).currentPlayer;

    const level = Math.floor(Number(global.points) / 100) + 1;
    return {
      player,
      ranking: ranking?.position ?? null,
      level,
      levelProgress: Number(global.points) % 100,
      coins: player.coins,
      totals: {
        wins: safeBigIntNumber(global.wins, "wins"),
        losses: safeBigIntNumber(global.losses, "losses"),
        draws: safeBigIntNumber(global.draws, "draws"),
        matches: safeBigIntNumber(global.matches, "matches"),
        winPercentage: global.matches
          ? Number(((Number(global.wins) * 100) / Number(global.matches)).toFixed(1))
          : 0,
        points: safeBigIntNumber(global.points, "points"),
      },
      favouriteGameId: favourite?.gameId ?? null,
      recentMatches: await this.getRecentMatches(playerId),
      gameStats,
      friendship,
    };
  }

  poolErrorCode() {
    if (!this.lastPoolError) return "unknown";
    return firstPoolError(this.lastPoolError);
  }
}

for (const methodName of POSTGRES_PLAYER_STORE_METHODS) {
  if (typeof PostgresPlayerStore.prototype[methodName] !== "function") {
    Object.defineProperty(PostgresPlayerStore.prototype, methodName, {
      configurable: false,
      writable: false,
      value: async function postgresStoreMethodNotImplemented() {
        throw new PostgresRuntimeError(
          "POSTGRES_STORE_METHOD_NOT_IMPLEMENTED",
          `PostgreSQL PlayerStore method ${methodName} is not implemented yet.`,
        );
      },
    });
  }
}
