CREATE TABLE yamu.trip_locations (
  trip_id uuid PRIMARY KEY REFERENCES yamu.trips ON DELETE CASCADE,
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  captured_at timestamptz NOT NULL
);
