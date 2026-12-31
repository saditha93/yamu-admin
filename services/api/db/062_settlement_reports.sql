CREATE TABLE yamu.reconciliation_runs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 period text NOT NULL,
 source text NOT NULL,
 rows_json jsonb NOT NULL,
 created_by uuid NOT NULL REFERENCES yamu.accounts,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 revision integer NOT NULL DEFAULT 0,
 closed boolean NOT NULL DEFAULT false,
 note text NOT NULL DEFAULT '',
 reviewed_by uuid REFERENCES yamu.accounts
);
ALTER TABLE yamu.reconciliation_runs ENABLE ROW LEVEL SECURITY;
CREATE INDEX reconciliation_history ON yamu.reconciliation_runs(period,source,created_at DESC);
ALTER TABLE yamu.driver_payouts ADD COLUMN is_offset boolean NOT NULL DEFAULT false;
UPDATE yamu.driver_payouts SET is_offset=true WHERE reference LIKE 'AUTO-OFFSET-% (offset against cash commission)';
DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
 GRANT SELECT,INSERT ON yamu.reconciliation_runs TO yamu_runtime;
 GRANT UPDATE(revision,closed,note,reviewed_by) ON yamu.reconciliation_runs TO yamu_runtime;
 CREATE POLICY runtime_runs ON yamu.reconciliation_runs TO yamu_runtime USING(true) WITH CHECK(true);
END IF; END $$;
