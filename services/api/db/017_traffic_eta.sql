ALTER TABLE yamu.google_maps_usage DROP CONSTRAINT google_maps_usage_service_check;
ALTER TABLE yamu.google_maps_usage ADD CHECK(service IN ('routes','geocoding','traffic'));
CREATE TABLE yamu.trip_eta (
  trip_id uuid PRIMARY KEY REFERENCES yamu.trips,
  phase text NOT NULL CHECK(phase IN ('assigned','in_progress')),
  attempted_at timestamptz NOT NULL DEFAULT now(),
  calculated_at timestamptz,
  seconds integer CHECK(seconds>=0),
  CHECK ((seconds IS NULL)=(calculated_at IS NULL))
);
ALTER TABLE yamu.trip_eta ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.trip_eta FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
  GRANT SELECT,INSERT,UPDATE ON yamu.trip_eta TO yamu_runtime;
  CREATE POLICY runtime_eta ON yamu.trip_eta TO yamu_runtime USING(true) WITH CHECK(true);
 END IF;
END $$;
