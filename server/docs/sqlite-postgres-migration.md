# Offline SQLite-to-PostgreSQL migration tool

This tool copies the 12 OFFAZGAME application tables from a SQLite backup into PostgreSQL. It is separate from application startup and does not change authentication, Socket.IO, or the production database configuration.

## Safety behavior

- The source must be supplied explicitly and is opened read-only. The tool does not run `PlayerStore` startup migrations against it.
- Before connecting, the tool checks SQLite `integrity_check`, `foreign_key_check`, the exact supported table/column set, and row counts.
- PostgreSQL schema creation and data inserts run inside one transaction. After `CREATE IF NOT EXISTS`, the tool compares the destination catalogs with an isolated reference schema for the migration SQL: tables, columns, primary/foreign/unique/check constraints, and indexes. A mismatch aborts before data insertion. Inserts use `ON CONFLICT DO NOTHING`; existing data is never updated or deleted. A retry is accepted only when schema, every row, and table counts verify exactly.
- A verification failure rolls the transaction back. If a commit or rollback outcome cannot be confirmed, inspect the destination before retrying.
- Remote PostgreSQL hosts are blocked unless `--allow-remote` is present. That switch is only a safety gate; it is not approval to migrate production or connect to Supabase.
- Remote PostgreSQL connections always use TLS with certificate and hostname verification. Connection-string TLS overrides are rejected, except `sslmode=verify-full`, which is removed before the client is configured with explicit verification. For a local loopback disposable database, plaintext is allowed; insecure TLS modes are rejected.
- Password salts/hashes, session token hashes, row values, and database URLs are not written to logs or verification reports.
- `matches.details_json` remains text so its original serialized JSON is preserved exactly. SQLite integer timestamps and counters are mapped to PostgreSQL `BIGINT` without unit conversion.

## Local disposable-database test

From `server\`:

```powershell
node --test test/sqlitePostgresMigration.test.js
```

The tests create a synthetic SQLite database and an embedded, disposable PostgreSQL-compatible database. They do not use the verified backup or access a remote host.

## Manual invocation after separate approval

Do not run this against production or Supabase until migration approval is given. First provision a disposable/local PostgreSQL database for rehearsal and set the migration-only environment variable in the current PowerShell session. Do not put credentials in command-line arguments, source files, or reports.

```powershell
$env:OFFAZGAME_MIGRATION_DATABASE_URL = "<local PostgreSQL connection URL>"
npm run migrate:sqlite:postgres -- --sqlite "C:\Users\LENOVO\Documents\offazgame-sqlite-backups\step2-20261202T004631Z\offazgame.sqlite" --report "C:\Users\LENOVO\Documents\offazgame-sqlite-backups\step2-20261202T004631Z\verification-report.json"
```

Choose a new report filename for every run; existing report files are never overwritten. The destination URL must be explicit, and the tool deliberately does not read the app's `DATABASE_URL` or `.env` files.

For any future, separately approved remote rehearsal, the command also requires `--allow-remote`. Do not add that flag for this offline-tooling task. No connection to Supabase, production migration, authentication switch, or application database change is performed as part of creating or testing this tool.

## Schema and verification

`migrations\postgres\001_initial_schema.sql` creates the PostgreSQL tables, constraints, and indexes corresponding to the SQLite schema in `src\playerStore.js`. The generated JSON report records source and destination row counts and a per-table content-match result, but never includes record values or hashes.

The migration intentionally fails on an unsupported/legacy schema or any source integrity discrepancy rather than silently skipping tables or transforming records. Review the report and independently verify account login and application behavior before any future production switch; this utility does not perform those later migration steps.