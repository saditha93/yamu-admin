-- A durable claim prevents duplicate external requests after concurrent clicks or timeouts.
ALTER TABLE yamu.trip_payments ADD COLUMN IF NOT EXISTS refund_started_at timestamptz;
ALTER TABLE yamu.trip_payments ADD COLUMN IF NOT EXISTS reversal_reason text;
CREATE TABLE IF NOT EXISTS yamu.bank_confirmations (
 transaction_id text PRIMARY KEY,
 reference text NOT NULL UNIQUE,
 amount_minor integer NOT NULL CHECK(amount_minor>0),
 confirmed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE yamu.bank_confirmations ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
 GRANT SELECT,INSERT ON yamu.bank_confirmations TO yamu_runtime;
 CREATE POLICY runtime_bank_confirmations ON yamu.bank_confirmations TO yamu_runtime USING(true) WITH CHECK(true);
END IF; END $$;
