CREATE TABLE IF NOT EXISTS yamu.commission_payments (
 reference text PRIMARY KEY,
 driver_id uuid NOT NULL REFERENCES yamu.accounts,
 provider text NOT NULL CHECK(provider IN ('payhere','lankaqr')),
 amount_minor integer NOT NULL CHECK(amount_minor >= 100),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','failed','reversed')),
 transaction_id text,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(provider, transaction_id)
);
CREATE INDEX IF NOT EXISTS commission_driver ON yamu.commission_payments(driver_id,created_at DESC);
ALTER TABLE yamu.commission_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE yamu.driver_payouts ADD COLUMN IF NOT EXISTS operation_id uuid UNIQUE;
DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
 GRANT SELECT,INSERT,UPDATE ON yamu.commission_payments TO yamu_runtime;
 DROP POLICY IF EXISTS runtime_commission_payments ON yamu.commission_payments;
 CREATE POLICY runtime_commission_payments ON yamu.commission_payments TO yamu_runtime USING(true) WITH CHECK(true);
END IF; END $$;
