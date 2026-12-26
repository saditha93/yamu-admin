-- P0 Sri Lanka Launch: Text.lk +94 SMS OTP Challenges & PayHere Local LKR Card Payments.

ALTER TABLE yamu.accounts
  ADD COLUMN IF NOT EXISTS phone_e164 text;
CREATE UNIQUE INDEX IF NOT EXISTS accounts_phone_e164_uidx
  ON yamu.accounts(phone_e164) WHERE phone_e164 IS NOT NULL;

CREATE TABLE IF NOT EXISTS yamu.sms_otp_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_e164 text NOT NULL CHECK (phone_e164 ~ '^\+947[0-9]{8}$'),
  role text NOT NULL CHECK (role IN ('rider', 'driver')),
  code_hash text NOT NULL,
  display_name text,
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS sms_otp_phone_idx ON yamu.sms_otp_challenges(phone_e164, created_at DESC);

ALTER TABLE yamu.trip_payments
  DROP CONSTRAINT IF EXISTS trip_payments_provider_check;
ALTER TABLE yamu.trip_payments
  ADD CONSTRAINT trip_payments_provider_check
  CHECK (provider IN ('stripe', 'paypal', 'lankaqr', 'payhere'));

ALTER TABLE yamu.trip_payments
  ADD COLUMN IF NOT EXISTS payhere_payload jsonb;

DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname = 'yamu_runtime') THEN
  GRANT SELECT, INSERT, UPDATE ON yamu.sms_otp_challenges TO yamu_runtime;
END IF; END $$;
