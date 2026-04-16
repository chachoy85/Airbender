-- Canonical mirror of Airtable Meta (bases → tables → fields) for PostgreSQL.
-- Import order: airtable_bases → airtable_tables → airtable_fields (single transaction;
-- inverse_link_field_id uses DEFERRABLE so link pairs can load in one commit).

CREATE TABLE IF NOT EXISTS airtable_bases (
  base_id TEXT PRIMARY KEY CHECK (base_id ~ '^app[a-zA-Z0-9]{14}$'),
  base_name TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS airtable_tables (
  table_id TEXT PRIMARY KEY,
  base_id TEXT NOT NULL REFERENCES airtable_bases (base_id) ON DELETE CASCADE,
  table_name TEXT NOT NULL,
  field_count INTEGER NOT NULL CHECK (field_count >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_airtable_tables_base_id ON airtable_tables (base_id);

CREATE TABLE IF NOT EXISTS airtable_fields (
  field_id TEXT PRIMARY KEY,
  table_id TEXT NOT NULL REFERENCES airtable_tables (table_id) ON DELETE CASCADE,
  field_name TEXT NOT NULL,
  field_type TEXT NOT NULL,
  field_options JSONB,
  linked_to_table_id TEXT REFERENCES airtable_tables (table_id) ON DELETE SET NULL,
  inverse_link_field_id TEXT REFERENCES airtable_fields (field_id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_airtable_fields_table_id ON airtable_fields (table_id);
CREATE INDEX IF NOT EXISTS idx_airtable_fields_linked_to_table_id ON airtable_fields (linked_to_table_id);

COMMENT ON TABLE airtable_bases IS 'Airtable base id (app…) and human-readable name from Meta list-bases.';
COMMENT ON TABLE airtable_tables IS 'Per-base tables; field_count matches Airtable schema at export time.';
COMMENT ON TABLE airtable_fields IS 'Per-table fields; FKs encode same-base link metadata (multipleRecordLinks).';
