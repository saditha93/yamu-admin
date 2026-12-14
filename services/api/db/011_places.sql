CREATE TABLE yamu.place_policy (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  enabled boolean NOT NULL DEFAULT true,
  days integer NOT NULL DEFAULT 30 CHECK(days BETWEEN 0 AND 90),
  changed_by uuid REFERENCES yamu.accounts,
  changed_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO yamu.place_policy DEFAULT VALUES;
CREATE TABLE yamu.rider_places (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_id uuid NOT NULL REFERENCES yamu.accounts,
  route_id uuid NOT NULL REFERENCES yamu.service_routes,
  label text CHECK(length(trim(label)) BETWEEN 1 AND 40),
  latitude double precision NOT NULL CHECK(latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK(longitude BETWEEN -180 AND 180),
  used_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz,
  CHECK ((label IS NULL)=(expires_at IS NOT NULL))
);
CREATE UNIQUE INDEX named_place ON yamu.rider_places(rider_id,route_id,lower(label)) WHERE label IS NOT NULL;
CREATE UNIQUE INDEX recent_pin ON yamu.rider_places(rider_id,route_id,latitude,longitude) WHERE label IS NULL;
CREATE INDEX expired_pin ON yamu.rider_places(expires_at) WHERE expires_at IS NOT NULL;
ALTER TABLE yamu.place_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE yamu.rider_places ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.place_policy,yamu.rider_places FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
    GRANT SELECT,UPDATE(enabled,days,changed_by,changed_at) ON yamu.place_policy TO yamu_runtime;
    GRANT SELECT,INSERT,DELETE,UPDATE(label,used_at,expires_at) ON yamu.rider_places TO yamu_runtime;
    CREATE POLICY runtime_policy ON yamu.place_policy TO yamu_runtime USING(true) WITH CHECK(true);
    CREATE POLICY runtime_places ON yamu.rider_places TO yamu_runtime USING(true) WITH CHECK(true);
  END IF;
END $$;
