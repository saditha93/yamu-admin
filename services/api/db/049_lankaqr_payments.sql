-- LankaQR (EMVCo Sri Lanka LKR QR) support on trip_payments.
ALTER TABLE yamu.trip_payments
  DROP CONSTRAINT IF EXISTS trip_payments_provider_check;

ALTER TABLE yamu.trip_payments
  ADD CONSTRAINT trip_payments_provider_check CHECK (provider IN ('stripe', 'paypal', 'lankaqr'));

ALTER TABLE yamu.trip_payments
  ADD COLUMN IF NOT EXISTS qr_payload text;

DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
  GRANT SELECT, INSERT, UPDATE ON yamu.trip_payments TO yamu_runtime;
END IF; END $$;
