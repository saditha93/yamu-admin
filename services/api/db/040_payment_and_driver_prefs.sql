-- Phase 4 Sprint 2: Trip payment method scaffold & driver On My Way / back-to-back preferences.
ALTER TABLE yamu.trips
  ADD COLUMN IF NOT EXISTS payment_method text NOT NULL DEFAULT 'cash'
  CHECK (payment_method IN ('cash', 'lankaqr', 'card', 'wallet'));

CREATE TABLE IF NOT EXISTS yamu.driver_preferences (
  driver_id uuid PRIMARY KEY REFERENCES yamu.accounts(id) ON DELETE CASCADE,
  destination_label text CHECK (destination_label IS NULL OR char_length(destination_label) BETWEEN 2 AND 80),
  accept_next_ride boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
  GRANT INSERT(payment_method), UPDATE(payment_method) ON yamu.trips TO yamu_runtime;
  GRANT SELECT, INSERT, UPDATE, DELETE ON yamu.driver_preferences TO yamu_runtime;
END IF; END $$;
