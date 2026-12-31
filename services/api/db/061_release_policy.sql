CREATE TABLE yamu.release_policy (
  id smallint PRIMARY KEY CHECK(id=1),
  enabled boolean NOT NULL DEFAULT false,
  minimum integer NOT NULL DEFAULT 10 CHECK(minimum BETWEEN 2 AND 500),
  threshold integer NOT NULL DEFAULT 30 CHECK(threshold BETWEEN 1 AND 100),
  minutes integer NOT NULL DEFAULT 30 CHECK(minutes BETWEEN 1 AND 1440),
  enabled_since timestamptz NOT NULL DEFAULT now()
);
INSERT INTO yamu.release_policy(id) VALUES(1);

CREATE TABLE yamu.release_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id uuid NOT NULL,
  trip_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  releases integer NOT NULL,
  outcomes integer NOT NULL,
  resume_at timestamptz,
  appeal text,
  appealed_at timestamptz,
  decision text CHECK(decision IN ('excuse','uphold','disabled')),
  response text,
  reviewed_by uuid REFERENCES yamu.accounts,
  reviewed_at timestamptz,
  UNIQUE(trip_id,driver_id),
  FOREIGN KEY(trip_id,driver_id) REFERENCES yamu.driver_releases(trip_id,driver_id)
);
CREATE INDEX release_by_driver ON yamu.driver_releases(driver_id,released_at);
CREATE INDEX release_case_by_driver ON yamu.release_cases(driver_id,created_at DESC);
CREATE INDEX completed_by_driver ON yamu.trips(driver_id,updated_at) WHERE status='completed';
ALTER TABLE yamu.release_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE yamu.release_policy ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.release_cases,yamu.release_policy FROM PUBLIC;

-- Count only completed trips and the driver's own releases. Exclude excused events.
CREATE VIEW yamu.release_rates AS
WITH outcomes AS (
  SELECT r.driver_id,1 AS released FROM yamu.driver_releases r
  LEFT JOIN yamu.release_cases c USING(trip_id,driver_id)
  WHERE r.released_at >= now()-interval '30 days' AND c.decision IS DISTINCT FROM 'excuse'
  UNION ALL
  SELECT driver_id,0 FROM yamu.trips
  WHERE status='completed' AND updated_at >= now()-interval '30 days'
)
SELECT driver_id,sum(released)::int AS releases,count(*)::int AS outcomes
FROM outcomes GROUP BY driver_id;

DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
  GRANT SELECT,UPDATE ON yamu.release_policy TO yamu_runtime;
  GRANT SELECT,INSERT,UPDATE ON yamu.release_cases TO yamu_runtime;
  GRANT SELECT ON yamu.release_rates TO yamu_runtime;
  CREATE POLICY runtime_release_policy ON yamu.release_policy TO yamu_runtime USING(true) WITH CHECK(true);
  CREATE POLICY runtime_release_cases ON yamu.release_cases TO yamu_runtime USING(true) WITH CHECK(true);
END IF; END $$;
