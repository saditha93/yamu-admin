CREATE TABLE yamu.trip_shares (
  trip_id uuid NOT NULL REFERENCES yamu.trips ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES yamu.accounts,
  token_hash text NOT NULL UNIQUE CHECK(length(token_hash)=64),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '4 hours',
  revoked_at timestamptz,
  revoked_by uuid REFERENCES yamu.accounts,
  PRIMARY KEY(trip_id,actor_id)
);
ALTER TABLE yamu.trip_shares ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.trip_shares FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
  GRANT SELECT,INSERT,UPDATE ON yamu.trip_shares TO yamu_runtime;
  CREATE POLICY runtime_shares ON yamu.trip_shares TO yamu_runtime USING(true) WITH CHECK(true);
 END IF;
END $$;
