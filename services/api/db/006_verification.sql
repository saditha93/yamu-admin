CREATE TABLE yamu.driver_checks (
  driver_id uuid PRIMARY KEY REFERENCES yamu.accounts,
  revision uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  full_name text NOT NULL, plate text NOT NULL, vehicle text NOT NULL, colour text NOT NULL,
  licence_until date NOT NULL, insurance_until date NOT NULL,
  licence bytea NOT NULL, registration bytea NOT NULL, insurance bytea NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','suspended')),
  reason text, updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX one_approved_vehicle ON yamu.driver_checks(plate) WHERE status='approved';
CREATE TABLE yamu.driver_check_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id uuid NOT NULL REFERENCES yamu.accounts,
  actor_id uuid NOT NULL REFERENCES yamu.accounts,
  revision uuid NOT NULL, action text NOT NULL, reason text,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX driver_check_history ON yamu.driver_check_events(driver_id,recorded_at DESC);
ALTER TABLE yamu.driver_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE yamu.driver_check_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.driver_checks,yamu.driver_check_events FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='yamu_runtime') THEN
    GRANT UPDATE(expires_at) ON yamu.offers TO yamu_runtime;
    GRANT SELECT,INSERT,UPDATE ON yamu.driver_checks TO yamu_runtime;
    GRANT SELECT,INSERT ON yamu.driver_check_events TO yamu_runtime;
    CREATE POLICY runtime_checks ON yamu.driver_checks TO yamu_runtime USING(true) WITH CHECK(true);
    CREATE POLICY runtime_history ON yamu.driver_check_events TO yamu_runtime USING(true) WITH CHECK(true);
  END IF;
END $$;
