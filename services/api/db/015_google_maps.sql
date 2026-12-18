CREATE TABLE yamu.google_maps_usage (
  day date NOT NULL,
  service text NOT NULL CHECK(service IN ('routes','geocoding')),
  requests integer NOT NULL CHECK(requests BETWEEN 0 AND 250),
  PRIMARY KEY(day,service)
);
ALTER TABLE yamu.google_maps_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.google_maps_usage FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
    GRANT SELECT,INSERT,UPDATE(requests) ON yamu.google_maps_usage TO yamu_runtime;
    CREATE POLICY runtime_maps_usage ON yamu.google_maps_usage TO yamu_runtime USING(true) WITH CHECK(true);
  END IF;
END $$;
