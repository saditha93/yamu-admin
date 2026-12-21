-- One reusable counter per verified subject and operation. No request bodies or IPs.
CREATE TABLE yamu.request_windows (
  subject uuid NOT NULL,
  operation text NOT NULL CHECK(operation IN ('registration','maps','fares')),
  started_at timestamptz NOT NULL,
  attempts integer NOT NULL CHECK(attempts>0),
  PRIMARY KEY(subject,operation)
);
ALTER TABLE yamu.request_windows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.request_windows FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
    GRANT SELECT,INSERT,UPDATE(started_at,attempts) ON yamu.request_windows TO yamu_runtime;
    CREATE POLICY runtime_request_windows ON yamu.request_windows TO yamu_runtime USING(true) WITH CHECK(true);
  END IF;
END $$;
