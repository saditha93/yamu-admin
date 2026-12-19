CREATE TABLE yamu.trusted_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES yamu.accounts,
  name text NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  phone text NOT NULL CHECK(phone ~ '^\+[1-9][0-9]{7,14}$'),
  UNIQUE(account_id,phone)
);
CREATE TABLE yamu.safety_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id uuid NOT NULL REFERENCES yamu.accounts,
  trip_id uuid REFERENCES yamu.trips,
  request_id text NOT NULL CHECK(length(request_id) BETWEEN 12 AND 80),
  category text NOT NULL CHECK(category IN ('Unsafe situation','Medical emergency','Accident','Other')),
  location jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  owner_id uuid REFERENCES yamu.accounts,
  acknowledged_at timestamptz,
  resolved_at timestamptz,
  resolution text,
  UNIQUE(reporter_id,request_id)
);
CREATE UNIQUE INDEX one_open_safety_incident_per_reporter ON yamu.safety_incidents(reporter_id) WHERE resolved_at IS NULL;
CREATE INDEX safety_incident_queue ON yamu.safety_incidents(created_at DESC);
ALTER TABLE yamu.trusted_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE yamu.safety_incidents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.trusted_contacts,yamu.safety_incidents FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
  GRANT SELECT,INSERT,UPDATE,DELETE ON yamu.trusted_contacts TO yamu_runtime;
  GRANT SELECT,INSERT,UPDATE(owner_id,acknowledged_at,resolved_at,resolution) ON yamu.safety_incidents TO yamu_runtime;
  CREATE POLICY runtime_contacts ON yamu.trusted_contacts TO yamu_runtime USING(true) WITH CHECK(true);
  CREATE POLICY runtime_incidents ON yamu.safety_incidents TO yamu_runtime USING(true) WITH CHECK(true);
 END IF;
END $$;
