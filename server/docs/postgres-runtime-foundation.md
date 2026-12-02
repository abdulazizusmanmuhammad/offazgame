# PostgreSQL runtime foundation

The PostgreSQL runtime foundation is separate from the active SQLite backend.

## Configuration

Set `OFFAZGAME_POSTGRES_DATABASE_URL` only when a PostgreSQL runtime store is explicitly approved and initialized. The migration tool continues to use `OFFAZGAME_MIGRATION_DATABASE_URL` and does not read this runtime setting.

Remote runtime connections require certificate-verifying TLS. The URL may omit `sslmode` or may use `sslmode=verify-full`; insecure TLS modes and alternate certificate overrides are rejected. Loopback disposable connections may use plaintext or `sslmode=verify-full`.

Optional pool settings:

- `POSTGRES_POOL_MAX`
- `POSTGRES_IDLE_TIMEOUT_MS`
- `POSTGRES_CONNECTION_TIMEOUT_MS`
- `POSTGRES_STATEMENT_TIMEOUT_MS`

## Usage

```js
import {
  PostgresPlayerStore,
  readPostgresRuntimeConfig,
} from "./src/postgresRuntime.js";

const config = readPostgresRuntimeConfig();
const store = new PostgresPlayerStore({ config });
await store.initialize();
// Authentication and all PlayerStore operations remain future work.
await store.close();
```

For automated and disposable testing, pass an injected `pool` object instead of constructing a real `pg.Pool`.

## Local tests

The runtime foundation tests use PGlite where a PostgreSQL-compatible local query result is useful. PGlite is a local compatibility engine, not a substitute for testing Supabase, real network TLS, role grants, RLS, or PostgreSQL process configuration.

Run:

```powershell
cd server
node --test test/postgresRuntime.test.js
npm test
```
