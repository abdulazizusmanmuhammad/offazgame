import { Pool } from "pg";

export const POSTGRES_RUNTIME_DATABASE_URL = "OFFAZGAME_POSTGRES_DATABASE_URL";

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
    if (this.initialized) return;
    try {
      await this.pool.query("SELECT 1");
      this.initialized = true;
    } catch (error) {
      throw new PostgresRuntimeError(
        "POSTGRES_INITIALIZATION_FAILED",
        "The PostgreSQL runtime connection could not be initialized.",
        { cause: error },
      );
    }
  }

  async close() {
    if (this.closePromise) return this.closePromise;
    this.closePromise = (async () => {
      if (typeof this.pool.removeListener === "function") {
        this.pool.removeListener("error", this.poolErrorHandler);
      }
      if (typeof this.pool.end !== "function") {
        throw new PostgresRuntimeError("POSTGRES_POOL_INVALID", "The PostgreSQL pool cannot be shut down cleanly.");
      }
      await this.pool.end();
      this.initialized = "closed";
    })();
    try {
      await this.closePromise;
    } catch (error) {
      this.closePromise = null;
      throw error;
    }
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
