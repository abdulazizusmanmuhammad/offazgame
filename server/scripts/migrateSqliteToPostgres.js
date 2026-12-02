import { Client } from "pg";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MigrationExecutionError,
  MigrationInputError,
  migrateSqliteToPostgres,
  openValidatedSqliteSource,
  writeVerificationReport,
} from "../src/sqlitePostgresMigration.js";

const SCHEMA_PATH = fileURLToPath(new URL("../migrations/postgres/001_initial_schema.sql", import.meta.url));

function parseArguments(argv) {
  const options = { sqlitePath: null, reportPath: null, allowRemote: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") {
      options.help = true;
    } else if (argument === "--allow-remote") {
      options.allowRemote = true;
    } else if (argument === "--sqlite" || argument === "--report") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) {
        throw new MigrationInputError(`${argument} requires a path.`, "ARGUMENT_VALUE_REQUIRED");
      }
      if (argument === "--sqlite") options.sqlitePath = value;
      else options.reportPath = value;
      index += 1;
    } else {
      throw new MigrationInputError("An unsupported command-line option was provided.", "ARGUMENT_INVALID");
    }
  }
  return options;
}

function printUsage() {
  console.log("Usage: npm run migrate:sqlite:postgres -- --sqlite <backup.sqlite> [--report <new-report.json>] [--allow-remote]");
  console.log("Requires OFFAZGAME_MIGRATION_DATABASE_URL. Remote destinations require --allow-remote.");
}

function readDestinationUrl(allowRemote) {
  const value = process.env.OFFAZGAME_MIGRATION_DATABASE_URL;
  if (!value) {
    throw new MigrationInputError(
      "Set OFFAZGAME_MIGRATION_DATABASE_URL explicitly before running the migration.",
      "DATABASE_URL_REQUIRED",
    );
  }

  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new MigrationInputError("The migration database URL is invalid.", "DATABASE_URL_INVALID");
  }
  if (!["postgres:", "postgresql:"].includes(parsed.protocol) || !parsed.hostname) {
    throw new MigrationInputError("The migration database URL must use PostgreSQL.", "DATABASE_URL_INVALID");
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const isLoopback = host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (!isLoopback && !allowRemote) {
    throw new MigrationInputError(
      "Remote PostgreSQL destinations are disabled unless --allow-remote is explicitly supplied.",
      "REMOTE_DESTINATION_BLOCKED",
    );
  }
  return value;
}

function resolveReportPath(reportPath) {
  if (reportPath) return resolve(reportPath);
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  return resolve(process.cwd(), `sqlite-postgres-verification-${timestamp}.json`);
}

function ensureReportPathAvailable(reportPath) {
  if (existsSync(reportPath)) {
    throw new MigrationInputError("The report path already exists; choose a new path.", "REPORT_ALREADY_EXISTS");
  }
  const parent = dirname(reportPath);
  try {
    if (!statSync(parent).isDirectory()) throw new Error();
  } catch {
    throw new MigrationInputError("The report directory must already exist.", "REPORT_DIRECTORY_INVALID");
  }
}

function summarize(report, reportPath) {
  console.log(`Migration status: ${report.status}`);
  console.log(`Verification report: ${reportPath}`);
  for (const [table, result] of Object.entries(report.tables)) {
    console.log(`${table}: source=${result.sourceRows}, destination=${result.destinationRows}, verified=${result.countMatches === true && result.contentMatches === true}`);
  }
}

async function main() {
  let sourceInfo;
  let client;
  let connected = false;
  let reportPath;
  let committed = false;
  try {
    const options = parseArguments(process.argv.slice(2));
    if (options.help) {
      printUsage();
      return;
    }
    if (!options.sqlitePath) {
      throw new MigrationInputError("Provide an explicit --sqlite backup path.", "SOURCE_PATH_REQUIRED");
    }
    reportPath = resolveReportPath(options.reportPath);
    ensureReportPathAvailable(reportPath);
    const databaseUrl = readDestinationUrl(options.allowRemote);

    sourceInfo = openValidatedSqliteSource(options.sqlitePath);
    let schemaSql;
    try {
      schemaSql = readFileSync(SCHEMA_PATH, "utf8");
    } catch {
      throw new MigrationInputError("The PostgreSQL schema migration file is unavailable.", "SCHEMA_FILE_UNAVAILABLE");
    }

    client = new Client({ connectionString: databaseUrl });
    await client.connect();
    connected = true;
    const report = await migrateSqliteToPostgres({ sourceInfo, client, schemaSql });
    committed = report.transactionOutcome === "committed";
    writeVerificationReport(reportPath, report);
    summarize(report, reportPath);
  } catch (error) {
    if (error instanceof MigrationExecutionError && reportPath && !existsSync(reportPath)) {
      try {
        writeVerificationReport(reportPath, error.report);
        summarize(error.report, reportPath);
      } catch {
        console.error("Migration failed and the verification report could not be saved.");
      }
    } else if (committed) {
      console.error("Migration committed, but its verification report could not be saved.");
    }

    if (error instanceof MigrationInputError || error instanceof MigrationExecutionError) {
      console.error(`${error.message} (${error.code}).`);
    } else {
      console.error("Migration failed because the PostgreSQL connection or migration process reported an error.");
    }
    process.exitCode = 1;
  } finally {
    sourceInfo?.db.close();
    if (connected) {
      try {
        await client.end();
      } catch {
        console.error("The PostgreSQL client did not close cleanly.");
        process.exitCode = 1;
      }
    }
  }
}

await main();