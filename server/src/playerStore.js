import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import Database from "better-sqlite3";
import { gameCatalog } from "./gameCatalog.js";
import { SHOP_CATEGORIES, SHOP_ITEMS, getShopItem } from "./shopCatalog.js";

const SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
const ALLOWED_PERIODS = new Set(["all-time", "weekly", "monthly"]);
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

function utcDateKey(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

export class AccountError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "AccountError";
    this.code = code;
  }
}

function tokenHash(token) {
  return createHash("sha256").update(token).digest("hex");
}

function publicPlayer(player) {
  if (!player) return null;
  return {
    id: player.id,
    username: player.username,
    avatarUrl: player.avatar_url ?? null,
    coins: player.coins ?? player.balance ?? 0,
    createdAt: player.created_at,
  };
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

export class PlayerStore {
  constructor(databasePath = process.env.DATABASE_PATH || "./data/offazgame.sqlite", { now = Date.now } = {}) {
    this.now = now;
    const path = databasePath === ":memory:" ? databasePath : resolve(databasePath);
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.pragma("foreign_keys = ON");
    this.db.pragma("busy_timeout = 5000");
    if (path !== ":memory:") this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS players (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        username_key TEXT NOT NULL UNIQUE,
        password_salt TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        avatar_url TEXT,
        last_seen_at INTEGER,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS sessions_player_idx ON sessions(player_id);
      CREATE TABLE IF NOT EXISTS friendships (
        id TEXT PRIMARY KEY,
        player_low_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        player_high_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        sender_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        receiver_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK(status IN ('pending', 'accepted', 'declined', 'cancelled', 'removed')),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        accepted_at INTEGER,
        UNIQUE(player_low_id, player_high_id),
        CHECK(player_low_id < player_high_id),
        CHECK(sender_id <> receiver_id),
        CHECK((sender_id = player_low_id AND receiver_id = player_high_id)
          OR (sender_id = player_high_id AND receiver_id = player_low_id))
      );
      CREATE INDEX IF NOT EXISTS friendships_players_idx ON friendships(player_low_id, player_high_id, status);
      CREATE TABLE IF NOT EXISTS matches (
        id TEXT PRIMARY KEY,
        game_id TEXT NOT NULL,
        finished_at INTEGER NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('won', 'draw')),
        details_json TEXT NOT NULL DEFAULT '{}'
      );
      CREATE INDEX IF NOT EXISTS matches_finished_idx ON matches(finished_at, game_id);
      CREATE TABLE IF NOT EXISTS match_players (
        match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        opponent_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        outcome TEXT NOT NULL CHECK(outcome IN ('win', 'loss', 'draw')),
        points INTEGER NOT NULL CHECK(points IN (0, 5, 20)),
        PRIMARY KEY(match_id, player_id),
        CHECK(player_id <> opponent_id)
      );
      CREATE INDEX IF NOT EXISTS match_players_player_idx ON match_players(player_id, match_id);
      CREATE TABLE IF NOT EXISTS ranking_totals (
        player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        scope_id TEXT NOT NULL,
        wins INTEGER NOT NULL DEFAULT 0,
        losses INTEGER NOT NULL DEFAULT 0,
        draws INTEGER NOT NULL DEFAULT 0,
        matches INTEGER NOT NULL DEFAULT 0,
        points INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(player_id, scope_id)
      );
      CREATE TABLE IF NOT EXISTS ranking_history (
        match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        scope_id TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK(outcome IN ('win', 'loss', 'draw')),
        points_awarded INTEGER NOT NULL CHECK(points_awarded IN (0, 5, 20)),
        points_after INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY(match_id, player_id, scope_id)
      );
      CREATE INDEX IF NOT EXISTS ranking_history_player_idx ON ranking_history(player_id, created_at);
      CREATE TABLE IF NOT EXISTS coin_wallets (
        player_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
        balance INTEGER NOT NULL DEFAULT 0 CHECK(balance >= 0),
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS coin_transactions (
        id TEXT PRIMARY KEY,
        player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        coins INTEGER NOT NULL CHECK(coins IN (10, 50)),
        reason TEXT NOT NULL CHECK(reason IN ('match_win', 'match_draw')),
        balance_after INTEGER NOT NULL CHECK(balance_after >= 0),
        created_at INTEGER NOT NULL,
        UNIQUE(match_id, player_id)
      );
      CREATE INDEX IF NOT EXISTS coin_transactions_player_idx ON coin_transactions(player_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS coin_wallets_balance_idx ON coin_wallets(balance DESC, player_id);
      CREATE TABLE IF NOT EXISTS player_inventory (
        player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        item_id TEXT NOT NULL,
        purchased_at INTEGER NOT NULL,
        PRIMARY KEY(player_id, item_id)
      );
      CREATE INDEX IF NOT EXISTS player_inventory_player_idx ON player_inventory(player_id, purchased_at DESC);
      CREATE TABLE IF NOT EXISTS player_equipped_items (
        player_id TEXT NOT NULL,
        category TEXT NOT NULL,
        item_id TEXT NOT NULL,
        equipped_at INTEGER NOT NULL,
        PRIMARY KEY(player_id, category),
        FOREIGN KEY(player_id, item_id) REFERENCES player_inventory(player_id, item_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS coin_economy_transactions (
        id TEXT PRIMARY KEY,
        player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        item_id TEXT,
        delta INTEGER NOT NULL CHECK(delta <> 0),
        reason TEXT NOT NULL CHECK(reason IN ('shop_purchase', 'daily_challenge', 'milestone_reward')),
        source_key TEXT NOT NULL,
        balance_after INTEGER NOT NULL CHECK(balance_after >= 0),
        created_at INTEGER NOT NULL,
        UNIQUE(player_id, source_key)
      );
      CREATE INDEX IF NOT EXISTS coin_economy_player_idx ON coin_economy_transactions(player_id, created_at DESC);
    `);
    this.migrateFriendshipSchema();
    const matchColumns = new Set(this.db.pragma("table_info(matches)").map(({ name }) => name));
    if (!matchColumns.has("details_json")) this.db.exec("ALTER TABLE matches ADD COLUMN details_json TEXT NOT NULL DEFAULT '{}'");
    const playerColumns = new Set(this.db.pragma("table_info(players)").map(({ name }) => name));
    if (!playerColumns.has("last_seen_at")) this.db.exec("ALTER TABLE players ADD COLUMN last_seen_at INTEGER");
    this.db.prepare(`INSERT OR IGNORE INTO coin_wallets(player_id, balance, updated_at)
      SELECT id, 0, created_at FROM players`).run();
  }

  migrateFriendshipSchema() {
    const columns = new Set(this.db.pragma("table_info(friendships)").map(({ name }) => name));
    const tableSql = this.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'friendships'").get()?.sql ?? "";
    if (columns.has("sender_id") && columns.has("receiver_id") && columns.has("accepted_at")
      && tableSql.includes("'declined'") && tableSql.includes("'cancelled'") && tableSql.includes("'removed'")) return;

    const sender = columns.has("sender_id") ? "sender_id" : "requested_by";
    const receiver = columns.has("receiver_id")
      ? "receiver_id"
      : `CASE WHEN player_low_id = ${sender} THEN player_high_id ELSE player_low_id END`;
    const acceptedAt = columns.has("accepted_at") ? "accepted_at" : "CASE WHEN status = 'accepted' THEN updated_at ELSE NULL END";
    this.db.exec("DROP INDEX IF EXISTS friendships_players_idx");
    const migrate = this.db.transaction(() => {
      this.db.exec(`ALTER TABLE friendships RENAME TO friendships_legacy;
        CREATE TABLE friendships (
          id TEXT PRIMARY KEY,
          player_low_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
          player_high_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
          sender_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
          receiver_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
          status TEXT NOT NULL CHECK(status IN ('pending', 'accepted', 'declined', 'cancelled', 'removed')),
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          accepted_at INTEGER,
          UNIQUE(player_low_id, player_high_id),
          CHECK(player_low_id < player_high_id),
          CHECK(sender_id <> receiver_id),
          CHECK((sender_id = player_low_id AND receiver_id = player_high_id)
            OR (sender_id = player_high_id AND receiver_id = player_low_id))
        );
        INSERT INTO friendships(id, player_low_id, player_high_id, sender_id, receiver_id, status, created_at, updated_at, accepted_at)
          SELECT id, player_low_id, player_high_id, ${sender}, ${receiver}, status, created_at, updated_at, ${acceptedAt}
          FROM friendships_legacy;
        DROP TABLE friendships_legacy;
        CREATE INDEX friendships_players_idx ON friendships(player_low_id, player_high_id, status);`);
    });
    migrate.immediate();
  }

  close() {
    this.db.close();
  }

  createAccount({ username, password } = {}) {
    const credentials = normalizeCredentials(username, password);
    const id = randomUUID();
    const salt = randomBytes(16).toString("hex");
    const passwordHash = scryptSync(password, salt, 64).toString("hex");
    const createdAt = this.now();
    try {
      this.db.prepare(`INSERT INTO players(id, username, username_key, password_salt, password_hash, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`)
        .run(id, credentials.username, credentials.usernameKey, salt, passwordHash, createdAt);
    } catch (error) {
      if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
        throw new AccountError("USERNAME_TAKEN", "That username is already registered.");
      }
      throw error;
    }
    return this.issueSession(id);
  }

  login({ username, password } = {}) {
    if (typeof username !== "string" || typeof password !== "string" || password.length > 128) {
      throw new AccountError("INVALID_CREDENTIALS", "Username or password is incorrect.");
    }
    const player = this.db.prepare("SELECT * FROM players WHERE username_key = ?")
      .get(username.trim().toLocaleLowerCase("en-US"));
    const candidate = scryptSync(password, player?.password_salt ?? "offazgame-invalid", 64);
    const saved = Buffer.from(player?.password_hash ?? Buffer.alloc(64).toString("hex"), "hex");
    if (!player || saved.length !== candidate.length || !timingSafeEqual(saved, candidate)) {
      throw new AccountError("INVALID_CREDENTIALS", "Username or password is incorrect.");
    }
    return this.issueSession(player.id);
  }

  issueSession(playerId) {
    const token = randomBytes(32).toString("base64url");
    const now = this.now();
    this.db.prepare("INSERT INTO sessions(token_hash, player_id, expires_at, created_at) VALUES (?, ?, ?, ?)")
      .run(tokenHash(token), playerId, now + SESSION_LIFETIME_MS, now);
    this.db.prepare("INSERT OR IGNORE INTO coin_wallets(player_id, balance, updated_at) VALUES (?, 0, ?)")
      .run(playerId, now);
    const player = this.db.prepare(`SELECT p.*, COALESCE(w.balance, 0) AS coins FROM players p
      LEFT JOIN coin_wallets w ON w.player_id = p.id WHERE p.id = ?`).get(playerId);
    return {
      token,
      player: { ...publicPlayer(player), customization: this.getPlayerCustomization(playerId) },
    };
  }

  getAccountForToken(token) {
    if (typeof token !== "string" || token.length < 32 || token.length > 128) return null;
    const session = this.db.prepare(`SELECT p.*, COALESCE(w.balance, 0) AS coins
      FROM sessions s JOIN players p ON p.id = s.player_id
      LEFT JOIN coin_wallets w ON w.player_id = p.id
      WHERE s.token_hash = ? AND s.expires_at > ?`).get(tokenHash(token), this.now());
    return session
      ? { ...publicPlayer(session), customization: this.getPlayerCustomization(session.id) }
      : null;
  }

  logout(token) {
    if (typeof token === "string" && token.length <= 128) {
      this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash(token));
    }
  }

  recordCompletedMatch({ matchId, gameId, finishedAt, participants, status, details = {} } = {}) {
    if (typeof matchId !== "string" || !matchId || !Object.hasOwn(gameCatalog, gameId)) {
      throw new AccountError("INVALID_MATCH", "The completed match data is invalid.");
    }
    if (!details || typeof details !== "object" || Array.isArray(details)) throw new AccountError("INVALID_MATCH", "Match details are invalid.");
    const detailsJson = JSON.stringify(details);
    if (detailsJson.length > 16_384) throw new AccountError("INVALID_MATCH", "Match details are too large to save.");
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
    if (!validOutcomes) throw new AccountError("INVALID_MATCH", "Match results do not form a valid win or draw.");

    const transaction = this.db.transaction(() => {
      if (this.db.prepare("SELECT 1 FROM matches WHERE id = ?").get(matchId)) return false;
      for (const player of players) {
        if (!this.db.prepare("SELECT 1 FROM players WHERE id = ?").get(player.id)) {
          throw new AccountError("INVALID_MATCH", "Ranked matches require registered players.");
        }
      }
      this.db.prepare("INSERT INTO matches(id, game_id, finished_at, status, details_json) VALUES (?, ?, ?, ?, ?)")
        .run(matchId, gameId, finishedAt, status, detailsJson);
      for (let index = 0; index < players.length; index += 1) {
        const player = players[index];
        const opponent = players.find((candidate) => candidate.id !== player.id && (
          player.outcome === "win" ? candidate.outcome === "loss" : candidate.outcome === "win"
        )) ?? players.find((candidate) => candidate.id !== player.id);
        this.db.prepare(`INSERT INTO match_players(match_id, player_id, opponent_id, outcome, points)
          VALUES (?, ?, ?, ?, ?)`)
          .run(matchId, player.id, opponent.id, player.outcome, player.points);
        for (const scopeId of ["global", gameId]) {
          this.db.prepare(`INSERT INTO ranking_totals(player_id, scope_id, wins, losses, draws, matches, points)
            VALUES (?, ?, ?, ?, ?, 1, ?)
            ON CONFLICT(player_id, scope_id) DO UPDATE SET
              wins = wins + excluded.wins,
              losses = losses + excluded.losses,
              draws = draws + excluded.draws,
              matches = matches + 1,
              points = points + excluded.points`)
            .run(player.id, scopeId, player.outcome === "win" ? 1 : 0,
              player.outcome === "loss" ? 1 : 0, player.outcome === "draw" ? 1 : 0, player.points);
          const totals = this.db.prepare("SELECT points FROM ranking_totals WHERE player_id = ? AND scope_id = ?")
            .get(player.id, scopeId);
          this.db.prepare(`INSERT INTO ranking_history(match_id, player_id, scope_id, outcome,
            points_awarded, points_after, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
            .run(matchId, player.id, scopeId, player.outcome, player.points, totals.points, finishedAt);
        }
        if (player.coins > 0) {
          this.db.prepare("INSERT OR IGNORE INTO coin_wallets(player_id, balance, updated_at) VALUES (?, 0, ?)")
            .run(player.id, finishedAt);
          const rewardInserted = this.db.prepare(`INSERT OR IGNORE INTO coin_transactions
            (id, player_id, match_id, coins, reason, balance_after, created_at)
            VALUES (?, ?, ?, ?, ?, 0, ?)`)
            .run(randomUUID(), player.id, matchId, player.coins, player.coinReason, finishedAt);
          if (rewardInserted.changes) {
            this.db.prepare("UPDATE coin_wallets SET balance = balance + ?, updated_at = ? WHERE player_id = ?")
              .run(player.coins, finishedAt, player.id);
            const wallet = this.db.prepare("SELECT balance FROM coin_wallets WHERE player_id = ?").get(player.id);
            this.db.prepare("UPDATE coin_transactions SET balance_after = ? WHERE match_id = ? AND player_id = ?")
              .run(wallet.balance, matchId, player.id);
          }
        }
      }
      return true;
    });
    return transaction.immediate();
  }

  leaderboardCte({ gameId, period, friendsOnly, viewerId, search }) {
    if (!ALLOWED_PERIODS.has(period)) throw new AccountError("INVALID_FILTER", "Choose all-time, weekly, or monthly rankings.");
    if (gameId !== "global" && !Object.hasOwn(gameCatalog, gameId)) {
      throw new AccountError("INVALID_FILTER", "Choose a supported game.");
    }
    const start = utcPeriodStart(period, this.now());
    const filters = [];
    const params = [];
    filters.push("m.finished_at <= ?");
    params.push(this.now());
    if (start !== null) {
      filters.push("m.finished_at >= ?");
      params.push(start);
    }
    if (gameId !== "global") {
      filters.push("m.game_id = ?");
      params.push(gameId);
    }
    if (friendsOnly) {
      if (!viewerId) throw new AccountError("AUTH_REQUIRED", "Sign in to view your friends leaderboard.");
      filters.push(`(mp.player_id = ? OR mp.player_id IN (
        SELECT CASE WHEN player_low_id = ? THEN player_high_id ELSE player_low_id END
        FROM friendships WHERE (player_low_id = ? OR player_high_id = ?) AND status = 'accepted'
      ))`);
      params.push(viewerId, viewerId, viewerId, viewerId);
    }
    if (search) {
      filters.push("p.username LIKE ? ESCAPE '\\'");
      const escaped = search.replace(/[\\%_]/g, "\\$&");
      params.push(`%${escaped}%`);
    }
    const where = filters.length ? filters.join(" AND ") : "1 = 1";
    return {
      start,
      params,
      sql: `WITH aggregates AS (
        SELECT mp.player_id, SUM(mp.points) AS points,
          SUM(mp.outcome = 'win') AS wins,
          SUM(mp.outcome = 'loss') AS losses,
          SUM(mp.outcome = 'draw') AS draws,
          COUNT(*) AS matches
        FROM match_players mp JOIN matches m ON m.id = mp.match_id
        WHERE ${where}
        GROUP BY mp.player_id
      ), ranked AS (
        SELECT p.id, p.username, p.avatar_url, a.wins, a.losses, a.draws, a.matches, a.points,
          COALESCE(w.balance, 0) AS coins,
          ROW_NUMBER() OVER (ORDER BY a.points DESC, a.wins DESC, a.matches DESC, p.username COLLATE NOCASE ASC, p.id ASC) AS position
        FROM aggregates a JOIN players p ON p.id = a.player_id
        LEFT JOIN coin_wallets w ON w.player_id = p.id
      )`,
    };
  }

  getLeaderboard({ gameId = "global", period = "all-time", friendsOnly = false, viewerId = null,
    search = "", page = 1, pageSize = 20 } = {}) {
    const safeSearch = typeof search === "string" ? search.trim().slice(0, 40) : "";
    const cte = this.leaderboardCte({ gameId, period, friendsOnly: Boolean(friendsOnly), viewerId, search: "" });
    const safePage = Number.isInteger(page) ? Math.max(1, page) : 1;
    const safePageSize = Number.isInteger(pageSize) ? Math.min(50, Math.max(1, pageSize)) : 20;
    const searchClause = safeSearch ? "WHERE username LIKE ? ESCAPE '\\'" : "";
    const searchPattern = safeSearch.replace(/[\\%_]/g, "\\$&");
    const entries = this.db.prepare(`${cte.sql} SELECT *, ROUND(wins * 100.0 / matches, 1) AS winPercentage
      FROM ranked ${searchClause} ORDER BY position LIMIT ? OFFSET ?`)
      .all(...cte.params, ...(safeSearch ? [`%${searchPattern}%`] : []), safePageSize, (safePage - 1) * safePageSize);
    const count = this.db.prepare(`${cte.sql} SELECT COUNT(*) AS total FROM ranked ${searchClause}`)
      .get(...cte.params, ...(safeSearch ? [`%${searchPattern}%`] : []));
    const currentPlayer = viewerId
      ? this.db.prepare(`${cte.sql} SELECT *, ROUND(wins * 100.0 / matches, 1) AS winPercentage FROM ranked WHERE id = ?`)
        .get(...cte.params, viewerId)
      : null;
    return {
      gameId,
      period,
      periodStart: cte.start,
      page: safePage,
      pageSize: safePageSize,
      total: count.total,
      entries: this.decoratePlayerRows(entries.map((row) => ({ ...row, winPercentage: row.winPercentage }))),
      currentPlayer: currentPlayer ? this.decoratePlayerRows([currentPlayer])[0] : null,
    };
  }

  getFriendIds(playerId) {
    return this.db.prepare(`SELECT CASE WHEN player_low_id = ? THEN player_high_id ELSE player_low_id END AS friend_id
      FROM friendships WHERE (player_low_id = ? OR player_high_id = ?) AND status = 'accepted'`)
      .all(playerId, playerId, playerId).map(({ friend_id }) => friend_id);
  }

  getRelatedPlayerIds(playerId) {
    return this.db.prepare(`SELECT CASE WHEN player_low_id = ? THEN player_high_id ELSE player_low_id END AS player_id
      FROM friendships WHERE (player_low_id = ? OR player_high_id = ?)
        AND status IN ('pending', 'accepted')`)
      .all(playerId, playerId, playerId).map(({ player_id }) => player_id);
  }

  areFriends(playerId, otherPlayerId) {
    return Boolean(this.db.prepare(`SELECT 1 FROM friendships WHERE status = 'accepted'
      AND ((player_low_id = ? AND player_high_id = ?) OR (player_low_id = ? AND player_high_id = ?))`)
      .get(playerId, otherPlayerId, otherPlayerId, playerId));
  }

  updateLastSeen(playerId, timestamp = this.now()) {
    this.db.prepare("UPDATE players SET last_seen_at = ? WHERE id = ?").run(timestamp, playerId);
  }

  getLastSeen(playerId) {
    return this.db.prepare("SELECT last_seen_at AS lastSeenAt FROM players WHERE id = ?")
      .get(playerId)?.lastSeenAt ?? null;
  }

  searchPlayers(playerId, query, limit = 20) {
    if (typeof query !== "string") throw new AccountError("INVALID_SEARCH", "Enter a username to search.");
    const safeQuery = query.trim().slice(0, 40);
    if (safeQuery.length < 2) return [];
    const escaped = safeQuery.replace(/[\\%_]/g, "\\$&");
    return this.db.prepare(`SELECT p.id, p.username, p.avatar_url, f.id AS requestId,
        p.last_seen_at AS lastSeenAt,
        CASE
          WHEN f.status = 'accepted' THEN 'accepted'
          WHEN f.status = 'pending' AND f.sender_id = ? THEN 'outgoing'
          WHEN f.status = 'pending' THEN 'incoming'
          ELSE 'none'
        END AS friendship
      FROM players p
      LEFT JOIN friendships f ON f.player_low_id = CASE WHEN p.id < ? THEN p.id ELSE ? END
        AND f.player_high_id = CASE WHEN p.id < ? THEN ? ELSE p.id END
        AND f.status IN ('pending', 'accepted')
      WHERE p.id <> ? AND p.username LIKE ? ESCAPE '\\'
      ORDER BY p.username COLLATE NOCASE LIMIT ?`)
      .all(playerId, playerId, playerId, playerId, playerId, playerId, `%${escaped}%`, Math.min(50, Math.max(1, limit)))
      .map((player) => this.decoratePlayerRows([player])[0]);
  }

  getWallet(playerId) {
    const row = this.db.prepare(`SELECT COALESCE(w.balance, 0) AS balance FROM players p
      LEFT JOIN coin_wallets w ON w.player_id = p.id WHERE p.id = ?`).get(playerId);
    if (!row) throw new AccountError("PLAYER_NOT_FOUND", "That player could not be found.");
    return { playerId, balance: row.balance };
  }

  getEquippedItemsForPlayers(playerIds) {
    const ids = [...new Set(playerIds.filter((id) => typeof id === "string" && id))];
    const result = new Map(ids.map((id) => [id, {}]));
    if (!ids.length) return result;
    const placeholders = ids.map(() => "?").join(", ");
    const rows = this.db.prepare(`SELECT player_id AS playerId, item_id AS itemId
      FROM player_equipped_items WHERE player_id IN (${placeholders})`).all(...ids);
    for (const row of rows) {
      const item = getShopItem(row.itemId);
      if (item) result.get(row.playerId)[item.category] = item;
    }
    return result;
  }

  getPlayerCustomization(playerId) {
    return this.getEquippedItemsForPlayers([playerId]).get(playerId) ?? {};
  }

  decoratePlayerRows(players) {
    const customizationById = this.getEquippedItemsForPlayers(players.map((player) => player.id));
    return players.map((player) => {
      const { avatar_url: avatarUrlFromDb, ...rest } = player;
      return {
        ...rest,
        avatarUrl: player.avatarUrl ?? avatarUrlFromDb ?? null,
        customization: customizationById.get(player.id) ?? {},
      };
    });
  }

  getShopSnapshot(playerId) {
    const wallet = this.getWallet(playerId);
    const inventoryRows = this.db.prepare(`SELECT item_id AS itemId, purchased_at AS purchasedAt
      FROM player_inventory WHERE player_id = ? ORDER BY purchased_at DESC, item_id`).all(playerId);
    const inventory = inventoryRows.map((row) => ({ ...getShopItem(row.itemId), purchasedAt: row.purchasedAt }));
    const ownedIds = new Set(inventoryRows.map(({ itemId }) => itemId));
    const equipped = this.getPlayerCustomization(playerId);
    const equippedIds = new Set(Object.values(equipped).map(({ id }) => id));
    return {
      wallet,
      categories: SHOP_CATEGORIES,
      catalog: SHOP_ITEMS.map((item) => ({ ...item, owned: ownedIds.has(item.id), equipped: equippedIds.has(item.id) })),
      inventory,
      equipped,
      dailyChallenges: this.getDailyChallenges(playerId),
      milestones: this.getMilestones(playerId),
    };
  }

  purchaseShopItem(playerId, itemId) {
    const item = getShopItem(itemId);
    if (!item) throw new AccountError("ITEM_NOT_FOUND", "That shop item is unavailable.");
    const purchasedAt = this.now();
    const transaction = this.db.transaction(() => {
      const wallet = this.db.prepare("SELECT balance FROM coin_wallets WHERE player_id = ?").get(playerId);
      if (!wallet) throw new AccountError("PLAYER_NOT_FOUND", "That player could not be found.");
      if (this.db.prepare("SELECT 1 FROM player_inventory WHERE player_id = ? AND item_id = ?").get(playerId, item.id)) {
        throw new AccountError("ITEM_OWNED", "You already own this item.");
      }
      if (wallet.balance < item.price) throw new AccountError("INSUFFICIENT_COINS", "You do not have enough coins for this item.");
      this.db.prepare("INSERT INTO player_inventory(player_id, item_id, purchased_at) VALUES (?, ?, ?)")
        .run(playerId, item.id, purchasedAt);
      this.db.prepare(`UPDATE coin_wallets SET balance = balance - ?, updated_at = ?
        WHERE player_id = ? AND balance >= ?`).run(item.price, purchasedAt, playerId, item.price);
      const balanceAfter = this.db.prepare("SELECT balance FROM coin_wallets WHERE player_id = ?").get(playerId).balance;
      this.db.prepare(`INSERT INTO coin_economy_transactions
        (id, player_id, item_id, delta, reason, source_key, balance_after, created_at)
        VALUES (?, ?, ?, ?, 'shop_purchase', ?, ?, ?)`)
        .run(randomUUID(), playerId, item.id, -item.price, `purchase:${item.id}`, balanceAfter, purchasedAt);
      return { wallet: { playerId, balance: balanceAfter }, item };
    });
    return transaction.immediate();
  }

  equipShopItem(playerId, itemId) {
    const item = getShopItem(itemId);
    if (!item) throw new AccountError("ITEM_NOT_FOUND", "That shop item is unavailable.");
    const equippedAt = this.now();
    const transaction = this.db.transaction(() => {
      if (!this.db.prepare("SELECT 1 FROM player_inventory WHERE player_id = ? AND item_id = ?").get(playerId, itemId)) {
        throw new AccountError("ITEM_NOT_OWNED", "Purchase this item before equipping it.");
      }
      this.db.prepare(`INSERT INTO player_equipped_items(player_id, category, item_id, equipped_at)
        VALUES (?, ?, ?, ?) ON CONFLICT(player_id, category) DO UPDATE SET
        item_id = excluded.item_id, equipped_at = excluded.equipped_at`)
        .run(playerId, item.category, item.id, equippedAt);
      return this.getPlayerCustomization(playerId);
    });
    return { customization: transaction.immediate() };
  }

  ownsShopItem(playerId, itemId) {
    return Boolean(getShopItem(itemId)
      && this.db.prepare("SELECT 1 FROM player_inventory WHERE player_id = ? AND item_id = ?").get(playerId, itemId));
  }

  getDailyChallenges(playerId) {
    const now = this.now();
    const date = utcDateKey(now);
    const start = Date.parse(`${date}T00:00:00.000Z`);
    const progress = this.db.prepare(`SELECT COUNT(*) AS matches,
        COALESCE(SUM(mp.outcome = 'win'), 0) AS wins
      FROM match_players mp JOIN matches m ON m.id = mp.match_id
      WHERE mp.player_id = ? AND m.finished_at >= ? AND m.finished_at <= ?`)
      .get(playerId, start, now);
    const claims = new Set(this.db.prepare(`SELECT source_key FROM coin_economy_transactions
      WHERE player_id = ? AND reason = 'daily_challenge' AND source_key LIKE ?`)
      .all(playerId, `daily:${date}:%`).map(({ source_key: sourceKey }) => sourceKey));
    return DAILY_CHALLENGE_DEFINITIONS.map((challenge) => {
      const current = progress[challenge.metric];
      const claimed = claims.has(`daily:${date}:${challenge.id}`);
      return { ...challenge, date, progress: current, claimed, available: current >= challenge.target && !claimed };
    });
  }

  claimDailyChallenge(playerId, challengeId) {
    const challenge = DAILY_CHALLENGE_DEFINITIONS.find(({ id }) => id === challengeId);
    if (!challenge) throw new AccountError("CHALLENGE_NOT_FOUND", "That daily challenge is unavailable.");
    const now = this.now();
    const date = utcDateKey(now);
    const sourceKey = `daily:${date}:${challenge.id}`;
    const transaction = this.db.transaction(() => {
      const start = Date.parse(`${date}T00:00:00.000Z`);
      const progress = this.db.prepare(`SELECT COUNT(*) AS matches,
          COALESCE(SUM(mp.outcome = 'win'), 0) AS wins
        FROM match_players mp JOIN matches m ON m.id = mp.match_id
        WHERE mp.player_id = ? AND m.finished_at >= ? AND m.finished_at <= ?`)
        .get(playerId, start, now);
      if (progress[challenge.metric] < challenge.target) {
        throw new AccountError("CHALLENGE_INCOMPLETE", "Complete the challenge in multiplayer matches before claiming it.");
      }
      if (this.db.prepare("SELECT 1 FROM coin_economy_transactions WHERE player_id = ? AND source_key = ?").get(playerId, sourceKey)) {
        throw new AccountError("REWARD_CLAIMED", "You already claimed this daily challenge.");
      }
      this.db.prepare("UPDATE coin_wallets SET balance = balance + ?, updated_at = ? WHERE player_id = ?")
        .run(challenge.reward, now, playerId);
      const balanceAfter = this.db.prepare("SELECT balance FROM coin_wallets WHERE player_id = ?").get(playerId)?.balance;
      if (!Number.isInteger(balanceAfter)) throw new AccountError("PLAYER_NOT_FOUND", "That player could not be found.");
      this.db.prepare(`INSERT INTO coin_economy_transactions
        (id, player_id, item_id, delta, reason, source_key, balance_after, created_at)
        VALUES (?, ?, NULL, ?, 'daily_challenge', ?, ?, ?)`)
        .run(randomUUID(), playerId, challenge.reward, sourceKey, balanceAfter, now);
      return { wallet: { playerId, balance: balanceAfter }, challenge: { ...challenge, date } };
    });
    return transaction.immediate();
  }

  getMilestones(playerId) {
    const totals = this.db.prepare(`SELECT COALESCE(wins, 0) AS wins, COALESCE(matches, 0) AS matches
      FROM ranking_totals WHERE player_id = ? AND scope_id = 'global'`).get(playerId) ?? { wins: 0, matches: 0 };
    const claims = new Set(this.db.prepare(`SELECT source_key FROM coin_economy_transactions
      WHERE player_id = ? AND reason = 'milestone_reward'`).all(playerId).map(({ source_key: sourceKey }) => sourceKey));
    return MILESTONE_DEFINITIONS.map((milestone) => {
      const progress = totals[milestone.metric];
      const claimed = claims.has(`milestone:${milestone.id}`);
      return { ...milestone, progress, claimed, available: progress >= milestone.target && !claimed };
    });
  }

  claimMilestone(playerId, milestoneId) {
    const milestone = MILESTONE_DEFINITIONS.find(({ id }) => id === milestoneId);
    if (!milestone) throw new AccountError("MILESTONE_NOT_FOUND", "That milestone is unavailable.");
    const now = this.now();
    const sourceKey = `milestone:${milestone.id}`;
    const transaction = this.db.transaction(() => {
      const totals = this.db.prepare(`SELECT COALESCE(wins, 0) AS wins, COALESCE(matches, 0) AS matches
        FROM ranking_totals WHERE player_id = ? AND scope_id = 'global'`).get(playerId) ?? { wins: 0, matches: 0 };
      if (totals[milestone.metric] < milestone.target) {
        throw new AccountError("MILESTONE_INCOMPLETE", "Reach the milestone in completed multiplayer matches before claiming it.");
      }
      if (this.db.prepare("SELECT 1 FROM coin_economy_transactions WHERE player_id = ? AND source_key = ?").get(playerId, sourceKey)) {
        throw new AccountError("REWARD_CLAIMED", "You already claimed this milestone.");
      }
      this.db.prepare("UPDATE coin_wallets SET balance = balance + ?, updated_at = ? WHERE player_id = ?")
        .run(milestone.reward, now, playerId);
      const balanceAfter = this.db.prepare("SELECT balance FROM coin_wallets WHERE player_id = ?").get(playerId)?.balance;
      if (!Number.isInteger(balanceAfter)) throw new AccountError("PLAYER_NOT_FOUND", "That player could not be found.");
      this.db.prepare(`INSERT INTO coin_economy_transactions
        (id, player_id, item_id, delta, reason, source_key, balance_after, created_at)
        VALUES (?, ?, NULL, ?, 'milestone_reward', ?, ?, ?)`)
        .run(randomUUID(), playerId, milestone.reward, sourceKey, balanceAfter, now);
      return { wallet: { playerId, balance: balanceAfter }, milestone };
    });
    return transaction.immediate();
  }

  getCoinHistory(playerId, limit = 50) {
    const rows = this.db.prepare(`SELECT * FROM (
        SELECT ct.id, ct.player_id AS playerId, ct.match_id AS matchId, ct.coins, ct.reason,
          ct.created_at AS createdAt, ct.balance_after AS balanceAfter, m.game_id AS gameId,
          opponent.id AS opponentId, opponent.username AS opponentUsername, NULL AS itemId
        FROM coin_transactions ct JOIN matches m ON m.id = ct.match_id
        JOIN match_players mine ON mine.match_id = ct.match_id AND mine.player_id = ct.player_id
        JOIN players opponent ON opponent.id = mine.opponent_id WHERE ct.player_id = ?
        UNION ALL
        SELECT et.id, et.player_id AS playerId, NULL AS matchId, et.delta AS coins, et.reason,
          et.created_at AS createdAt, et.balance_after AS balanceAfter, NULL AS gameId,
          NULL AS opponentId, NULL AS opponentUsername, et.item_id AS itemId
        FROM coin_economy_transactions et WHERE et.player_id = ?
      ) ORDER BY createdAt DESC, id DESC LIMIT ?`)
      .all(playerId, playerId, Math.min(100, Math.max(1, Number.isInteger(limit) ? limit : 50)));
    return rows.map((row) => ({ ...row, itemName: getShopItem(row.itemId)?.name ?? null }));
  }

  getCoinLeaderboard({ viewerId = null, search = "", page = 1, pageSize = 20 } = {}) {
    const safePage = Number.isInteger(page) ? Math.min(1_000_000, Math.max(1, page)) : 1;
    const safePageSize = Number.isInteger(pageSize) ? Math.min(50, Math.max(1, pageSize)) : 20;
    const safeSearch = typeof search === "string" ? search.trim().slice(0, 40) : "";
    const searchClause = safeSearch ? "WHERE username LIKE ? ESCAPE '\\'" : "";
    const searchPattern = safeSearch.replace(/[\\%_]/g, "\\$&");
    const ranked = `WITH ranked AS (
      SELECT p.id, p.username, p.avatar_url, COALESCE(w.balance, 0) AS coins,
        ROW_NUMBER() OVER (ORDER BY COALESCE(w.balance, 0) DESC, p.username COLLATE NOCASE ASC, p.id ASC) AS position
      FROM players p LEFT JOIN coin_wallets w ON w.player_id = p.id
    )`;
    const searchParams = safeSearch ? [`%${searchPattern}%`] : [];
    const entries = this.db.prepare(`${ranked} SELECT *, COUNT(*) OVER() AS total FROM ranked
      ${searchClause} ORDER BY position LIMIT ? OFFSET ?`)
      .all(...searchParams, safePageSize, (safePage - 1) * safePageSize);
    const total = entries[0]?.total ?? this.db.prepare(`${ranked} SELECT COUNT(*) AS total FROM ranked ${searchClause}`)
      .get(...searchParams).total;
    const currentPlayer = viewerId
      ? this.db.prepare(`${ranked} SELECT * FROM ranked WHERE id = ?`).get(viewerId)
      : null;
    return {
      page: safePage,
      pageSize: safePageSize,
      total,
      entries: this.decoratePlayerRows(entries.map(({ total: _total, ...entry }) => entry)),
      currentPlayer: currentPlayer ? this.decoratePlayerRows([currentPlayer])[0] : null,
    };
  }

  getFriends(playerId) {
    const friends = this.db.prepare(`SELECT f.id AS friendshipId, p.id, p.username, p.avatar_url,
        p.last_seen_at AS lastSeenAt, f.accepted_at AS acceptedAt
      FROM friendships f JOIN players p ON p.id = CASE WHEN f.player_low_id = ? THEN f.player_high_id ELSE f.player_low_id END
      WHERE (f.player_low_id = ? OR f.player_high_id = ?) AND f.status = 'accepted'
      ORDER BY p.username COLLATE NOCASE`).all(playerId, playerId, playerId);
    const incoming = this.db.prepare(`SELECT f.id AS requestId, p.id AS playerId, p.username, p.avatar_url,
        p.last_seen_at AS lastSeenAt, f.created_at AS createdAt
      FROM friendships f JOIN players p ON p.id = f.sender_id
      WHERE f.receiver_id = ? AND f.status = 'pending'
      ORDER BY f.created_at DESC`).all(playerId);
    const outgoing = this.db.prepare(`SELECT f.id AS requestId, p.id AS playerId, p.username, p.avatar_url,
        p.last_seen_at AS lastSeenAt, f.created_at AS createdAt
      FROM friendships f JOIN players p ON p.id = CASE WHEN f.player_low_id = ? THEN f.player_high_id ELSE f.player_low_id END
      WHERE (f.player_low_id = ? OR f.player_high_id = ?) AND f.status = 'pending' AND f.sender_id = ?
      ORDER BY f.created_at DESC`).all(playerId, playerId, playerId, playerId);
    return {
      friends: friends.map((friend) => this.decoratePlayerRows([friend])[0]),
      incoming: incoming.map((request) => this.decoratePlayerRows([{ ...request, id: request.playerId }])[0]),
      outgoing: outgoing.map((request) => this.decoratePlayerRows([{ ...request, id: request.playerId }])[0]),
    };
  }

  requestFriend(playerId, targetId) {
    if (typeof targetId !== "string" || targetId === playerId) {
      throw new AccountError("INVALID_FRIEND", "Choose another registered player.");
    }
    if (!this.db.prepare("SELECT 1 FROM players WHERE id = ?").get(targetId)) {
      throw new AccountError("PLAYER_NOT_FOUND", "That player could not be found.");
    }
    const low = playerId < targetId ? playerId : targetId;
    const high = playerId < targetId ? targetId : playerId;
    const existing = this.db.prepare("SELECT * FROM friendships WHERE player_low_id = ? AND player_high_id = ?")
      .get(low, high);
    if (existing?.status === "accepted") return { status: "accepted", friendshipId: existing.id, created: false };
    if (existing?.status === "pending") {
      if (existing.sender_id !== playerId) {
        const now = this.now();
        this.db.prepare("UPDATE friendships SET status = 'accepted', accepted_at = ?, updated_at = ? WHERE id = ?")
          .run(now, now, existing.id);
        return { status: "accepted", friendshipId: existing.id, created: false };
      }
      return { status: "pending", friendshipId: existing.id, created: false };
    }
    const now = this.now();
    if (existing) {
      this.db.prepare(`UPDATE friendships SET sender_id = ?, receiver_id = ?, status = 'pending',
        created_at = ?, updated_at = ?, accepted_at = NULL WHERE id = ?`)
        .run(playerId, targetId, now, now, existing.id);
      return { status: "pending", friendshipId: existing.id, created: true };
    }
    const id = randomUUID();
    this.db.prepare(`INSERT INTO friendships(id, player_low_id, player_high_id, sender_id, receiver_id,
      status, created_at, updated_at, accepted_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, NULL)`)
      .run(id, low, high, playerId, targetId, now, now);
    return { status: "pending", friendshipId: id, created: true };
  }

  acceptFriend(playerId, requestId) {
    const request = this.db.prepare("SELECT * FROM friendships WHERE id = ? AND receiver_id = ? AND status = 'pending'")
      .get(requestId, playerId);
    if (!request) throw new AccountError("REQUEST_NOT_FOUND", "That friend request is no longer available.");
    const acceptedAt = this.now();
    this.db.prepare("UPDATE friendships SET status = 'accepted', accepted_at = ?, updated_at = ? WHERE id = ?")
      .run(acceptedAt, acceptedAt, request.id);
    return {
      status: "accepted",
      friendshipId: request.id,
      playerId: request.sender_id,
    };
  }

  cancelFriendRequest(playerId, requestId) {
    const request = this.db.prepare("SELECT * FROM friendships WHERE id = ? AND sender_id = ? AND status = 'pending'")
      .get(requestId, playerId);
    if (!request) throw new AccountError("REQUEST_NOT_FOUND", "That sent request is no longer available.");
    this.db.prepare("UPDATE friendships SET status = 'cancelled', updated_at = ? WHERE id = ?")
      .run(this.now(), request.id);
    return { status: "cancelled", friendshipId: request.id, playerId: request.receiver_id };
  }

  declineFriendRequest(playerId, requestId) {
    const request = this.db.prepare("SELECT * FROM friendships WHERE id = ? AND receiver_id = ? AND status = 'pending'")
      .get(requestId, playerId);
    if (!request) throw new AccountError("REQUEST_NOT_FOUND", "That incoming request is no longer available.");
    this.db.prepare("UPDATE friendships SET status = 'declined', updated_at = ? WHERE id = ?")
      .run(this.now(), request.id);
    return { status: "declined", friendshipId: request.id, playerId: request.sender_id };
  }

  removeFriend(playerId, friendshipId) {
    const relation = this.db.prepare("SELECT player_low_id, player_high_id FROM friendships WHERE id = ? AND status = 'accepted' AND (player_low_id = ? OR player_high_id = ?)")
      .get(friendshipId, playerId, playerId);
    if (!relation) throw new AccountError("FRIEND_NOT_FOUND", "That friend connection could not be found.");
    const result = this.db.prepare("UPDATE friendships SET status = 'removed', updated_at = ? WHERE id = ? AND status = 'accepted' AND (player_low_id = ? OR player_high_id = ?)")
      .run(this.now(), friendshipId, playerId, playerId);
    if (!result.changes) throw new AccountError("FRIEND_NOT_FOUND", "That friend connection could not be found.");
    return { removed: true, friendshipId, playerId: relation.player_low_id === playerId ? relation.player_high_id : relation.player_low_id };
  }

  getRecentMatches(playerId, limit = 12) {
    return this.db.prepare(`SELECT m.id, m.game_id AS gameId, m.finished_at AS finishedAt, m.details_json AS detailsJson,
        mine.outcome, mine.points, opponent.id AS opponentId, opponent.username AS opponentUsername, opponent.avatar_url AS opponentAvatarUrl
      FROM match_players mine JOIN matches m ON m.id = mine.match_id
      JOIN players opponent ON opponent.id = mine.opponent_id
      WHERE mine.player_id = ? ORDER BY m.finished_at DESC, m.id DESC LIMIT ?`)
      .all(playerId, Math.min(30, Math.max(1, limit)))
      .map(({ detailsJson: savedDetails, ...match }) => ({ ...match, details: JSON.parse(savedDetails) }));
  }

  getProfile(playerId, viewerId = null) {
    const player = this.db.prepare(`SELECT p.*, COALESCE(w.balance, 0) AS coins
      FROM players p LEFT JOIN coin_wallets w ON w.player_id = p.id WHERE p.id = ?`).get(playerId);
    if (!player) throw new AccountError("PLAYER_NOT_FOUND", "That player could not be found.");
    const totals = this.db.prepare("SELECT * FROM ranking_totals WHERE player_id = ? ORDER BY scope_id")
      .all(playerId);
    const global = totals.find(({ scope_id }) => scope_id === "global") ?? {
      wins: 0, losses: 0, draws: 0, matches: 0, points: 0,
    };
    const gameStats = totals.filter(({ scope_id }) => scope_id !== "global").map((row) => ({
      gameId: row.scope_id,
      wins: row.wins,
      losses: row.losses,
      draws: row.draws,
      matches: row.matches,
      points: row.points,
      winPercentage: row.matches ? Number((row.wins * 100 / row.matches).toFixed(1)) : 0,
    }));
    const favourite = this.db.prepare(`SELECT game_id AS gameId, COUNT(*) AS matches FROM matches m
      JOIN match_players mp ON mp.match_id = m.id WHERE mp.player_id = ? GROUP BY game_id
      ORDER BY matches DESC, game_id ASC LIMIT 1`).get(playerId);
    let friendship = { status: "none", requestId: null };
    if (viewerId && viewerId !== playerId) {
      const low = viewerId < playerId ? viewerId : playerId;
      const high = viewerId < playerId ? playerId : viewerId;
      const relation = this.db.prepare("SELECT id, status, sender_id FROM friendships WHERE player_low_id = ? AND player_high_id = ?")
        .get(low, high);
      if (relation?.status === "accepted") friendship = { status: "accepted", requestId: relation.id };
      else if (relation?.status === "pending") friendship = {
        status: relation.sender_id === viewerId ? "outgoing" : "incoming",
        requestId: relation.id,
      };
    }
    const ranking = this.getLeaderboard({ gameId: "global", period: "all-time", viewerId: playerId, pageSize: 1 }).currentPlayer;
    const level = Math.floor(global.points / 100) + 1;
    return {
      player: { ...publicPlayer(player), customization: this.getPlayerCustomization(playerId) },
      ranking: ranking?.position ?? null,
      level,
      levelProgress: global.points % 100,
      coins: player.coins,
      totals: {
        wins: global.wins,
        losses: global.losses,
        draws: global.draws,
        matches: global.matches,
        winPercentage: global.matches ? Number((global.wins * 100 / global.matches).toFixed(1)) : 0,
        points: global.points,
      },
      favouriteGameId: favourite?.gameId ?? null,
      recentMatches: this.getRecentMatches(playerId),
      gameStats,
      friendship,
    };
  }
}

export function defaultDatabasePath() {
  return resolve("./data/offazgame.sqlite");
}
