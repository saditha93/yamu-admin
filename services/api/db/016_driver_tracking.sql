CREATE TABLE yamu.driver_tracking (
  driver_id uuid PRIMARY KEY REFERENCES yamu.accounts,
  lease uuid NOT NULL,
  enabled boolean NOT NULL DEFAULT true
);
ALTER TABLE yamu.driver_tracking ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.driver_tracking FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
    GRANT SELECT,INSERT,UPDATE ON yamu.driver_tracking TO yamu_runtime;
    CREATE POLICY runtime_tracking ON yamu.driver_tracking TO yamu_runtime USING(true) WITH CHECK(true);
  END IF;
END $$;
