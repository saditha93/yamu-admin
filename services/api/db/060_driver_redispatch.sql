ALTER TABLE yamu.trips ADD COLUMN dispatch_round integer NOT NULL DEFAULT 0;
ALTER TABLE yamu.trip_messages ADD COLUMN dispatch_round integer NOT NULL DEFAULT 0;
ALTER TABLE yamu.offers ADD COLUMN dispatch_round integer NOT NULL DEFAULT 0;
CREATE TABLE yamu.driver_releases (
  trip_id uuid NOT NULL REFERENCES yamu.trips ON DELETE CASCADE,
  driver_id uuid NOT NULL REFERENCES yamu.accounts,
  version integer NOT NULL,
  reason text NOT NULL CHECK(reason IN ('vehicle','pickup','personal')),
  released_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(trip_id,driver_id)
);
ALTER TABLE yamu.driver_releases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.driver_releases FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
  GRANT SELECT,INSERT ON yamu.driver_releases TO yamu_runtime;
  CREATE POLICY runtime_releases ON yamu.driver_releases TO yamu_runtime USING(true) WITH CHECK(true);
  GRANT UPDATE(dispatch_round) ON yamu.trips TO yamu_runtime;
  GRANT INSERT(dispatch_round) ON yamu.offers TO yamu_runtime;
END IF; END $$;

-- Superseded alerts must not become eligible again when another driver arrives.
CREATE FUNCTION yamu.clear_old_assignment_alerts() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  DELETE FROM yamu.push_jobs WHERE trip=NEW.id;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION yamu.clear_old_assignment_alerts() FROM PUBLIC;
CREATE INDEX push_jobs_by_trip ON yamu.push_jobs(trip);
CREATE TRIGGER clear_assignment_alerts BEFORE UPDATE OF status ON yamu.trips
  FOR EACH ROW WHEN (NEW.status='requested' AND OLD.status IN ('assigned','arrived'))
  EXECUTE FUNCTION yamu.clear_old_assignment_alerts();
