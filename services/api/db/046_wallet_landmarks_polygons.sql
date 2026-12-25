-- Group A Production Completion: Rider Wallet Ledger, Admin Pickup Landmarks, Polygon Geofences, and Driver Online Payouts.
CREATE TABLE IF NOT EXISTS yamu.rider_wallet_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_id uuid NOT NULL REFERENCES yamu.accounts(id) ON DELETE CASCADE,
  trip_id uuid REFERENCES yamu.trips(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('topup', 'refund', 'ride_debit', 'adjustment')),
  amount_minor integer NOT NULL CHECK (amount_minor <> 0),
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 200),
  actor_id uuid REFERENCES yamu.accounts(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS rider_wallet_rider_idx ON yamu.rider_wallet_entries(rider_id, created_at DESC);

CREATE TABLE IF NOT EXISTS yamu.pickup_landmarks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  route_id uuid NOT NULL REFERENCES yamu.service_routes(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  category text NOT NULL DEFAULT 'landmark' CHECK (char_length(category) BETWEEN 2 AND 30),
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS pickup_landmarks_route_idx ON yamu.pickup_landmarks(route_id) WHERE enabled;

ALTER TABLE yamu.service_routes
  ADD COLUMN IF NOT EXISTS geofence_polygon jsonb;

CREATE TABLE IF NOT EXISTS yamu.driver_payouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id uuid NOT NULL REFERENCES yamu.accounts(id) ON DELETE CASCADE,
  amount_minor integer NOT NULL CHECK (amount_minor > 0),
  reference text NOT NULL CHECK (char_length(reference) BETWEEN 2 AND 120),
  actor_id uuid REFERENCES yamu.accounts(id),
  paid_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS driver_payouts_driver_idx ON yamu.driver_payouts(driver_id, paid_at DESC);

DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
  GRANT SELECT, INSERT ON yamu.rider_wallet_entries TO yamu_runtime;
  GRANT SELECT, INSERT, UPDATE, DELETE ON yamu.pickup_landmarks TO yamu_runtime;
  GRANT SELECT, INSERT ON yamu.driver_payouts TO yamu_runtime;
  GRANT UPDATE(geofence_polygon) ON yamu.service_routes TO yamu_runtime;
END IF; END $$;
