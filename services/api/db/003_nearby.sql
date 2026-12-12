ALTER TABLE yamu.service_routes
  ADD COLUMN pickup_lat double precision CHECK (pickup_lat BETWEEN -90 AND 90),
  ADD COLUMN pickup_lon double precision CHECK (pickup_lon BETWEEN -180 AND 180),
  ADD COLUMN auto_offer boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT configured_pickup CHECK (NOT auto_offer OR (pickup_lat IS NOT NULL AND pickup_lon IS NOT NULL));

CREATE TABLE yamu.driver_presence (
  driver_id uuid PRIMARY KEY REFERENCES yamu.accounts,
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  captured_at timestamptz NOT NULL
);
CREATE INDEX recent_presence ON yamu.driver_presence(captured_at);
