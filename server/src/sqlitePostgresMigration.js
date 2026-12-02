import Database from "better-sqlite3";
import { basename, resolve } from "node:path";
import { writeFileSync } from "node:fs";
import { TextDecoder } from "node:util";
import { PlayerStore } from "./playerStore.js";
import { PostgresSchemaMismatchError, verifyPostgresSchema } from "./postgresSchemaVerification.js";

const INSERT_BATCH_SIZE = 250;
const VERIFY_PAGE_SIZE = 250;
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
    // Keep validation and migration reads on the same read-only snapshot.
    db.exec("BEGIN");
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

function schemaMismatch(tableName, detail) {
  throw new MigrationInputError(
    `SQLite schema mismatch in table ${tableName}: ${detail}.`,
    "SQLITE_SCHEMA_MISMATCH",
  );
}

function skipQuotedSql(sql, start, quote) {
  const closingQuote = quote === "[" ? "]" : quote;
  for (let index = start + 1; index < sql.length; index += 1) {
    if (sql[index] !== closingQuote) continue;
    if (quote !== "[" && sql[index + 1] === closingQuote) {
      index += 1;
      continue;
    }
    return index + 1;
  }
  return sql.length;
}

function normalizeCheckExpression(expression) {
  let normalized = "";
  let quote = null;
  let pendingSpace = false;
  for (let index = 0; index < expression.length; index += 1) {
    const character = expression[index];
    if (quote) {
      normalized += character;
      if (character === quote) {
        if (expression[index + 1] === quote) {
          normalized += expression[index + 1];
          index += 1;
        } else {
          quote = null;
        }
      }
    } else if (character === "'" || character === '"' || character === "`") {
      if (pendingSpace && normalized && !/[,(<>=!]$/.test(normalized)) normalized += " ";
      normalized += character;
      pendingSpace = false;
      quote = character;
    } else if (/\s/.test(character)) {
      pendingSpace = true;
    } else if ("(),<>!=".includes(character)) {
      normalized = normalized.trimEnd() + character;
      pendingSpace = false;
    } else {
      if (pendingSpace && normalized && !/[,(<>=!]$/.test(normalized)) normalized += " ";
      normalized += character.toLowerCase();
      pendingSpace = false;
    }
  }
  return normalized.trim();
}

function readCheckConstraints(db, tableName) {
  const definition = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
  ).get(tableName)?.sql ?? "";
  const expressions = [];
  for (let index = 0; index < definition.length; index += 1) {
    const character = definition[index];
    if (character === "'" || character === '"' || character === "`" || character === "[") {
      index = skipQuotedSql(definition, index, character) - 1;
      continue;
    }
    if (definition.slice(index, index + 5).toUpperCase() !== "CHECK"
      || /[A-Z0-9_]/i.test(definition[index - 1] ?? "")
      || /[A-Z0-9_]/i.test(definition[index + 5] ?? "")) continue;

    let open = index + 5;
    while (/\s/.test(definition[open] ?? "")) open += 1;
    if (definition[open] !== "(") continue;

    let depth = 0;
    let close = -1;
    for (let cursor = open; cursor < definition.length; cursor += 1) {
      const current = definition[cursor];
      if (current === "'" || current === '"' || current === "`" || current === "[") {
        cursor = skipQuotedSql(definition, cursor, current) - 1;
      } else if (current === "(") {
        depth += 1;
      } else if (current === ")") {
        depth -= 1;
        if (depth === 0) {
          close = cursor;
          break;
        }
      }
    }
    if (close < 0) schemaMismatch(tableName, "a CHECK constraint is malformed");
    const expression = definition.slice(open + 1, close).trim();
    expressions.push({ expression, normalized: normalizeCheckExpression(expression) });
    index = close;
  }
  return expressions.sort((left, right) => left.normalized.localeCompare(right.normalized));
}

function readCheckExpressions(db, tableName) {
  return readCheckConstraints(db, tableName).map(({ normalized }) => normalized);
}

function readForeignKeyDefinitions(db, tableName) {
  const rows = db.pragma(`foreign_key_list(${quoteIdentifier(tableName)})`);
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.id)) groups.set(row.id, []);
    groups.get(row.id).push(row);
  }
  return [...groups.values()]
    .map((group) => group.sort((left, right) => Number(left.seq) - Number(right.seq)).map((row) => ({
      table: row.table,
      from: row.from,
      to: row.to,
      on_update: row.on_update,
      on_delete: row.on_delete,
      match: row.match,
    })))
    .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
}

function readIndexDefinitions(db, tableName) {
  return db.pragma(`index_list(${quoteIdentifier(tableName)})`)
    .map((index) => ({
      name: index.origin === "c" ? index.name : null,
      unique: Number(index.unique),
      origin: index.origin,
      partial: Number(index.partial),
      columns: db.pragma(`index_xinfo(${quoteIdentifier(index.name)})`)
        .filter((column) => Number(column.key) === 1)
        .map((column) => ({
          seqno: Number(column.seqno),
          cid: Number(column.cid),
          name: column.name,
          desc: Number(column.desc),
          coll: column.coll,
        })),
    }))
    .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
}

function normalizeSqliteDefault(value) {
  if (value === null || value === undefined) return null;
  let normalized = String(value).trim();

  let changed = true;
  while (changed && normalized.length >= 2 && normalized.startsWith("(") && normalized.endsWith(")") ) {
    let depth = 0;
    let enclosesEntireExpression = true;
    for (let index = 0; index < normalized.length; index += 1) {
      const character = normalized[index];
      if (character === "'" || character === '"' || character === "`" || character === "[") {
        index = skipQuotedSql(normalized, index, character) - 1;
        continue;
      }
      if (character === "(") depth += 1;
      if (character === ")") {
        depth -= 1;
        if (depth === 0 && index !== normalized.length - 1) {
          enclosesEntireExpression = false;
          break;
        }
      }
      if (depth < 0) {
        enclosesEntireExpression = false;
        break;
      }
    }
    if (!enclosesEntireExpression) break;
    normalized = normalized.slice(1, -1).trim();
  }

  normalized = normalizeCheckExpression(normalized);
  if (/^[+-]?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?$/.test(normalized)) return normalized;
  if (/^(?:null|true|false|current_timestamp|current_time|current_date)$/i.test(normalized)) {
    return normalized.toLowerCase();
  }
  return normalized;
}

function compareSqliteTableSchema(source, expected, table) {
  const tableName = table.name;
  const sourceColumns = source.pragma(`table_xinfo(${quoteIdentifier(tableName)})`);
  const expectedColumns = expected.pragma(`table_xinfo(${quoteIdentifier(tableName)})`);
  const sourceByName = new Map(sourceColumns.map((column) => [column.name, column]));
  const expectedByName = new Map(expectedColumns.map((column) => [column.name, column]));
  const missing = expectedColumns.filter((column) => !sourceByName.has(column.name)).map(({ name }) => name);
  const unexpected = sourceColumns.filter((column) => !expectedByName.has(column.name)).map(({ name }) => name);
  if (missing.length || unexpected.length) {
    schemaMismatch(tableName, `columns differ (missing: ${missing.join(", ") || "none"}; unexpected: ${unexpected.join(", ") || "none"})`);
  }
  const mappedColumns = [...table.columns].sort();
  const expectedMappedColumns = expectedColumns.map(({ name }) => name).sort();
  if (JSON.stringify(mappedColumns) !== JSON.stringify(expectedMappedColumns)) {
    schemaMismatch(tableName, "migration column mapping does not cover the expected columns exactly");
  }

  const sourcePrimaryKey = sourceColumns.filter((column) => column.pk > 0)
    .sort((left, right) => Number(left.pk) - Number(right.pk)).map(({ name }) => name);
  if (JSON.stringify(sourcePrimaryKey) !== JSON.stringify(table.primaryKey)) {
    schemaMismatch(tableName, `primary key differs (expected ${table.primaryKey.join(", ") || "none"}; found ${sourcePrimaryKey.join(", ") || "none"})`);
  }

  for (const expectedColumn of expectedColumns) {
    const sourceColumn = sourceByName.get(expectedColumn.name);
    if (sourceColumn.type.trim().toUpperCase() !== expectedColumn.type.trim().toUpperCase()) {
      schemaMismatch(tableName, `column ${expectedColumn.name} has declared type ${sourceColumn.type || "none"}; expected ${expectedColumn.type || "none"}`);
    }
    if (Number(sourceColumn.notnull) !== Number(expectedColumn.notnull)) {
      schemaMismatch(tableName, `column ${expectedColumn.name} has different nullability`);
    }
    if (normalizeSqliteDefault(sourceColumn.dflt_value) !== normalizeSqliteDefault(expectedColumn.dflt_value)) {
      schemaMismatch(tableName, `column ${expectedColumn.name} has a different default`);
    }
    if (Number(sourceColumn.pk) !== Number(expectedColumn.pk)) {
      schemaMismatch(tableName, `column ${expectedColumn.name} has a different primary-key position`);
    }
    if (Number(sourceColumn.hidden) !== Number(expectedColumn.hidden)) {
      schemaMismatch(tableName, `column ${expectedColumn.name} has a different generated/hidden status`);
    }
  }

  const sourceTable = source.pragma("table_list").find((row) => row.schema === "main" && row.name === tableName);
  const expectedTable = expected.pragma("table_list").find((row) => row.schema === "main" && row.name === tableName);
  if (!sourceTable || !expectedTable
    || sourceTable.type !== expectedTable.type
    || Number(sourceTable.ncol) !== Number(expectedTable.ncol)
    || Number(sourceTable.wr) !== Number(expectedTable.wr)
    || Number(sourceTable.strict) !== Number(expectedTable.strict)) {
    schemaMismatch(tableName, "table storage options differ");
  }

  if (JSON.stringify(readForeignKeyDefinitions(source, tableName))
    !== JSON.stringify(readForeignKeyDefinitions(expected, tableName))) {
    schemaMismatch(tableName, "foreign-key definitions differ");
  }
  if (JSON.stringify(readCheckExpressions(source, tableName))
    !== JSON.stringify(readCheckExpressions(expected, tableName))) {
    schemaMismatch(tableName, "CHECK constraints differ");
  }
  if (JSON.stringify(readIndexDefinitions(source, tableName))
    !== JSON.stringify(readIndexDefinitions(expected, tableName))) {
    schemaMismatch(tableName, "unique constraints or indexes differ");
  }
}

function validateStoredValues(db, table) {
  const metadata = db.pragma(`table_xinfo(${quoteIdentifier(table.name)})`);
  const checks = [];
  for (const column of metadata) {
    const quotedColumn = quoteIdentifier(column.name);
    const notNull = Number(column.notnull) === 1 || table.primaryKey.includes(column.name);
    const expectedStorageType = column.type.trim().toUpperCase() === "INTEGER" ? "integer" : "text";
    if (notNull) {
      checks.push({
        column: column.name,
        condition: `${quotedColumn} IS NULL`,
        reason: "NULL in a PostgreSQL NOT NULL column",
      });
    }
    checks.push({
      column: column.name,
      condition: `${quotedColumn} IS NOT NULL AND typeof(${quotedColumn}) <> '${expectedStorageType}'`,
      reason: `stored value is not SQLite ${expectedStorageType} data`,
    });
    if (expectedStorageType === "text") {
      checks.push({
        column: column.name,
        condition: `typeof(${quotedColumn}) = 'text' AND instr(${quotedColumn}, char(0)) > 0`,
        reason: "text contains a NUL character that PostgreSQL cannot store",
      });
    }
  }

  const invalidCondition = checks.map(({ condition }) => `(${condition})`).join(" OR ");
  const invalidColumn = checks.map(({ column, condition }) =>
    `WHEN ${condition} THEN '${column.replaceAll("'", "''")}'`).join(" ");
  const invalidReason = checks.map(({ reason, condition }) =>
    `WHEN ${condition} THEN '${reason.replaceAll("'", "''")}'`).join(" ");
  const invalid = db.prepare(`
    SELECT rowid AS row_number,
      CASE ${invalidColumn} END AS invalid_column,
      CASE ${invalidReason} END AS reason
    FROM ${quoteIdentifier(table.name)}
    WHERE ${invalidCondition}
    ORDER BY rowid
    LIMIT 1
  `).get();
  if (invalid) {
    throw new MigrationInputError(
      `Invalid SQLite value in ${table.name}.${invalid.invalid_column} at rowid ${invalid.row_number}: ${invalid.reason}.`,
      "SQLITE_DATA_INVALID",
    );
  }
}

function validateCheckValues(db, expected, table) {
  const checks = readCheckConstraints(expected, table.name);
  if (checks.length === 0) return;
  const invalidCondition = checks.map(({ expression }) => `NOT (${expression})`).join(" OR ");
  const violatedCheck = checks.map(({ expression }, index) =>
    `WHEN NOT (${expression}) THEN ${index + 1}`).join(" ");
  const violatedExpression = checks.map(({ expression }, index) =>
    `WHEN NOT (${expression}) THEN '${expression.replaceAll("'", "''")}'`).join(" ");
  const invalid = db.prepare(`
    SELECT rowid AS row_number,
      CASE ${violatedCheck} END AS check_number,
      CASE ${violatedExpression} END AS check_expression
    FROM ${quoteIdentifier(table.name)}
    WHERE ${invalidCondition}
    ORDER BY rowid
    LIMIT 1
  `).get();
  if (invalid) {
    throw new MigrationInputError(
      `SQLite CHECK constraint ${invalid.check_number} (${invalid.check_expression}) failed in ${table.name} at rowid ${invalid.row_number}.`,
      "SQLITE_CONSTRAINT_VIOLATION",
    );
  }
}

function validateUtf8TextValues(db, table) {
  const textColumns = db.pragma(`table_info(${quoteIdentifier(table.name)})`)
    .filter((column) => column.type.trim().toUpperCase() === "TEXT");
  if (textColumns.length === 0) return;

  const selectedColumns = textColumns.map((column, index) =>
    `CAST(${quoteIdentifier(column.name)} AS BLOB) AS ${quoteIdentifier(`text_bytes_${index}`)}`);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const rows = db.prepare(`
    SELECT rowid AS row_number, ${selectedColumns.join(", ")}
    FROM ${quoteIdentifier(table.name)}
    ORDER BY rowid
  `).iterate();
  for (const row of rows) {
    for (let index = 0; index < textColumns.length; index += 1) {
      const bytes = row[`text_bytes_${index}`];
      if (bytes === null) continue;
      try {
        decoder.decode(bytes);
      } catch {
        throw new MigrationInputError(
          `Invalid UTF-8 in ${table.name}.${textColumns[index].name} at rowid ${row.row_number}.`,
          "SQLITE_DATA_INVALID",
        );
      }
    }
  }
}

function describeForeignKeyViolation(db, violation) {
  const foreignKeyRows = db.pragma(`foreign_key_list(${quoteIdentifier(violation.table)})`)
    .filter((row) => Number(row.id) === Number(violation.fkid));
  foreignKeyRows.sort((left, right) => Number(left.seq) - Number(right.seq));

  const referencingColumns = [...new Set(foreignKeyRows.map((row) => row.from).filter(Boolean))];
  const parentColumns = [...new Set(foreignKeyRows.map((row) => row.to).filter(Boolean))];
  const firstRow = foreignKeyRows[0];
  const referencing = referencingColumns.length > 0
    ? `${violation.table}.${referencingColumns.join(", " + violation.table + ".")}`
    : violation.table;
  const parent = firstRow
    ? `${violation.parent}.${parentColumns.join(", " + violation.parent + ".")}`
    : violation.parent;
  const rowIdentifier = violation.rowid === null || violation.rowid === undefined
    ? "row identifier unavailable"
    : `rowid ${violation.rowid}`;
  return { referencing, parent, rowIdentifier };
}

function validateSqliteSource(db) {
  const sourceEncoding = String(db.pragma("encoding", { simple: true })).toUpperCase();
  if (sourceEncoding !== "UTF-8") {
    throw new MigrationInputError(
      `SQLite database encoding ${sourceEncoding || "unknown"} is unsupported; PostgreSQL text migration requires UTF-8 source data.`,
      "SQLITE_ENCODING_UNSUPPORTED",
    );
  }

  const expectedStore = new PlayerStore(":memory:");
  try {
    const expected = expectedStore.db;
    const applicationObjects = db.prepare(`
      SELECT type, name FROM sqlite_master
      WHERE type IN ('table', 'view', 'trigger')
      ORDER BY type, name
    `).all();
    const actualTables = applicationObjects
      .filter(({ type, name }) => type === "table" && !name.startsWith("sqlite_"))
      .map(({ name }) => name)
      .sort();
    const unexpectedViews = applicationObjects
      .filter(({ type, name }) => type === "view" && !name.startsWith("sqlite_"))
      .map(({ name }) => name);
    const unexpectedTriggers = applicationObjects
      .filter(({ type, name }) => type === "trigger" && !name.startsWith("sqlite_"))
      .map(({ name }) => name);
    const expectedTables = MIGRATION_TABLES.map(({ name }) => name).sort();
    if (JSON.stringify(actualTables) !== JSON.stringify(expectedTables)) {
      throw new MigrationInputError(
        "The SQLite source does not have the expected current application tables.",
        "SQLITE_SCHEMA_MISMATCH",
      );
    }
    if (unexpectedViews.length > 0) {
      throw new MigrationInputError(
        `Unexpected SQLite views found: ${unexpectedViews.join(", ")}.`,
        "SQLITE_UNEXPECTED_OBJECT",
      );
    }
    if (unexpectedTriggers.length > 0) {
      throw new MigrationInputError(
        `Unexpected SQLite triggers found: ${unexpectedTriggers.join(", ")}.`,
        "SQLITE_UNEXPECTED_OBJECT",
      );
    }

    for (const table of MIGRATION_TABLES) compareSqliteTableSchema(db, expected, table);
    for (const table of MIGRATION_TABLES) {
      validateStoredValues(db, table);
      validateUtf8TextValues(db, table);
      validateCheckValues(db, expected, table);
    }

    const integrity = db.pragma("integrity_check");
    if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") {
      throw new MigrationInputError(
        `SQLite integrity check failed: ${integrity[0]?.integrity_check ?? "unknown integrity error"}.`,
        "SQLITE_INTEGRITY_FAILED",
      );
    }

    const foreignKeyViolations = db.pragma("foreign_key_check");
    if (foreignKeyViolations.length > 0) {
      const violation = foreignKeyViolations[0];
      const details = describeForeignKeyViolation(db, violation);
      throw new MigrationInputError(
        `SQLite foreign-key violation in referencing table ${details.referencing}, ${details.rowIdentifier}, referencing parent ${details.parent}.`,
        "SQLITE_FOREIGN_KEY_FAILED",
      );
    }
  } finally {
    expectedStore.close();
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