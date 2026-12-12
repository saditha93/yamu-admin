CREATE TABLE yamu.accounts (
  id uuid PRIMARY KEY,
  display_name text NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 100),
  role text NOT NULL CHECK (role IN ('rider', 'driver', 'dispatcher')),
  enabled boolean NOT NULL DEFAULT true
);

CREATE TABLE yamu.service_routes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pickup text NOT NULL,
  dropoff text NOT NULL,
  fare_minor integer NOT NULL CHECK (fare_minor >= 0),
  enabled boolean NOT NULL DEFAULT true
);

CREATE TABLE yamu.quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_id uuid NOT NULL REFERENCES yamu.accounts,
  route_id uuid NOT NULL REFERENCES yamu.service_routes,
  pickup text NOT NULL,
  dropoff text NOT NULL,
  fare_minor integer NOT NULL CHECK (fare_minor >= 0),
  expires_at timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '5 minutes')
);

CREATE TABLE yamu.trips (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_id uuid NOT NULL UNIQUE REFERENCES yamu.quotes,
  rider_id uuid NOT NULL REFERENCES yamu.accounts,
  driver_id uuid REFERENCES yamu.accounts,
  status text NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'assigned', 'arrived', 'in_progress', 'completed', 'cancelled')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  failed_pin_attempts integer NOT NULL DEFAULT 0 CHECK (failed_pin_attempts BETWEEN 0 AND 5),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (driver_id IS NOT NULL OR status IN ('requested', 'cancelled'))
);

CREATE UNIQUE INDEX one_active_ride_per_rider ON yamu.trips (rider_id)
  WHERE status IN ('requested', 'assigned', 'arrived', 'in_progress');
CREATE UNIQUE INDEX one_active_ride_per_driver ON yamu.trips (driver_id)
  WHERE status IN ('assigned', 'arrived', 'in_progress');
CREATE INDEX dispatch_trips ON yamu.trips (updated_at DESC, id DESC);

CREATE TABLE yamu.offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL REFERENCES yamu.trips,
  driver_id uuid NOT NULL REFERENCES yamu.accounts,
  expires_at timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '45 seconds'),
  accepted_at timestamptz
);
CREATE INDEX driver_offers ON yamu.offers (driver_id, expires_at);
CREATE INDEX trip_offers ON yamu.offers (trip_id, driver_id, expires_at);

CREATE TABLE yamu.cash_receipts (
  trip_id uuid PRIMARY KEY REFERENCES yamu.trips,
  driver_id uuid NOT NULL REFERENCES yamu.accounts,
  fare_minor integer NOT NULL CHECK (fare_minor >= 0),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE yamu.trip_events (
  trip_id uuid NOT NULL REFERENCES yamu.trips,
  version integer NOT NULL,
  actor_id uuid NOT NULL REFERENCES yamu.accounts,
  status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (trip_id, version)
);
