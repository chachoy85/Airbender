#!/usr/bin/env node
/**
 * Reads Airbender /api/inspect JSON (or same-shaped export) and prints SQL
 * to upsert into postgres/airtable_meta_schema.sql tables.
 *
 * Usage: node scripts/json-to-postgres-sql.mjs path/to/export.json
 */

import fs from "node:fs";

/** @param {string} s */
function sqlStr(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}

/** @param {unknown} v */
function sqlJsonb(v) {
  if (v == null) return "NULL";
  return sqlStr(JSON.stringify(v)) + "::jsonb";
}

function usage() {
  console.error("Usage: node scripts/json-to-postgres-sql.mjs <export.json>");
  process.exit(1);
}

const path = process.argv[2];
if (!path) usage();

let raw;
try {
  raw = fs.readFileSync(path, "utf8");
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}

/** @type {{ baseId?: string, baseName?: string | null, tables?: any[], fields?: any[] }} */
let doc;
try {
  doc = JSON.parse(raw);
} catch {
  console.error("Invalid JSON.");
  process.exit(1);
}

const baseId = doc.baseId && String(doc.baseId).trim();
if (!baseId || !/^app[a-zA-Z0-9]{14}$/.test(baseId)) {
  console.error("JSON must include baseId (app + 14 alphanumerics).");
  process.exit(1);
}

const baseName = doc.baseName != null && String(doc.baseName).trim() !== "" ? String(doc.baseName) : "Unknown base";

const tables = Array.isArray(doc.tables) ? doc.tables : [];
const fields = Array.isArray(doc.fields) ? doc.fields : [];

const lines = [];
lines.push("BEGIN;");
lines.push("SET CONSTRAINTS ALL DEFERRED;");

lines.push(
  "INSERT INTO airtable_bases (base_id, base_name) VALUES (" +
    sqlStr(baseId) +
    ", " +
    sqlStr(baseName) +
    ") ON CONFLICT (base_id) DO UPDATE SET base_name = EXCLUDED.base_name, updated_at = now();"
);

for (const t of tables) {
  const tid = t.tableId && String(t.tableId);
  const tname = t.tableName != null ? String(t.tableName) : "";
  const fc = Number.isFinite(t.fieldCount) ? Math.max(0, Math.floor(t.fieldCount)) : 0;
  if (!tid) continue;
  lines.push(
    "INSERT INTO airtable_tables (table_id, base_id, table_name, field_count) VALUES (" +
      sqlStr(tid) +
      ", " +
      sqlStr(baseId) +
      ", " +
      sqlStr(tname) +
      ", " +
      fc +
      ") ON CONFLICT (table_id) DO UPDATE SET base_id = EXCLUDED.base_id, table_name = EXCLUDED.table_name, field_count = EXCLUDED.field_count, updated_at = now();"
  );
}

for (const f of fields) {
  const fid = f.fieldId && String(f.fieldId);
  const tid = f.tableId && String(f.tableId);
  if (!fid || !tid) continue;
  const fname = f.currentFieldName != null ? String(f.currentFieldName) : "";
  const ftype = f.fieldType != null ? String(f.fieldType) : "";
  const opts = f.fieldOptions != null ? f.fieldOptions : null;
  const linkedTo = f.linkedToTableId != null ? String(f.linkedToTableId) : null;
  const inv = f.sourceFieldIdInOtherTable != null ? String(f.sourceFieldIdInOtherTable) : null;

  const linkedSql = linkedTo ? sqlStr(linkedTo) : "NULL";
  const invSql = inv ? sqlStr(inv) : "NULL";

  lines.push(
    "INSERT INTO airtable_fields (field_id, table_id, field_name, field_type, field_options, linked_to_table_id, inverse_link_field_id) VALUES (" +
      sqlStr(fid) +
      ", " +
      sqlStr(tid) +
      ", " +
      sqlStr(fname) +
      ", " +
      sqlStr(ftype) +
      ", " +
      sqlJsonb(opts) +
      ", " +
      linkedSql +
      ", " +
      invSql +
      ") ON CONFLICT (field_id) DO UPDATE SET table_id = EXCLUDED.table_id, field_name = EXCLUDED.field_name, field_type = EXCLUDED.field_type, field_options = EXCLUDED.field_options, linked_to_table_id = EXCLUDED.linked_to_table_id, inverse_link_field_id = EXCLUDED.inverse_link_field_id, updated_at = now();"
  );
}

lines.push("COMMIT;");
console.log(lines.join("\n"));
