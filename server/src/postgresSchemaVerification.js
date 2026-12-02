import { randomUUID } from "node:crypto";

export class PostgresSchemaMismatchError extends Error {
  constructor(message) {
    super(message);
    this.name = "PostgresSchemaMismatchError";
    this.code = "POSTGRES_SCHEMA_MISMATCH";
  }
}

function quoteIdentifier(identifier) {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function normalizeSchemaName(definition, schemaName) {
  return definition
    .replaceAll(`"${schemaName}".`, "__migration_schema__.")
    .replaceAll(`${schemaName}.`, "__migration_schema__.")
    .replaceAll('"public".', "__migration_schema__.")
    .replaceAll("public.", "__migration_schema__.");
}

async function runSchemaSql(client, schemaSql) {
  const statements = schemaSql.split(";").map((statement) => statement.trim()).filter(Boolean);
  for (const statement of statements) await client.query(statement);
}

async function readSchemaCatalog(client, schemaName, tableNames) {
  const tables = await client.query(`
    SELECT relation.relname AS table_name, relation.relkind, relation.relpersistence
    FROM pg_class AS relation
    JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
    WHERE namespace.nspname = $1
      AND relation.relname = ANY($2::text[])
      AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
    ORDER BY relation.relname
  `, [schemaName, tableNames]);

  const columns = await client.query(`
    SELECT table_name, column_name, ordinal_position, data_type, udt_name,
      is_nullable, column_default, collation_name, is_identity, is_generated
    FROM information_schema.columns
    WHERE table_schema = $1 AND table_name = ANY($2::text[])
    ORDER BY table_name, ordinal_position
  `, [schemaName, tableNames]);

  const constraints = await client.query(`
    SELECT table_relation.relname AS table_name,
      constraint_row.conname AS constraint_name,
      constraint_row.contype AS constraint_type,
      ARRAY(
        SELECT attribute.attname::text
        FROM unnest(constraint_row.conkey) WITH ORDINALITY AS key_row(attnum, ordinal_position)
        JOIN pg_attribute AS attribute
          ON attribute.attrelid = constraint_row.conrelid AND attribute.attnum = key_row.attnum
        ORDER BY key_row.ordinal_position
      ) AS columns,
      referenced_relation.relname AS referenced_table,
      ARRAY(
        SELECT attribute.attname::text
        FROM unnest(constraint_row.confkey) WITH ORDINALITY AS key_row(attnum, ordinal_position)
        JOIN pg_attribute AS attribute
          ON attribute.attrelid = constraint_row.confrelid AND attribute.attnum = key_row.attnum
        ORDER BY key_row.ordinal_position
      ) AS referenced_columns,
      constraint_row.confmatchtype AS match_type,
      constraint_row.confupdtype AS update_action,
      constraint_row.confdeltype AS delete_action,
      CASE WHEN constraint_row.contype = 'c'
        THEN pg_get_expr(constraint_row.conbin, constraint_row.conrelid, true)
        ELSE NULL
      END AS check_expression,
      constraint_row.convalidated AS is_validated,
      constraint_row.condeferrable AS is_deferrable,
      constraint_row.condeferred AS is_initially_deferred
    FROM pg_constraint AS constraint_row
    JOIN pg_class AS table_relation ON table_relation.oid = constraint_row.conrelid
    JOIN pg_namespace AS namespace ON namespace.oid = table_relation.relnamespace
    LEFT JOIN pg_class AS referenced_relation ON referenced_relation.oid = constraint_row.confrelid
    WHERE namespace.nspname = $1
      AND table_relation.relname = ANY($2::text[])
      AND constraint_row.contype IN ('p', 'f', 'u', 'c')
    ORDER BY table_relation.relname, constraint_row.contype, constraint_row.conname
  `, [schemaName, tableNames]);

  const indexes = await client.query(`
    SELECT table_relation.relname AS table_name,
      index_relation.relname AS index_name,
      pg_get_indexdef(index_row.indexrelid) AS definition,
      index_row.indisunique AS is_unique,
      index_row.indisprimary AS is_primary,
      index_row.indisexclusion AS is_exclusion,
      index_row.indisvalid AS is_valid,
      index_row.indisready AS is_ready,
      index_row.indislive AS is_live
    FROM pg_index AS index_row
    JOIN pg_class AS table_relation ON table_relation.oid = index_row.indrelid
    JOIN pg_namespace AS namespace ON namespace.oid = table_relation.relnamespace
    JOIN pg_class AS index_relation ON index_relation.oid = index_row.indexrelid
    WHERE namespace.nspname = $1
      AND table_relation.relname = ANY($2::text[])
    ORDER BY table_relation.relname, index_relation.relname
  `, [schemaName, tableNames]);

  return {
    tables: tables.rows,
    columns: columns.rows,
    constraints: constraints.rows.map((row) => ({
      ...row,
      check_expression: row.check_expression?.replace(/\s+/g, " ").trim() ?? null,
    })),
    indexes: indexes.rows.map((row) => ({
      ...row,
      definition: normalizeSchemaName(row.definition, schemaName),
    })),
  };
}

function formatNames(names) {
  if (names.length === 0) return "none";
  const shown = names.slice(0, 5).join(", ");
  return names.length > 5 ? `${shown}, and ${names.length - 5} more` : shown;
}

function raiseMismatch(category, tableName, missing, unexpected, incorrect) {
  const details = [];
  if (missing.length > 0) details.push(`missing: ${formatNames(missing)}`);
  if (unexpected.length > 0) details.push(`unexpected: ${formatNames(unexpected)}`);
  if (incorrect.length > 0) details.push(`incorrect: ${formatNames(incorrect)}`);
  const target = tableName === "(public)" ? "public schema" : `public.${tableName}`;
  throw new PostgresSchemaMismatchError(
    `PostgreSQL schema verification failed for ${target}: ${category} mismatch (${details.join("; ")}).`,
  );
}

function compareTables(expected, actual, tableNames) {
  const expectedByName = new Map(expected.map((row) => [row.table_name, row]));
  const actualByName = new Map(actual.map((row) => [row.table_name, row]));
  const missing = tableNames.filter((name) => !actualByName.has(name));
  const incorrect = tableNames.filter((name) => expectedByName.has(name)
    && actualByName.has(name)
    && JSON.stringify(expectedByName.get(name)) !== JSON.stringify(actualByName.get(name)));
  if (missing.length > 0 || incorrect.length > 0) {
    raiseMismatch("tables", "(public)", missing, [], incorrect);
  }
}

function compareRows(category, expected, actual, tableNames, keyField) {
  for (const tableName of tableNames) {
    const expectedRows = expected.filter((row) => row.table_name === tableName);
    const actualRows = actual.filter((row) => row.table_name === tableName);
    const expectedByKey = new Map(expectedRows.map((row) => [row[keyField], row]));
    const actualByKey = new Map(actualRows.map((row) => [row[keyField], row]));
    const missing = [...expectedByKey.keys()].filter((key) => !actualByKey.has(key));
    const unexpected = [...actualByKey.keys()].filter((key) => !expectedByKey.has(key));
    const incorrect = [...expectedByKey.keys()].filter((key) => actualByKey.has(key)
      && JSON.stringify(expectedByKey.get(key)) !== JSON.stringify(actualByKey.get(key)));
    if (missing.length > 0 || unexpected.length > 0 || incorrect.length > 0) {
      raiseMismatch(category, tableName, missing, unexpected, incorrect);
    }
  }
}

function compareConstraints(expected, actual, tableNames, constraintType, label) {
  const expectedRows = expected.filter((row) => row.constraint_type === constraintType);
  const actualRows = actual.filter((row) => row.constraint_type === constraintType);
  compareRows(label, expectedRows, actualRows, tableNames, "constraint_name");
}

function compareCatalogs(expected, actual, tableNames) {
  compareTables(expected.tables, actual.tables, tableNames);
  compareRows("columns", expected.columns, actual.columns, tableNames, "column_name");
  compareConstraints(expected.constraints, actual.constraints, tableNames, "p", "primary keys");
  compareConstraints(expected.constraints, actual.constraints, tableNames, "f", "foreign keys");
  compareConstraints(expected.constraints, actual.constraints, tableNames, "u", "unique constraints");
  compareConstraints(expected.constraints, actual.constraints, tableNames, "c", "check constraints");
  compareRows("indexes", expected.indexes, actual.indexes, tableNames, "index_name");
}

export async function verifyPostgresSchema(client, schemaSql, tableNames) {
  const expectedSchemaName = `offazgame_expected_${randomUUID().replaceAll("-", "")}`;
  const quotedExpectedSchema = quoteIdentifier(expectedSchemaName);
  let schemaCreated = false;

  try {
    await client.query(`CREATE SCHEMA ${quotedExpectedSchema}`);
    schemaCreated = true;
    const expectedSchemaSql = schemaSql.replace(/\bpublic\./g, `${quotedExpectedSchema}.`);
    await runSchemaSql(client, expectedSchemaSql);
    const expected = await readSchemaCatalog(client, expectedSchemaName, tableNames);
    const actual = await readSchemaCatalog(client, "public", tableNames);
    compareCatalogs(expected, actual, tableNames);
  } finally {
    if (schemaCreated) await client.query(`DROP SCHEMA ${quotedExpectedSchema} CASCADE`);
  }
}