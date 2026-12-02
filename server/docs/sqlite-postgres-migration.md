# Offline SQLite-to-PostgreSQL migration tool

This tool copies the 12 OFFAZGAME application tables from a SQLite backup into PostgreSQL. It is separate from application startup and does not change authentication, Socket.IO, or the production database configuration.

## Safety behavior

- The source must be supplied explicitly and is opened read-only. The tool does not run `PlayerStore` startup migrations against it.
- Before connecting, the tool pins a read-only SQLite snapshot and compares all source tables against the current `PlayerStore` schema: columns, primary keys, declared types, nullability, defaults, foreign keys, unique constraints, `CHECK` constraints, indexes, and table storage options. It rejects unexpected application tables, views, and triggers while preserving SQLite's internal `sqlite_*` objects. Default comparison accepts only safe equivalent formatting, such as outer numeric parentheses. It also checks PostgreSQL-required nullability and stored SQLite value types, rejects NUL/invalid UTF-8 text, evaluates expected `CHECK` constraints, and runs `integrity_check` and `foreign_key_check`. Validation errors identify the table, column, constraint expression, and rowid where available. Older or altered schemas are rejected; the source is never upgraded or modified.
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

## Backend-only PostgreSQL security preparation

The local draft migrations/postgres/002_backend_only_security.sql is separate from the data migration and is never run by the migration tool. Do not apply it until source and destination data are verified and the security plan is approved. It is a one-time transaction; role conflicts, missing tables, unexpected memberships, existing policies, or unreviewed dependent objects cause preflight failure. The script does not change table ownership and never drops existing policies.

The draft creates only offazgame_runtime as a login, with no superuser, database/role creation, inherited privileges, or RLS bypass. Its grants are mapped to the current SQLite PlayerStore operations table by table; re-check that map when a PostgreSQL store is implemented. Its RLS policy permits all rows only to this trusted server role and does not provide per-player row isolation. Preserve existing application authentication and enforce player authorization in the backend. Do not use the migration role as the runtime role or expose service_role credentials.

The SQL expects anon, authenticated, service_role, and the temporary offazgame_migrator role to exist. The migration login must be provisioned separately before an approved migration, used only for that migration, and disabled by this hardening script after the tables are verified. It needs database CREATE for the migration verifier temporary schema, schema CREATE for initial DDL, and table ownership or equivalent privileges for DDL/index creation. The current migration tool does not SET ROLE. This SQL preflight requires the 12 migrated tables to be owned by offazgame_migrator; it does not transfer ownership. If another role owns any table, stop and prepare a separately reviewed ownership plan rather than changing it blindly. After hardening, offazgame_migrator is NOLOGIN and its database/schema CREATE is revoked.

The script refuses to continue when API roles are members of other roles, when existing policies are present, when app tables have unexpected owners, or when API-accessible views/functions or app-owned sequences require review. It does not revoke privileges from unrelated objects in public. Audit those objects and effective ACLs separately. Supabase exposed-schema configuration is external to SQL and must be checked; remove public from Data API exposure if browser direct access is not intended.

Default privilege revokes apply to offazgame_migrator. Default ACLs are per object-creating role. Configure them for every future DDL creator, and explicitly add RLS and grants for future tables; PostgreSQL does not enable RLS automatically. Existing table owners bypass RLS unless FORCE ROW LEVEL SECURITY is set. This draft preserves ownership; verify that the existing owner is a protected administrative/migration role and is never used by the app.

No sequences are defined by the current 12-table schema. If a sequence, view, or function is added, review its privileges before exposure. The script fails for app-owned sequences, API-accessible views over app data, and executable SECURITY DEFINER functions in public rather than altering unrelated objects.

The active backend still uses SQLite. Creating offazgame_runtime does not switch the application or introduce Supabase Auth. The direct PostgreSQL connection and credential remain future, separately approved work.

### Static security-draft tests

From the server directory, run: node --test test/postgresSecurityMigration.test.js

These tests inspect SQL text only. They do not execute SQL, connect to PostgreSQL, or verify live catalog state. A disposable PostgreSQL integration test is required after explicit approval and before applying the draft.

## Schema and verification

`migrations\postgres\001_initial_schema.sql` creates the PostgreSQL tables, constraints, and indexes corresponding to the SQLite schema in `src\playerStore.js`. The generated JSON report records source and destination row counts and a per-table content-match result, but never includes record values or hashes.

The migration intentionally fails on an unsupported/legacy schema or any source integrity discrepancy rather than silently skipping tables or transforming records. Review the report and independently verify account login and application behavior before any future production switch; this utility does not perform those later migration steps.