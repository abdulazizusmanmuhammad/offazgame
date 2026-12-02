import Database from "better-sqlite3";
import { basename, resolve } from "node:path";
import { writeFileSync } from "node:fs";
import { PostgresSchemaMismatchError, verifyPostgresSchema } from "./postgresSchemaVerification.js";

const INSERT_BATCH_SIZE = 250;
const VERIFY_PAGE_SIZE = 250;
const INTEGER_COLUMNS = Object.freeze({
  players: ["last_seen_at", "created_at"],
  sessions: ["expires_at", "created_at"],
  friendships: ["created_at", "updated_at", "accepted_at"],
  matches: ["finished_at"],
  match_players: ["points"],
  ranking_totals: ["wins", "losses", "draws", "matches", "points"],
  ranking_history: ["points_awarded", "points_after", "created_at"],
  coin_wallets: ["balance", "updated_at"],
  coin_transactions: ["coins", "balance_after", "created_at"],
  player_inventory: ["purchased_at"],
  player_equipped_items: ["equipped_at"],
  coin_economy_transactions: ["delta", "balance_after", "created_at"],
});
export const MIGRATION_TABLES = Object.freeze([
  { name: "players", columns: ["id", "username", "username_key", "password_salt", "password_hash", "avatar_url", "last_seen_at", "created_at"], primaryKey: ["id"] },
  { name: "sessions", columns: ["token_hash", "player_id", "expires_at", "created_at"], primaryKey: ["token_hash"] },
  { name: "friendships", columns: ["id", "player_low_id", "player_high_id", "sender_id", "receiver_id", "status", "created_at", "updated_at", "accepted_at"], primaryKey: ["id"] },
  { name: "matches", columns: ["id", "game_id", "finished_at", "status", "details_json"], primaryKey: ["id"] },
  { name: "match_players", columns: ["match_id", "player_id", "opponent_id", "outcome", "points"], primaryKey: ["match_id", "player_id"] },
  { name: "ranking_totals", columns: ["player_id", "scope_id", "wins", "losses", "draws", "matches", "points"], primaryKey: ["player_id", "scope_id"] },
  { name: "ranking_history", columns: ["match_id", "player_id", "scope_id", "outcome", "points_awarded", "points_after", "created_at"], primaryKey: ["match_id", "player_id", "scope_id"] },
  { name: "coin_wallets", columns: ["player_id", "balance", "updated_at"], primaryKey: ["player_id"] },
  { name: "coin_transactions", columns: ["id", "player_id", "match_id", "coins", "reason", "balance_after", "created_at"], primaryKey: ["id"] },
  { name: "player_inventory", columns: ["player_id", "item_id", "purchased_at"], primaryKey: ["player_id", "item_id"] },
  { name: "player_equipped_items", columns: ["player_id", "category", "item_id", "equipped_at"], primaryKey: ["player_id", "category"] },
  { name: "coin_economy_transactions", columns: ["id", "player_id", "item_id", "delta", "reason", "source_key", "balance_after", "created_at"], primaryKey: ["id"] },
].map((table) => Object.freeze({
  ...table,
  columns: Object.freeze(table.columns),
  primaryKey: Object.freeze(table.primaryKey),
})));

export class MigrationInputError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "MigrationInputError";
    this.code = code;
  }
}

export class MigrationExecutionError extends Error {
  constructor(report, message, code) {
    super(message);
    this.name = "MigrationExecutionError";
    this.report = report;
    this.code = code;
  }
}

export function createPostgresMigrationClientConfig(value, allowRemote) {
  if (!value) {
    throw new MigrationInputError(
      "Set OFFAZGAME_MIGRATION_DATABASE_URL explicitly before running the migration.",
      "DATABASE_URL_REQUIRED",
    );
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new MigrationInputError("The migration database URL is invalid.", "DATABASE_URL_INVALID");
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname) {
    throw new MigrationInputError("The migration database URL must use PostgreSQL.", "DATABASE_URL_INVALID");
  }

  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const isLoopback = host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (!isLoopback && !allowRemote) {
    throw new MigrationInputError(
      "Remote PostgreSQL destinations are disabled unless --allow-remote is explicitly supplied.",
      "REMOTE_DESTINATION_BLOCKED",
    );
  }

  const sslParameters = [...url.searchParams.entries()]
    .filter(([name]) => name.toLowerCase().startsWith("ssl") || name.toLowerCase() === "uselibpqcompat");
  const sslModes = sslParameters.filter(([name]) => name.toLowerCase() === "sslmode");
  if (sslParameters.some(([name]) => name.toLowerCase() !== "sslmode") || sslModes.length > 1) {
    throw new MigrationInputError(
      "PostgreSQL URLs may not override TLS settings; remote connections require certificate-verified TLS.",
      "DATABASE_TLS_CONFIG_INVALID",
    );
  }

  const sslMode = sslModes[0]?.[1].toLowerCase();
  const sslModeAllowed = isLoopback
    ? sslMode === undefined || sslMode === "disable" || sslMode === "verify-full"
    : sslMode === undefined || sslMode === "verify-full";
  if (!sslModeAllowed) {
    throw new MigrationInputError(
      "PostgreSQL URLs may not override TLS settings; remote connections require certificate-verified TLS.",
      "DATABASE_TLS_CONFIG_INVALID",
    );
  }

  for (const [name] of sslModes) {
    url.searchParams.delete(name);
  }

  const useTls = !isLoopback || sslMode === "verify-full";
  return {
    connectionString: url.toString(),
    ssl: useTls ? { rejectUnauthorized: true } : false,
  };
}

function safeErrorCode(code) {
  return typeof code === "string" && /^[A-Z0-9_]{1,32}$/.test(code)
    ? code
    : "MIGRATION_FAILED";
}

function reportCount(value) {
  const text = String(value);
  const numeric = Number(text);
  return Number.isSafeInteger(numeric) ? numeric : text;
}

function quoteIdentifier(identifier) {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function sourceCount(db, tableName) {
  return db.prepare(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(tableName)}`).get().count;
}

export function openValidatedSqliteSource(sourcePath) {
  if (typeof sourcePath !== "string" || sourcePath.trim() === "") {
    throw new MigrationInputError("An explicit SQLite source path is required.", "SOURCE_PATH_REQUIRED");
  }

  const absolutePath = resolve(sourcePath);
  let db;
  try {
    db = new Database(absolutePath, { readonly: true, fileMustExist: true });
    db.defaultSafeIntegers(true);
    validateSqliteSource(db);
    const tableCounts = Object.fromEntries(
      MIGRATION_TABLES.map(({ name }) => [name, reportCount(sourceCount(db, name))]),
    );
    return {
      db,
      sourcePath: absolutePath,
      sourceFile: basename(absolutePath),
      tableCounts,
      integrityCheck: "passed",
      foreignKeyCheck: { passed: true, violations: 0 },
    };
  } catch (error) {
    db?.close();
    if (error instanceof MigrationInputError) throw error;
    throw new MigrationInputError(
      "The SQLite source could not be opened or validated.",
      safeErrorCode(error?.code),
    );
  }
}

function validateSqliteSource(db) {
  const integrity = db.pragma("integrity_check");
  if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") {
    throw new MigrationInputError("The SQLite integrity check failed.", "SQLITE_INTEGRITY_FAILED");
  }

  const foreignKeyViolations = db.pragma("foreign_key_check");
  if (foreignKeyViolations.length > 0) {
    throw new MigrationInputError("The SQLite foreign-key check failed.", "SQLITE_FOREIGN_KEY_FAILED");
  }

  const actualTables = db.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
    ORDER BY name
  `).all().map(({ name }) => name);
  const expectedTables = MIGRATION_TABLES.map(({ name }) => name).sort();
  if (actualTables.length !== expectedTables.length
    || actualTables.some((name, index) => name !== expectedTables[index])) {
    throw new MigrationInputError("The SQLite source does not have the expected 12-table schema.", "SQLITE_SCHEMA_MISMATCH");
  }

  for (const table of MIGRATION_TABLES) {
    const metadata = db.pragma(`table_info(${quoteIdentifier(table.name)})`);
    const actualColumns = metadata.map(({ name }) => name).sort();
    const expectedColumns = [...table.columns].sort();
    if (actualColumns.length !== expectedColumns.length
      || actualColumns.some((name, index) => name !== expectedColumns[index])) {
      throw new MigrationInputError("A SQLite table does not match the supported schema.", "SQLITE_SCHEMA_MISMATCH");
    }
    const integerColumns = new Set(INTEGER_COLUMNS[table.name]);
    if (metadata.some(({ name, type }) => type.toUpperCase() !== (integerColumns.has(name) ? "INTEGER" : "TEXT"))) {
      throw new MigrationInputError("A SQLite table has a column type that does not match the supported schema.", "SQLITE_SCHEMA_MISMATCH");
    }
  }
}

function createReport(sourceInfo) {
  return {
    formatVersion: 1,
    startedAt: new Date().toISOString(),
    completedAt: null,
    status: "running",
    source: {
      file: sourceInfo.sourceFile,
      integrityCheck: sourceInfo.integrityCheck,
      foreignKeyCheck: sourceInfo.foreignKeyCheck,
    },
    destination: "PostgreSQL",
    schemaVerification: "pending",
    transactionOutcome: "not_started",
    failureCode: null,
    tables: Object.fromEntries(MIGRATION_TABLES.map(({ name }) => [name, {
      sourceRows: sourceInfo.tableCounts[name],
      destinationRows: null,
      countMatches: null,
      contentMatches: null,
    }])),
  };
}

async function applySchema(client, schemaSql) {
  const statements = schemaSql.split(";").map((statement) => statement.trim()).filter(Boolean);
  if (statements.length === 0) {
    throw Object.assign(new Error("Empty schema"), { code: "EMPTY_SCHEMA" });
  }
  for (const statement of statements) await client.query(statement);
}

async function insertTable(client, source, table) {
  const columns = table.columns.map(quoteIdentifier);
  const insertPrefix = `INSERT INTO public.${quoteIdentifier(table.name)} (${columns.join(", ")}) VALUES `;
  const sourceColumns = table.columns.map(quoteIdentifier).join(", ");
  const iterator = source.prepare(
    `SELECT ${sourceColumns} FROM ${quoteIdentifier(table.name)}`,
  ).iterate();
  let batch = [];

  const flush = async () => {
    if (batch.length === 0) return;
    const values = [];
    const valueTuples = batch.map((row) => {
      const placeholders = row.map((value) => {
        values.push(value);
        return `$${values.length}`;
      });
      return `(${placeholders.join(", ")})`;
    });
    const parameters = values.map((value) => typeof value === "bigint" ? value.toString() : value);
    await client.query(`${insertPrefix}${valueTuples.join(", ")} ON CONFLICT DO NOTHING`, parameters);
    batch = [];
  };

  for (const row of iterator) {
    batch.push(table.columns.map((column) => row[column]));
    if (batch.length >= INSERT_BATCH_SIZE) await flush();
  }
  await flush();
}

function buildDestinationPageQuery(table, lastKey) {
  const keyExpressions = table.primaryKey.map((column) => `${quoteIdentifier(column)} COLLATE "C"`);
  const whereParts = [];
  const values = [];

  if (lastKey) {
    for (let index = 0; index < keyExpressions.length; index += 1) {
      const terms = [];
      for (let prior = 0; prior < index; prior += 1) {
        terms.push(`${keyExpressions[prior]} = $${prior + 1}::text COLLATE "C"`);
      }
      terms.push(`${keyExpressions[index]} > $${index + 1}::text COLLATE "C"`);
      whereParts.push(`(${terms.join(" AND ")})`);
    }
    values.push(...lastKey);
  }

  const columns = table.columns.map(quoteIdentifier).join(", ");
  const orderBy = keyExpressions.join(", ");
  values.push(VERIFY_PAGE_SIZE);
  const where = whereParts.length > 0 ? `WHERE ${whereParts.join(" OR ")}` : "";
  return {
    sql: `SELECT ${columns} FROM public.${quoteIdentifier(table.name)} ${where} ORDER BY ${orderBy} LIMIT $${values.length}`,
    values,
  };
}

function rowMatches(sourceRow, destinationRow, table, columnTypes) {
  return table.columns.every((column) => {
    const sourceValue = sourceRow[column];
    const destinationValue = destinationRow[column];
    if (sourceValue === null || destinationValue === null) return sourceValue === destinationValue;
    if (columnTypes.get(column) === "INTEGER") return String(sourceValue) === String(destinationValue);
    return sourceValue === destinationValue;
  });
}

async function tableContentsMatch(client, source, table, sourceRowCount) {
  if (String(sourceRowCount) === "0") return true;

  const metadata = source.pragma(`table_info(${quoteIdentifier(table.name)})`);
  const columnTypes = new Map(metadata.map(({ name, type }) => [name, type.toUpperCase()]));
  const sourceColumns = table.columns.map(quoteIdentifier).join(", ");
  const sourceOrder = table.primaryKey.map((column) => `${quoteIdentifier(column)} COLLATE BINARY`).join(", ");
  const sourceRows = source.prepare(
    `SELECT ${sourceColumns} FROM ${quoteIdentifier(table.name)} ORDER BY ${sourceOrder}`,
  ).iterate()[Symbol.iterator]();
  let lastKey = null;
  try {
    while (true) {
      const page = buildDestinationPageQuery(table, lastKey);
      const { rows } = await client.query(page.sql, page.values);
      if (rows.length === 0) break;

      for (const destinationRow of rows) {
        const nextSource = sourceRows.next();
        if (nextSource.done || !rowMatches(nextSource.value, destinationRow, table, columnTypes)) {
          return false;
        }
        lastKey = table.primaryKey.map((column) => destinationRow[column]);
      }
    }

    return sourceRows.next().done;
  } finally {
    sourceRows.return?.();
  }
}

export async function migrateSqliteToPostgres({ sourceInfo, client, schemaSql }) {
  if (!sourceInfo?.db || !client || typeof client.query !== "function" || typeof schemaSql !== "string") {
    throw new MigrationInputError("Migration requires a validated source, PostgreSQL client, and schema.", "MIGRATION_INPUT_INVALID");
  }

  const report = createReport(sourceInfo);
  let transactionState = "not_started";
  try {
    await client.query("BEGIN");
    transactionState = "active";
    try {
      await applySchema(client, schemaSql);
    } catch (schemaError) {
      try {
        await client.query("ROLLBACK");
        transactionState = "rolled_back";
      } catch {
        throw schemaError;
      }
      try {
        await verifyPostgresSchema(client, schemaSql, MIGRATION_TABLES.map(({ name }) => name));
        report.schemaVerification = "passed";
      } catch (verificationError) {
        if (verificationError instanceof PostgresSchemaMismatchError) throw verificationError;
      }
      throw schemaError;
    }
    await verifyPostgresSchema(client, schemaSql, MIGRATION_TABLES.map(({ name }) => name));
    report.schemaVerification = "passed";

    for (const table of MIGRATION_TABLES) await insertTable(client, sourceInfo.db, table);

    for (const table of MIGRATION_TABLES) {
      const sourceRows = sourceCount(sourceInfo.db, table.name);
      const result = await client.query(`SELECT COUNT(*) AS count FROM public.${quoteIdentifier(table.name)}`);
      const destinationRows = result.rows[0].count;
      const countMatches = String(sourceRows) === String(destinationRows);
      const contentMatches = countMatches
        ? await tableContentsMatch(client, sourceInfo.db, table, sourceRows)
        : false;
      report.tables[table.name] = {
        sourceRows: reportCount(sourceRows),
        destinationRows: reportCount(destinationRows),
        countMatches,
        contentMatches,
      };
      if (!countMatches || !contentMatches) {
        throw Object.assign(new Error("Verification failed"), { code: "MIGRATION_VERIFICATION_FAILED" });
      }
    }

    transactionState = "committing";
    await client.query("COMMIT");
    transactionState = "committed";
    report.status = "success";
    report.transactionOutcome = "committed";
    report.completedAt = new Date().toISOString();
    return report;
  } catch (error) {
    const failureCode = safeErrorCode(error?.code);
    let rollbackSucceeded = false;
    if (transactionState === "active" || transactionState === "committing") {
      try {
        await client.query("ROLLBACK");
        rollbackSucceeded = true;
      } catch {
        rollbackSucceeded = false;
      }
    }
    report.status = "failed";
    report.failureCode = failureCode;
    if (error instanceof PostgresSchemaMismatchError) {
      report.schemaVerification = "failed";
      report.failureMessage = error.message;
    }
    report.transactionOutcome = transactionState === "committing"
      ? "unknown"
      : transactionState === "rolled_back" || (transactionState === "active" && rollbackSucceeded)
        ? "rolled_back"
        : transactionState === "not_started"
          ? "not_started"
          : "unknown";
    report.completedAt = new Date().toISOString();
    const message = error instanceof PostgresSchemaMismatchError
      ? error.message
      : report.transactionOutcome === "rolled_back"
        ? "Migration failed and the destination transaction was rolled back."
        : "Migration failed; inspect the destination before retrying.";
    throw new MigrationExecutionError(report, message, failureCode);
  }
}

export function writeVerificationReport(reportPath, report) {
  if (typeof reportPath !== "string" || reportPath.trim() === "") {
    throw new MigrationInputError("An explicit verification report path is required.", "REPORT_PATH_REQUIRED");
  }
  const absolutePath = resolve(reportPath);
  try {
    writeFileSync(absolutePath, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  } catch (error) {
    throw new MigrationInputError(
      "The verification report could not be written without overwriting an existing file.",
      safeErrorCode(error?.code),
    );
  }
  return absolutePath;
}