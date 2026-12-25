-- PayPal Checkout v2 support (alongside Stripe) with LKR -> USD settlement tracking.
ALTER TABLE yamu.trip_payments
  DROP CONSTRAINT IF EXISTS trip_payments_provider_check;

ALTER TABLE yamu.trip_payments
  ADD CONSTRAINT trip_payments_provider_check CHECK (provider IN ('stripe', 'paypal'));

ALTER TABLE yamu.trip_payments
  ADD COLUMN IF NOT EXISTS settled_currency text,
  ADD COLUMN IF NOT EXISTS settled_amount numeric(12,2);

DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
  GRANT SELECT, INSERT, UPDATE ON yamu.trip_payments TO yamu_runtime;
END IF; END $$;
