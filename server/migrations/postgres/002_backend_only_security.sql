-- One-time backend-only hardening. Apply only after the PostgreSQL schema and
-- data migration have been independently verified and this plan is approved.
-- Run the complete file as a database administrator in one transaction.
-- This configuration does not read or modify player data.

BEGIN;

DO $preflight$
DECLARE
  app_tables text[] := ARRAY[
    'players', 'sessions', 'friendships', 'matches', 'match_players',
    'ranking_totals', 'ranking_history', 'coin_wallets', 'coin_transactions',
    'player_inventory', 'player_equipped_items', 'coin_economy_transactions'
  ];
BEGIN
  IF EXISTS (
    SELECT required.role_name
    FROM unnest(ARRAY['anon', 'authenticated', 'service_role', 'offazgame_migrator']) AS required(role_name)
    WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = required.role_name)
  ) THEN
    RAISE EXCEPTION 'Required Supabase API or migration role is missing; inspect roles before applying security configuration';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'offazgame_runtime') THEN
    RAISE EXCEPTION 'offazgame_runtime already exists; inspect its attributes and privileges before applying security configuration';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'offazgame_migrator'
      AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolinherit)
  ) THEN
    RAISE EXCEPTION 'offazgame_migrator has excessive role attributes; correct it before proceeding';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_auth_members AS membership
    JOIN pg_roles AS member_role ON member_role.oid = membership.member
    JOIN pg_roles AS granted_role ON granted_role.oid = membership.roleid
    WHERE member_role.rolname IN ('anon', 'authenticated', 'service_role', 'offazgame_migrator')
       OR granted_role.rolname = 'offazgame_migrator'
  ) THEN
    RAISE EXCEPTION 'Unexpected API-role or migration-role membership found; review memberships and effective privileges before proceeding';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('anon', 'authenticated') AND rolbypassrls
  ) THEN
    RAISE EXCEPTION 'A browser-facing role has BYPASSRLS; correct role attributes before proceeding';
  END IF;

  IF EXISTS (
    SELECT expected.table_name
    FROM unnest(app_tables) AS expected(table_name)
    WHERE NOT EXISTS (
      SELECT 1
      FROM pg_class AS relation
      JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
      WHERE namespace.nspname = 'public'
        AND relation.relname = expected.table_name
        AND relation.relkind IN ('r', 'p')
    )
  ) THEN
    RAISE EXCEPTION 'One or more required application tables are missing from public; inspect the schema before proceeding';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_class AS relation
    JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
    JOIN pg_roles AS owner_role ON owner_role.oid = relation.relowner
    WHERE namespace.nspname = 'public'
      AND relation.relname = ANY(app_tables)
      AND owner_role.rolname <> 'offazgame_migrator'
  ) THEN
    RAISE EXCEPTION 'Application tables are not owned by offazgame_migrator; review ownership manually; this script does not change owners';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_policies AS policy
    WHERE policy.schemaname = 'public' AND policy.tablename = ANY(app_tables)
  ) THEN
    RAISE EXCEPTION 'Existing application-table policies found; review them manually; this script will not drop existing policies';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_depend AS dependency
    JOIN pg_rewrite AS rewrite ON dependency.classid = 'pg_rewrite'::regclass
      AND dependency.objid = rewrite.oid
    JOIN pg_class AS view_relation ON view_relation.oid = rewrite.ev_class
    JOIN pg_class AS base_relation ON dependency.refclassid = 'pg_class'::regclass
      AND dependency.refobjid = base_relation.oid
    JOIN pg_namespace AS base_schema ON base_schema.oid = base_relation.relnamespace
    WHERE view_relation.relkind IN ('v', 'm')
      AND view_relation.oid <> base_relation.oid
      AND base_schema.nspname = 'public'
      AND base_relation.relname = ANY(app_tables)
      AND (
        has_table_privilege('anon', view_relation.oid, 'SELECT')
        OR has_table_privilege('authenticated', view_relation.oid, 'SELECT')
        OR has_table_privilege('service_role', view_relation.oid, 'SELECT')
      )
  ) THEN
    RAISE EXCEPTION 'An API-accessible view depends on application data; review view security before proceeding';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc AS proc
    JOIN pg_namespace AS namespace ON namespace.oid = proc.pronamespace
    WHERE namespace.nspname = 'public'
      AND proc.prosecdef
      AND (
        has_function_privilege('anon', proc.oid, 'EXECUTE')
        OR has_function_privilege('authenticated', proc.oid, 'EXECUTE')
        OR has_function_privilege('service_role', proc.oid, 'EXECUTE')
      )
  ) THEN
    RAISE EXCEPTION 'An API role can execute a SECURITY DEFINER function in public; review function access before proceeding';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_depend AS dependency
    JOIN pg_class AS sequence ON sequence.oid = dependency.objid AND sequence.relkind = 'S'
    JOIN pg_class AS table_relation ON table_relation.oid = dependency.refobjid
    JOIN pg_namespace AS namespace ON namespace.oid = table_relation.relnamespace
    WHERE dependency.classid = 'pg_class'::regclass
      AND dependency.refclassid = 'pg_class'::regclass
      AND dependency.deptype IN ('a', 'i')
      AND namespace.nspname = 'public'
      AND table_relation.relname = ANY(app_tables)
  ) THEN
    RAISE EXCEPTION 'An application table has an owned sequence; add and review its explicit privileges before proceeding';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_default_acl AS defaults
    JOIN pg_roles AS creator ON creator.oid = defaults.defaclrole
    CROSS JOIN LATERAL aclexplode(defaults.defaclacl) AS acl
    LEFT JOIN pg_roles AS grantee ON grantee.oid = acl.grantee
    WHERE creator.rolname IN (current_user, 'offazgame_migrator')
      AND defaults.defaclnamespace = 0
      AND (acl.grantee = 0 OR grantee.rolname IN ('anon', 'authenticated', 'service_role'))
  ) THEN
    RAISE EXCEPTION 'Global default privileges expose future objects to PUBLIC or an API role; review creator defaults before proceeding';
  END IF;
END
$preflight$;

CREATE ROLE offazgame_runtime
  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;

DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO offazgame_runtime', current_database());
  EXECUTE format(
    'REVOKE CREATE ON DATABASE %I FROM PUBLIC, anon, authenticated, service_role, offazgame_runtime, offazgame_migrator',
    current_database()
  );
END
$$;

GRANT USAGE ON SCHEMA public TO offazgame_runtime;
REVOKE CREATE ON SCHEMA public
  FROM PUBLIC, anon, authenticated, service_role, offazgame_runtime, offazgame_migrator;

ALTER DEFAULT PRIVILEGES FOR ROLE offazgame_migrator
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE offazgame_migrator
  REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE offazgame_migrator
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated, service_role;

DO $$
DECLARE
  app_table text;
  runtime_privileges text;
  column_record record;
BEGIN
  FOREACH app_table IN ARRAY ARRAY[
    'players', 'sessions', 'friendships', 'matches', 'match_players',
    'ranking_totals', 'ranking_history', 'coin_wallets', 'coin_transactions',
    'player_inventory', 'player_equipped_items', 'coin_economy_transactions'
  ] LOOP
    EXECUTE format(
      'REVOKE ALL PRIVILEGES ON TABLE public.%I FROM PUBLIC, anon, authenticated, service_role, offazgame_migrator',
      app_table
    );
    EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public.%I FROM offazgame_runtime', app_table);
    FOR column_record IN
      SELECT columns.column_name
      FROM information_schema.columns AS columns
      WHERE columns.table_schema = 'public' AND columns.table_name = app_table
    LOOP
      EXECUTE format(
        'REVOKE ALL PRIVILEGES (%I) ON TABLE public.%I FROM PUBLIC, anon, authenticated, service_role, offazgame_migrator',
        column_record.column_name,
        app_table
      );
      EXECUTE format(
        'REVOKE ALL PRIVILEGES (%I) ON TABLE public.%I FROM offazgame_runtime',
        column_record.column_name,
        app_table
      );
    END LOOP;

    CASE app_table
      WHEN 'players' THEN runtime_privileges := 'SELECT, INSERT, UPDATE';
      WHEN 'sessions' THEN runtime_privileges := 'SELECT, INSERT, DELETE';
      WHEN 'friendships' THEN runtime_privileges := 'SELECT, INSERT, UPDATE';
      WHEN 'matches' THEN runtime_privileges := 'SELECT, INSERT';
      WHEN 'match_players' THEN runtime_privileges := 'SELECT, INSERT';
      WHEN 'ranking_totals' THEN runtime_privileges := 'SELECT, INSERT, UPDATE';
      WHEN 'ranking_history' THEN runtime_privileges := 'SELECT, INSERT';
      WHEN 'coin_wallets' THEN runtime_privileges := 'SELECT, INSERT, UPDATE';
      WHEN 'coin_transactions' THEN runtime_privileges := 'SELECT, INSERT, UPDATE';
      WHEN 'player_inventory' THEN runtime_privileges := 'SELECT, INSERT';
      WHEN 'player_equipped_items' THEN runtime_privileges := 'SELECT, INSERT, UPDATE';
      WHEN 'coin_economy_transactions' THEN runtime_privileges := 'SELECT, INSERT';
      ELSE RAISE EXCEPTION 'No runtime privilege map exists for application table %', app_table;
    END CASE;

    EXECUTE format('GRANT %s ON TABLE public.%I TO offazgame_runtime', runtime_privileges, app_table);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', app_table);
    EXECUTE format(
      'CREATE POLICY offazgame_runtime_all ON public.%I FOR ALL TO offazgame_runtime USING (true) WITH CHECK (true)',
      app_table
    );
  END LOOP;
END
$$;

ALTER ROLE offazgame_migrator NOLOGIN;
COMMIT;
