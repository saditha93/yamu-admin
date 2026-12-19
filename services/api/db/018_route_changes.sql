CREATE TABLE yamu.route_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL REFERENCES yamu.trips,
  actor_id uuid NOT NULL REFERENCES yamu.accounts,
  base_version integer NOT NULL,
  details jsonb NOT NULL,
  fare_minor integer NOT NULL CHECK(fare_minor>=0),
  dropoff text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '3 minutes',
  applied_at timestamptz
);
CREATE INDEX route_revision_trip ON yamu.route_revisions(trip_id,applied_at DESC);
ALTER TABLE yamu.trips ADD COLUMN route_revision_id uuid REFERENCES yamu.route_revisions,
  ADD COLUMN completed_stops integer NOT NULL DEFAULT 0 CHECK(completed_stops BETWEEN 0 AND 3);
ALTER TABLE yamu.trip_eta ADD COLUMN route_version integer NOT NULL DEFAULT 0;
ALTER TABLE yamu.route_revisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.route_revisions FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
  GRANT SELECT,INSERT,UPDATE(applied_at) ON yamu.route_revisions TO yamu_runtime;
  GRANT UPDATE(route_revision_id,completed_stops) ON yamu.trips TO yamu_runtime;
  GRANT DELETE ON yamu.trip_eta TO yamu_runtime;
  CREATE POLICY runtime_revisions ON yamu.route_revisions TO yamu_runtime USING(true) WITH CHECK(true);
 END IF;
END $$;

ALTER TABLE yamu.service_routes ADD COLUMN route_changes_enabled boolean NOT NULL DEFAULT true;
DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN GRANT UPDATE(route_changes_enabled) ON yamu.service_routes TO yamu_runtime; END IF; END $$;
