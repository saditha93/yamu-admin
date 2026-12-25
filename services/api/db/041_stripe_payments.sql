-- Phase 4/5: Stripe card payment sessions, webhook settlement, and audited refunds.
CREATE TABLE IF NOT EXISTS yamu.trip_payments (
  trip_id uuid PRIMARY KEY REFERENCES yamu.trips(id) ON DELETE CASCADE,
  rider_id uuid NOT NULL REFERENCES yamu.accounts(id),
  provider text NOT NULL DEFAULT 'stripe' CHECK (provider IN ('stripe')),
  session_id text UNIQUE,
  payment_intent_id text,
  amount_minor integer NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL DEFAULT 'LKR',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed', 'refunded')),
  checkout_url text,
  paid_at timestamptz,
  refunded_at timestamptz,
  refund_id text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
  GRANT SELECT, INSERT, UPDATE ON yamu.trip_payments TO yamu_runtime;
END IF; END $$;
