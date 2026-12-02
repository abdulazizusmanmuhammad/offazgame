import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const SECURITY_SQL = readFileSync(
  new URL("../migrations/postgres/002_backend_only_security.sql", import.meta.url),
  "utf8",
);
const SECURITY_DOCS = readFileSync(
  new URL("../docs/sqlite-postgres-migration.md", import.meta.url),
  "utf8",
);
const EXPECTED_PRIVILEGES = {
  players: "SELECT, INSERT, UPDATE",
  sessions: "SELECT, INSERT, DELETE",
  friendships: "SELECT, INSERT, UPDATE",
  matches: "SELECT, INSERT",
  match_players: "SELECT, INSERT",
  ranking_totals: "SELECT, INSERT, UPDATE",
  ranking_history: "SELECT, INSERT",
  coin_wallets: "SELECT, INSERT, UPDATE",
  coin_transactions: "SELECT, INSERT, UPDATE",
  player_inventory: "SELECT, INSERT",
  player_equipped_items: "SELECT, INSERT, UPDATE",
  coin_economy_transactions: "SELECT, INSERT",
};

function securityTableList() {
  const start = SECURITY_SQL.indexOf("FOREACH app_table IN ARRAY ARRAY[");
  assert.notEqual(start, -1, "security migration must explicitly enumerate protected tables");
  const end = SECURITY_SQL.indexOf("] LOOP", start);
  assert.notEqual(end, -1, "security table list must be closed");
  return [...SECURITY_SQL.slice(start, end).matchAll(/'([a-z_]+)'/g)].map(([, tableName]) => tableName);
}

test("security migration covers each PostgreSQL application table exactly once", () => {
  assert.deepEqual(securityTableList(), Object.keys(EXPECTED_PRIVILEGES));
});

test("runtime privileges follow the least-privilege store operation map", () => {
  for (const [tableName, privileges] of Object.entries(EXPECTED_PRIVILEGES)) {
    assert.ok(
      SECURITY_SQL.includes("WHEN '" + tableName + "' THEN runtime_privileges := '" + privileges + "'"),
      "missing runtime privilege mapping for " + tableName,
    );
  }
  assert.match(SECURITY_SQL, /CREATE ROLE offazgame_runtime\s+LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS/);
  assert.match(SECURITY_SQL, /GRANT %s ON TABLE public\.%I TO offazgame_runtime/);
  assert.doesNotMatch(SECURITY_SQL, /PASSWORD\s+'[^']+'/i);
});

test("browser access, role membership, and existing policies fail closed", () => {
  assert.match(SECURITY_SQL, /pg_auth_members/);
  assert.match(SECURITY_SQL, /defaults.defaclnamespace = 0/);
  assert.match(SECURITY_SQL, /Unexpected API-role or migration-role membership/);
  assert.match(SECURITY_SQL, /pg_policies/);
  assert.match(SECURITY_SQL, /will not drop existing policies/);
  assert.doesNotMatch(SECURITY_SQL, /DROP POLICY/i);
  assert.match(SECURITY_SQL, /REVOKE ALL PRIVILEGES ON TABLE public\.%I FROM PUBLIC, anon, authenticated, service_role, offazgame_migrator/);
  assert.match(SECURITY_SQL, /REVOKE ALL PRIVILEGES \(%I\) ON TABLE public\.%I FROM PUBLIC, anon, authenticated, service_role, offazgame_migrator/);
  assert.doesNotMatch(SECURITY_SQL, /CREATE POLICY[^;]+TO (PUBLIC|anon|authenticated|service_role)\b/i);
});

test("RLS is enabled per table without ownership changes or policy deletion", () => {
  assert.match(SECURITY_SQL, /ALTER TABLE public\.%I ENABLE ROW LEVEL SECURITY/);
  assert.match(SECURITY_SQL, /CREATE POLICY offazgame_runtime_all ON public\.%I FOR ALL TO offazgame_runtime USING \(true\) WITH CHECK \(true\)/);
  assert.doesNotMatch(SECURITY_SQL, /ALTER TABLE public\.%I OWNER TO/);
});

test("unreviewed table owners, views, functions, sequences, and memberships stop the transaction", () => {
  assert.match(SECURITY_SQL, /owner_role\.rolname <> 'offazgame_migrator'/);
  assert.match(SECURITY_SQL, /An API-accessible view depends on application data/);
  assert.match(SECURITY_SQL, /proc\.prosecdef/);
  assert.match(SECURITY_SQL, /An application table has an owned sequence/);
  assert.match(SECURITY_SQL, /pg_auth_members/);
  assert.match(SECURITY_SQL, /BEGIN;[\s\S]*RAISE EXCEPTION[\s\S]*COMMIT;/);
});

test("migration login is locked and role defaults deny browser access", () => {
  assert.match(SECURITY_SQL, /ALTER ROLE offazgame_migrator NOLOGIN/);
  assert.match(SECURITY_SQL, /REVOKE CREATE ON DATABASE %I FROM PUBLIC, anon, authenticated, service_role, offazgame_runtime, offazgame_migrator/);
  assert.match(SECURITY_SQL, /ALTER DEFAULT PRIVILEGES FOR ROLE offazgame_migrator\s+REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(SECURITY_SQL, /ALTER DEFAULT PRIVILEGES FOR ROLE offazgame_migrator\s+REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated, service_role/);
});

test("documentation explains unapplied SQL and the temporary migration workflow", () => {
  assert.ok(SECURITY_DOCS.includes("002_backend_only_security.sql"));
  assert.match(SECURITY_DOCS, /Do not apply it until source and destination data are verified/i);
  assert.match(SECURITY_DOCS, /migration verifier temporary schema/i);
  assert.match(SECURITY_DOCS, /offazgame_migrator/);
  assert.match(SECURITY_DOCS, /does not provide per-player row isolation/i);
  assert.match(SECURITY_DOCS, /Do not use the migration role as the runtime role/i);
  assert.match(SECURITY_DOCS, /Do not use the migration role as the runtime role/i);
});
