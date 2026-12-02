import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { PGlite } from "@electric-sql/pglite";
import { PlayerStore } from "../src/playerStore.js";
import { PostgresSchemaMismatchError, verifyPostgresSchema } from "../src/postgresSchemaVerification.js";
import {
  MIGRATION_TABLES,
  MigrationExecutionError,
  createPostgresMigrationClientConfig,
  migrateSqliteToPostgres,
  openValidatedSqliteSource,
  writeVerificationReport,
} from "../src/sqlitePostgresMigration.js";

const SCHEMA_SQL = readFileSync(new URL("../migrations/postgres/001_initial_schema.sql", import.meta.url), "utf8");

test("migration mappings cover every canonical SQLite column and primary key", () => {
  const store = new PlayerStore(":memory:");
  try {
    for (const table of MIGRATION_TABLES) {
      const columns = store.db.pragma(`table_xinfo("${table.name}")`);
      assert.deepEqual(
        [...table.columns].sort(),
        columns.map(({ name }) => name).sort(),
        `${table.name} migration columns`,
      );
      assert.deepEqual(
        table.primaryKey,
        columns.filter(({ pk }) => pk > 0).sort((left, right) => left.pk - right.pk).map(({ name }) => name),
        `${table.name} migration primary key`,
      );
    }
  } finally {
    store.close();
  }
});

test("remote PostgreSQL migration connections always verify TLS certificates", () => {
  const config = createPostgresMigrationClientConfig(
    "postgresql://migration:synthetic-password@db.example.invalid:5432/offazgame",
    true,
  );
  assert.deepEqual(config.ssl, { rejectUnauthorized: true });

  const verifyFullConfig = createPostgresMigrationClientConfig(
    "postgresql://migration:synthetic-password@db.example.invalid:5432/offazgame?sslmode=verify-full",
    true,
  );
  assert.deepEqual(verifyFullConfig.ssl, { rejectUnauthorized: true });
  assert.doesNotMatch(verifyFullConfig.connectionString, /sslmode/i);
});

test("SQLite source validator checks primary keys, column metadata, and table settings", (t) => {
  const cases = [
    {
      label: "primary key",
      table: "matches",
      createSql: `CREATE TABLE matches (
        id TEXT, game_id TEXT NOT NULL, finished_at INTEGER NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('won', 'draw')),
        details_json TEXT NOT NULL DEFAULT '{}'
      );
      CREATE INDEX matches_finished_idx ON matches(finished_at, game_id)`,
      messageFragments: ["matches", "primary key"],
    },
    {
      label: "declared type",
      table: "matches",
      createSql: `CREATE TABLE matches (
        id TEXT PRIMARY KEY, game_id TEXT NOT NULL, finished_at TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('won', 'draw')),
        details_json TEXT NOT NULL DEFAULT '{}'
      );
      CREATE INDEX matches_finished_idx ON matches(finished_at, game_id)`,
      messageFragments: ["matches", "finished_at", "declared type"],
    },
    {
      label: "nullability",
      table: "matches",
      createSql: `CREATE TABLE matches (
        id TEXT PRIMARY KEY, game_id TEXT NOT NULL, finished_at INTEGER NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('won', 'draw')), details_json TEXT DEFAULT '{}'
      );
      CREATE INDEX matches_finished_idx ON matches(finished_at, game_id)`,
      messageFragments: ["matches", "details_json", "nullability"],
    },
    {
      label: "default",
      table: "matches",
      createSql: `CREATE TABLE matches (
        id TEXT PRIMARY KEY, game_id TEXT NOT NULL, finished_at INTEGER NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('won', 'draw')), details_json TEXT NOT NULL
      );
      CREATE INDEX matches_finished_idx ON matches(finished_at, game_id)`,
      messageFragments: ["matches", "details_json", "default"],
    },
    {
      label: "foreign key",
      table: "sessions",
      createSql: `CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        player_id TEXT NOT NULL REFERENCES players(id) ON DELETE RESTRICT,
        expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE INDEX sessions_player_idx ON sessions(player_id)`,
      messageFragments: ["sessions", "foreign-key"],
    },
    {
      label: "unique constraint",
      table: "players",
      createSql: `CREATE TABLE players (
        id TEXT PRIMARY KEY, username TEXT NOT NULL, username_key TEXT NOT NULL,
        password_salt TEXT NOT NULL, password_hash TEXT NOT NULL, avatar_url TEXT,
        last_seen_at INTEGER, created_at INTEGER NOT NULL
      )`,
      messageFragments: ["players", "unique constraints"],
    },
    {
      label: "CHECK constraint",
      table: "matches",
      createSql: `CREATE TABLE matches (
        id TEXT PRIMARY KEY, game_id TEXT NOT NULL, finished_at INTEGER NOT NULL,
        status TEXT NOT NULL, details_json TEXT NOT NULL DEFAULT '{}'
      );
      CREATE INDEX matches_finished_idx ON matches(finished_at, game_id)`,
      messageFragments: ["matches", "CHECK constraints"],
    },
    {
      label: "incorrect CHECK constraint",
      table: "matches",
      createSql: `CREATE TABLE matches (
        id TEXT PRIMARY KEY, game_id TEXT NOT NULL, finished_at INTEGER NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('won', 'draw', 'cancelled')),
        details_json TEXT NOT NULL DEFAULT '{}'
      );
      CREATE INDEX matches_finished_idx ON matches(finished_at, game_id)`,
      messageFragments: ["matches", "CHECK constraints"],
    },
    {
      label: "table storage options",
      table: "player_inventory",
      createSql: `CREATE TABLE player_inventory (
        player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        item_id TEXT NOT NULL, purchased_at INTEGER NOT NULL,
        PRIMARY KEY(player_id, item_id)
      ) WITHOUT ROWID;
      CREATE INDEX player_inventory_player_idx ON player_inventory(player_id, purchased_at DESC)`,
      messageFragments: ["player_inventory", "storage options"],
    },
  ];

  for (const item of cases) {
    const sqlitePath = createSourceFixture(t, (database) => {
      recreateSqliteTable(database, item.table, item.createSql);
    });
    assertSourceValidationError(sqlitePath, {
      code: "SQLITE_SCHEMA_MISMATCH",
      messageFragments: item.messageFragments,
    });
  }

  const missingIndexPath = createSourceFixture(t, (database) => {
    database.exec("DROP INDEX sessions_player_idx");
  });
  assertSourceValidationError(missingIndexPath, {
    code: "SQLITE_SCHEMA_MISMATCH",
    messageFragments: ["sessions", "indexes"],
  });

  const incorrectIndexPath = createSourceFixture(t, (database) => {
    database.exec("DROP INDEX sessions_player_idx");
    database.exec("CREATE INDEX sessions_player_idx ON sessions(expires_at)");
  });
  assertSourceValidationError(incorrectIndexPath, {
    code: "SQLITE_SCHEMA_MISMATCH",
    messageFragments: ["sessions", "indexes"],
  });
});

test("SQLite source validator rejects unexpected tables, views, and triggers", (t) => {
  const tablePath = createSourceFixture(t, (database) => {
    database.exec("CREATE TABLE backup_metadata(payload TEXT NOT NULL)");
  });
  assertSourceValidationError(tablePath, {
    code: "SQLITE_SCHEMA_MISMATCH",
    messageFragments: ["application tables"],
  });

  const sqliteNamedTablePath = createSourceFixture(t, (database) => {
    database.exec("CREATE TABLE sqliteBackup(payload TEXT NOT NULL)");
  });
  assertSourceValidationError(sqliteNamedTablePath, {
    code: "SQLITE_SCHEMA_MISMATCH",
    messageFragments: ["application tables"],
  });

  const viewPath = createSourceFixture(t, (database) => {
    database.exec("CREATE VIEW player_summary AS SELECT id, username FROM players");
  });
  assertSourceValidationError(viewPath, {
    code: "SQLITE_UNEXPECTED_OBJECT",
    messageFragments: ["views", "player_summary"],
  });

  const triggerPath = createSourceFixture(t, (database) => {
    database.exec(`CREATE TRIGGER prevent_player_updates
      BEFORE UPDATE ON players BEGIN
        SELECT RAISE(IGNORE);
      END`);
  });
  assertSourceValidationError(triggerPath, {
    code: "SQLITE_UNEXPECTED_OBJECT",
    messageFragments: ["triggers", "prevent_player_updates"],
  });

  const internalPath = createSourceFixture(t, (database) => {
    database.exec("CREATE TABLE autoincrement_probe(id INTEGER PRIMARY KEY AUTOINCREMENT)");
  });
  assertSourceValidationError(internalPath, {
    code: "SQLITE_SCHEMA_MISMATCH",
    messageFragments: ["application tables"],
  });
});

test("SQLite source validator normalizes safe equivalent defaults", (t) => {
  const equivalentPath = createSourceFixture(t, (database) => {
    recreateSqliteTable(database, "ranking_totals", `CREATE TABLE ranking_totals (
      player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      scope_id TEXT NOT NULL,
      wins INTEGER NOT NULL DEFAULT (0),
      losses INTEGER NOT NULL DEFAULT (0),
      draws INTEGER NOT NULL DEFAULT (0),
      matches INTEGER NOT NULL DEFAULT (0),
      points INTEGER NOT NULL DEFAULT (0),
      PRIMARY KEY(player_id, scope_id)
    )`);
  });
  const source = openValidatedSqliteSource(equivalentPath);
  source.db.close();

  const differentPath = createSourceFixture(t, (database) => {
    recreateSqliteTable(database, "matches", `CREATE TABLE matches (
      id TEXT PRIMARY KEY, game_id TEXT NOT NULL, finished_at INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('won', 'draw')),
      details_json TEXT NOT NULL DEFAULT '{"different":true}'
    );
    CREATE INDEX matches_finished_idx ON matches(finished_at, game_id)`);
  });
  assertSourceValidationError(differentPath, {
    code: "SQLITE_SCHEMA_MISMATCH",
    messageFragments: ["matches", "details_json", "default"],
  });
});

test("SQLite source validator reports NULL PostgreSQL-required values by rowid", (t) => {
  const sqlitePath = createSourceFixture(t, (database) => {
    database.prepare(`INSERT INTO players
      (id, username, username_key, password_salt, password_hash, created_at)
      VALUES (NULL, ?, ?, ?, ?, ?)`)
      .run("NullId", "nullid", "salt", "hash", 1700000002000);
  });
  const database = new Database(sqlitePath, { readonly: true });
  const row = database.prepare("SELECT rowid FROM players WHERE id IS NULL").get();
  database.close();

  assertSourceValidationError(sqlitePath, {
    code: "SQLITE_DATA_INVALID",
    messageFragments: ["players.id", `rowid ${row.rowid}`, "NULL"],
  });
});

test("SQLite source validator rejects non-integer and non-text stored values before migration", (t) => {
  const integerPath = createSourceFixture(t, (database) => {
    database.prepare("UPDATE matches SET finished_at = ? WHERE id = ?").run("not-a-timestamp", "match-1");
  });
  assertSourceValidationError(integerPath, {
    code: "SQLITE_DATA_INVALID",
    messageFragments: ["matches.finished_at", "rowid", "SQLite integer"],
  });

  const textPath = createSourceFixture(t, (database) => {
    database.prepare("UPDATE players SET avatar_url = ? WHERE id = ?")
      .run(Buffer.from("not-text"), "player-1");
  });
  assertSourceValidationError(textPath, {
    code: "SQLITE_DATA_INVALID",
    messageFragments: ["players.avatar_url", "rowid", "SQLite text"],
  });

  const invalidUtf8Path = createSourceFixture(t, (database) => {
    database.exec("UPDATE players SET avatar_url = CAST(x'80' AS TEXT) WHERE id = 'player-1'");
  });
  assertSourceValidationError(invalidUtf8Path, {
    code: "SQLITE_DATA_INVALID",
    messageFragments: ["players.avatar_url", "rowid", "UTF-8"],
  });
});

test("SQLite source validator rejects unsupported database text encodings", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "offazgame-encoding-validation-test-"));
  const sqlitePath = join(directory, "fixture.sqlite");
  const database = new Database(sqlitePath);
  database.pragma("encoding = 'UTF-16le'");
  database.exec("CREATE TABLE encoding_probe (value TEXT)");
  database.close();
  t.after(() => rmSync(directory, { recursive: true, force: true }));

  assertSourceValidationError(sqlitePath, {
    code: "SQLITE_ENCODING_UNSUPPORTED",
    messageFragments: ["UTF-16LE", "UTF-8"],
  });
});

test("SQLite source validator rejects PostgreSQL-incompatible NUL and CHECK violations", (t) => {
  const nulPath = createSourceFixture(t, (database) => {
    database.prepare("UPDATE matches SET details_json = ? WHERE id = ?").run("bad\u0000json", "match-1");
  });
  assertSourceValidationError(nulPath, {
    code: "SQLITE_DATA_INVALID",
    messageFragments: ["matches.details_json", "rowid", "NUL"],
  });

  const checkPath = createSourceFixture(t, (database) => {
    database.pragma("ignore_check_constraints = ON");
    database.prepare(`INSERT INTO matches(id, game_id, finished_at, status, details_json)
      VALUES (?, ?, ?, ?, ?)`).run("invalid-status", "chess", 1700000002001, "invalid", "{}");
  });
  assertSourceValidationError(checkPath, {
    code: "SQLITE_CONSTRAINT_VIOLATION",
    messageFragments: ["CHECK constraint", "status", "IN", "failed", "matches", "rowid"],
  });
});

test("SQLite source validator reports foreign-key violations before PostgreSQL insertion", (t) => {
  const sqlitePath = createSourceFixture(t, (database) => {
    database.prepare(`INSERT INTO sessions(token_hash, player_id, expires_at, created_at)
      VALUES (?, ?, ?, ?)`).run("orphan-session", "missing-player", 1800000000000, 1700000002000);
  });
  assertSourceValidationError(sqlitePath, {
    code: "SQLITE_FOREIGN_KEY_FAILED",
    messageFragments: ["sessions.player_id", "rowid", "players.id"],
  });

  const compositePath = createSourceFixture(t, (database) => {
    database.prepare(`INSERT INTO player_equipped_items(player_id, category, item_id, equipped_at)
      VALUES (?, ?, ?, ?)`).run("missing-player", "board", "missing-item", 1700000002000);
  });
  assertSourceValidationError(compositePath, {
    code: "SQLITE_FOREIGN_KEY_FAILED",
    messageFragments: ["player_equipped_items.player_id", "player_equipped_items.item_id", "rowid", "player_inventory.player_id", "player_inventory.item_id"],
  });
});

test("remote PostgreSQL migration connections reject insecure or overriding TLS options", () => {
  const unsafeModes = ["disable", "allow", "prefer", "require", "verify-ca", "no-verify"];
  for (const mode of unsafeModes) {
    assert.throws(
      () => createPostgresMigrationClientConfig(
        "postgresql://migration:synthetic-password@db.example.invalid:5432/offazgame?sslmode=" + mode,
        true,
      ),
      { code: "DATABASE_TLS_CONFIG_INVALID" },
    );
  }

  for (const tlsOption of ["ssl=false", "sslrootcert=%2Ftmp%2Fca.pem", "uselibpqcompat=true"]) {
    assert.throws(
      () => createPostgresMigrationClientConfig(
        "postgresql://migration:synthetic-password@db.example.invalid:5432/offazgame?" + tlsOption,
        true,
      ),
      { code: "DATABASE_TLS_CONFIG_INVALID" },
    );
  }

  assert.throws(
    () => createPostgresMigrationClientConfig(
      "postgresql://migration:synthetic-password@db.example.invalid:5432/offazgame",
      false,
    ),
    { code: "REMOTE_DESTINATION_BLOCKED" },
  );
});

test("loopback PostgreSQL migration connections remain available for disposable testing", () => {
  const config = createPostgresMigrationClientConfig(
    "postgresql://migration:synthetic-password@127.0.0.1:5432/offazgame",
    false,
  );
  assert.equal(config.ssl, false);

  assert.throws(
    () => createPostgresMigrationClientConfig(
      "postgresql://migration:synthetic-password@localhost:5432/offazgame?sslmode=no-verify",
      false,
    ),
    { code: "DATABASE_TLS_CONFIG_INVALID" },
  );
});

function addFixtureData(database, extraPlayers = 0) {
  const addPlayer = database.prepare(`INSERT INTO players
    (id, username, username_key, password_salt, password_hash, avatar_url, last_seen_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  addPlayer.run("player-1", "PlayerOne", "playerone", "synthetic-salt", "synthetic-password-hash", null, 1700000000100, 1700000000000);
  addPlayer.run("player-2", "PlayerTwo", "playertwo", "synthetic-salt", "synthetic-password-hash", "https://example.invalid/avatar.png", null, 1700000000001);

  database.prepare(`INSERT INTO sessions(token_hash, player_id, expires_at, created_at)
    VALUES (?, ?, ?, ?)`).run("synthetic-session-token-hash", "player-1", 1800000000000, 1700000000002);
  database.prepare(`INSERT INTO friendships
    (id, player_low_id, player_high_id, sender_id, receiver_id, status, created_at, updated_at, accepted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run("friendship-1", "player-1", "player-2", "player-1", "player-2", "accepted", 1700000000003, 1700000000004, 1700000000004);
  database.prepare(`INSERT INTO matches(id, game_id, finished_at, status, details_json)
    VALUES (?, ?, ?, ?, ?)`)
    .run("match-1", "chess", 1700000000005, "won", '{"moves":["e2e4","e7e5"],"winner":"player-1"}');
  database.prepare(`INSERT INTO match_players(match_id, player_id, opponent_id, outcome, points)
    VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)`)
    .run("match-1", "player-1", "player-2", "win", 20, "match-1", "player-2", "player-1", "loss", 0);
  database.prepare(`INSERT INTO ranking_totals(player_id, scope_id, wins, losses, draws, matches, points)
    VALUES (?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?)`)
    .run("player-1", "global", 1, 0, 0, 1, 20, "player-2", "global", 0, 1, 0, 1, 0);
  database.prepare(`INSERT INTO ranking_history
    (match_id, player_id, scope_id, outcome, points_awarded, points_after, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?)`)
    .run("match-1", "player-1", "global", "win", 20, 20, 1700000000006,
      "match-1", "player-2", "global", "loss", 0, 0, 1700000000006);
  const addWallet = database.prepare("INSERT INTO coin_wallets(player_id, balance, updated_at) VALUES (?, ?, ?)");
  addWallet.run("player-1", 150, 1700000000007);
  addWallet.run("player-2", 0, 1700000000007);
  database.prepare(`INSERT INTO coin_transactions
    (id, player_id, match_id, coins, reason, balance_after, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run("coin-match-1", "player-1", "match-1", 50, "match_win", 150, 1700000000008);
  database.prepare("INSERT INTO player_inventory(player_id, item_id, purchased_at) VALUES (?, ?, ?)")
    .run("player-1", "board-wood", 1700000000009);
  database.prepare(`INSERT INTO player_equipped_items(player_id, category, item_id, equipped_at)
    VALUES (?, ?, ?, ?)`)
    .run("player-1", "board", "board-wood", 1700000000010);
  database.prepare(`INSERT INTO coin_economy_transactions
    (id, player_id, item_id, delta, reason, source_key, balance_after, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run("economy-1", "player-1", "board-wood", -100, "shop_purchase", "shop:board-wood", 150, 1700000000011);

  const addExtraPlayer = database.prepare(`INSERT INTO players
    (id, username, username_key, password_salt, password_hash, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const addExtraWallet = database.prepare("INSERT INTO coin_wallets(player_id, balance, updated_at) VALUES (?, ?, ?)");
  for (let index = 1; index <= extraPlayers; index += 1) {
    const id = `zz-extra-${String(index).padStart(4, "0")}`;
    addExtraPlayer.run(id, `Extra${index}`, `extra${index}`, "synthetic-salt", "synthetic-password-hash", 1700000001000 + index);
    addExtraWallet.run(id, index, 1700000001000 + index);
  }
}

function createSourceFixture(t, mutate) {
  const directory = mkdtempSync(join(tmpdir(), "offazgame-source-validation-test-"));
  const sqlitePath = join(directory, "fixture.sqlite");
  const store = new PlayerStore(sqlitePath);
  try {
    addFixtureData(store.db);
  } finally {
    store.close();
  }
  const database = new Database(sqlitePath);
  try {
    database.pragma("foreign_keys = OFF");
    mutate(database);
  } finally {
    database.close();
  }
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return sqlitePath;
}

function recreateSqliteTable(database, tableName, createSql) {
  const table = MIGRATION_TABLES.find(({ name }) => name === tableName);
  const columns = table.columns.map((column) => `"${column}"`).join(", ");
  database.exec(`CREATE TEMP TABLE saved_source_rows AS SELECT ${columns} FROM "${tableName}"`);
  database.exec(`DROP TABLE "${tableName}"`);
  database.exec(createSql);
  database.exec(`INSERT INTO "${tableName}" (${columns}) SELECT ${columns} FROM saved_source_rows`);
  database.exec("DROP TABLE saved_source_rows");
}

function assertSourceValidationError(sqlitePath, expected) {
  assert.throws(() => openValidatedSqliteSource(sqlitePath), (error) => {
    assert.equal(error.code, expected.code);
    for (const fragment of expected.messageFragments) assert.ok(error.message.includes(fragment), error.message);
    return true;
  });
}

async function applySchema(client) {
  for (const statement of SCHEMA_SQL.split(";").map((sql) => sql.trim()).filter(Boolean)) {
    await client.query(statement);
  }
}

async function assertSchemaMismatch(client, category) {
  await assert.rejects(
    verifyPostgresSchema(client, SCHEMA_SQL, MIGRATION_TABLES.map(({ name }) => name)),
    (error) => error instanceof PostgresSchemaMismatchError
      && error.code === "POSTGRES_SCHEMA_MISMATCH"
      && error.message.includes(`${category} mismatch`)
      && !/password_hash|password_salt|token_hash/.test(error.message),
  );
}
async function setup(t, { extraPlayers = 0 } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "offazgame-migration-test-"));
  const sqlitePath = join(directory, "fixture.sqlite");
  const store = new PlayerStore(sqlitePath);
  try {
    addFixtureData(store.db, extraPlayers);
  } finally {
    store.close();
  }

  const sourceInfo = openValidatedSqliteSource(sqlitePath);
  const pg = new PGlite();
  t.after(async () => {
    try {
      await pg.close();
    } finally {
      sourceInfo.db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  return {
    directory,
    sourceInfo,
    client: { query: (sql, values) => pg.query(sql, values) },
  };
}

test("offline migration preserves all 12 tables, verifies content, and supports safe retries", async (t) => {
  const { directory, sourceInfo, client } = await setup(t, { extraPlayers: 249 });

  const first = await migrateSqliteToPostgres({ sourceInfo, client, schemaSql: SCHEMA_SQL });
  const retry = await migrateSqliteToPostgres({ sourceInfo, client, schemaSql: SCHEMA_SQL });

  assert.equal(first.status, "success");
  assert.equal(first.transactionOutcome, "committed");
  assert.equal(Object.keys(first.tables).length, 12);
  assert.equal(MIGRATION_TABLES.length, 12);
  assert.equal(first.tables.players.sourceRows, 251);
  assert.equal(first.tables.coin_wallets.sourceRows, 251);
  for (const table of MIGRATION_TABLES) {
    assert.equal(first.tables[table.name].countMatches, true);
    assert.equal(first.tables[table.name].contentMatches, true);
    assert.equal(retry.tables[table.name].countMatches, true);
    assert.equal(retry.tables[table.name].contentMatches, true);
  }

  assert.throws(() => {
    sourceInfo.db.prepare("INSERT INTO players(id, username, username_key, password_salt, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run("blocked", "Blocked", "blocked", "salt", "hash", 1);
  }, { code: "SQLITE_READONLY" });

  const reportPath = join(directory, "verification.json");
  writeVerificationReport(reportPath, retry);
  const reportText = readFileSync(reportPath, "utf8");
  assert.equal(reportText.includes("synthetic-password-hash"), false);
  assert.equal(reportText.includes("synthetic-session-token-hash"), false);
  assert.equal(reportText.includes("password_salt"), false);
  assert.equal(reportText.includes("token_hash"), false);
});

test("verification failure rolls back inserted rows rather than overwriting conflicting data", async (t) => {
  const { sourceInfo, client } = await setup(t);
  await migrateSqliteToPostgres({ sourceInfo, client, schemaSql: SCHEMA_SQL });
  await client.query("UPDATE public.players SET password_hash = $1 WHERE id = $2", ["different-synthetic-hash", "player-1"]);
  await client.query("DELETE FROM public.player_inventory WHERE player_id = $1", ["player-1"]);

  await assert.rejects(
    migrateSqliteToPostgres({ sourceInfo, client, schemaSql: SCHEMA_SQL }),
    (error) => error instanceof MigrationExecutionError
      && error.code === "MIGRATION_VERIFICATION_FAILED"
      && error.report.transactionOutcome === "rolled_back",
  );

  const inventory = await client.query("SELECT COUNT(*) AS count FROM public.player_inventory");
  const equipped = await client.query("SELECT COUNT(*) AS count FROM public.player_equipped_items");
  assert.equal(String(inventory.rows[0].count), "0");
  assert.equal(String(equipped.rows[0].count), "0");
});
test("destination catalog verification rejects missing and incorrect schema definitions", async (t) => {
  const { sourceInfo, client } = await setup(t);
  await applySchema(client);
  await verifyPostgresSchema(client, SCHEMA_SQL, MIGRATION_TABLES.map(({ name }) => name));

  await client.query("ALTER TABLE public.matches RENAME COLUMN game_id TO game_key");
  await assertSchemaMismatch(client, "columns");
  await client.query("ALTER TABLE public.matches RENAME COLUMN game_key TO game_id");

  await client.query("ALTER TABLE public.coin_wallets DROP CONSTRAINT coin_wallets_pkey");
  await assert.rejects(
    migrateSqliteToPostgres({ sourceInfo, client, schemaSql: SCHEMA_SQL }),
    (error) => error instanceof MigrationExecutionError
      && error.code === "POSTGRES_SCHEMA_MISMATCH"
      && error.message.includes("primary keys mismatch")
      && error.report.transactionOutcome === "rolled_back"
      && error.report.schemaVerification === "failed",
  );
  const untouchedPlayers = await client.query("SELECT COUNT(*) AS count FROM public.players");
  assert.equal(String(untouchedPlayers.rows[0].count), "0");
  await client.query("ALTER TABLE public.coin_wallets ADD CONSTRAINT coin_wallets_pkey PRIMARY KEY(player_id)");

  await client.query("ALTER TABLE public.sessions DROP CONSTRAINT sessions_player_id_fkey");
  await assertSchemaMismatch(client, "foreign keys");
  await client.query(`ALTER TABLE public.sessions ADD CONSTRAINT sessions_player_id_fkey
    FOREIGN KEY(player_id) REFERENCES public.players(id) ON DELETE CASCADE`);
  await client.query("ALTER TABLE public.sessions DROP CONSTRAINT sessions_player_id_fkey");
  await client.query(`ALTER TABLE public.sessions ADD CONSTRAINT sessions_player_id_fkey
    FOREIGN KEY(player_id) REFERENCES public.players(id) ON DELETE RESTRICT`);
  await assertSchemaMismatch(client, "foreign keys");
  await client.query("ALTER TABLE public.sessions DROP CONSTRAINT sessions_player_id_fkey");
  await client.query(`ALTER TABLE public.sessions ADD CONSTRAINT sessions_player_id_fkey
    FOREIGN KEY(player_id) REFERENCES public.players(id) ON DELETE CASCADE`);

  await client.query("ALTER TABLE public.players DROP CONSTRAINT players_username_key_key");
  await assertSchemaMismatch(client, "unique constraints");
  await client.query("ALTER TABLE public.players ADD CONSTRAINT players_username_key_key UNIQUE(username_key)");

  await client.query("ALTER TABLE public.coin_wallets DROP CONSTRAINT coin_wallets_balance_check");
  await assertSchemaMismatch(client, "check constraints");
  await client.query("ALTER TABLE public.coin_wallets ADD CONSTRAINT coin_wallets_balance_check CHECK(balance > 0)");
  await assertSchemaMismatch(client, "check constraints");
  await client.query("ALTER TABLE public.coin_wallets DROP CONSTRAINT coin_wallets_balance_check");
  await client.query("ALTER TABLE public.coin_wallets ADD CONSTRAINT coin_wallets_balance_check CHECK(balance >= 0)");

  await client.query("DROP INDEX public.sessions_player_idx");
  await client.query("CREATE INDEX sessions_player_idx ON public.sessions(expires_at)");
  await assertSchemaMismatch(client, "indexes");
});

test("missing indexes are recreated, while an existing incorrect index blocks migration", async (t) => {
  const { sourceInfo, client } = await setup(t);
  await applySchema(client);
  await client.query("DROP INDEX public.sessions_player_idx");

  const successfulReport = await migrateSqliteToPostgres({ sourceInfo, client, schemaSql: SCHEMA_SQL });
  assert.equal(successfulReport.schemaVerification, "passed");
  const repaired = await client.query(`
    SELECT indexdef FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'sessions_player_idx'
  `);
  assert.equal(repaired.rows.length, 1);
  assert.match(repaired.rows[0].indexdef, /USING btree \(player_id\)/);

  const second = await setup(t);
  await applySchema(second.client);
  await second.client.query("DROP INDEX public.sessions_player_idx");
  await second.client.query("CREATE INDEX sessions_player_idx ON public.sessions(expires_at)");
  await assert.rejects(
    migrateSqliteToPostgres({ sourceInfo: second.sourceInfo, client: second.client, schemaSql: SCHEMA_SQL }),
    (error) => error instanceof MigrationExecutionError
      && error.code === "POSTGRES_SCHEMA_MISMATCH"
      && error.message.includes("indexes mismatch")
      && error.report.transactionOutcome === "rolled_back"
      && error.report.schemaVerification === "failed",
  );
  const playerCount = await second.client.query("SELECT COUNT(*) AS count FROM public.players");
  assert.equal(String(playerCount.rows[0].count), "0");
});
test("schema creation errors are rechecked after rollback for a safe mismatch report", async (t) => {
  const { sourceInfo, client } = await setup(t);
  await client.query(`CREATE TABLE public.players (
    id TEXT,
    username TEXT NOT NULL,
    username_key TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    avatar_url TEXT,
    last_seen_at BIGINT,
    created_at BIGINT NOT NULL
  )`);

  await assert.rejects(
    migrateSqliteToPostgres({ sourceInfo, client, schemaSql: SCHEMA_SQL }),
    (error) => error instanceof MigrationExecutionError
      && error.code === "POSTGRES_SCHEMA_MISMATCH"
      && error.message.includes("tables mismatch")
      && error.report.transactionOutcome === "rolled_back"
      && error.report.schemaVerification === "failed"
      && !/password_hash|password_salt|token_hash/.test(error.message),
  );
  const playerCount = await client.query("SELECT COUNT(*) AS count FROM public.players");
  assert.equal(String(playerCount.rows[0].count), "0");
});