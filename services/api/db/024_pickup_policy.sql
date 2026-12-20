CREATE TABLE yamu.pickup_policy (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 free_minutes integer NOT NULL DEFAULT 5 CHECK(free_minutes BETWEEN 0 AND 60),
 no_show_minutes integer NOT NULL DEFAULT 10 CHECK(no_show_minutes BETWEEN 1 AND 120),
 wait_minor integer NOT NULL DEFAULT 0 CHECK(wait_minor BETWEEN 0 AND 100000),
 cancel_minor integer NOT NULL DEFAULT 0 CHECK(cancel_minor BETWEEN 0 AND 100000),
 CHECK(no_show_minutes>=free_minutes)
);
INSERT INTO yamu.pickup_policy DEFAULT VALUES;
ALTER TABLE yamu.trips ADD COLUMN arrived_at timestamptz,
 ADD COLUMN pickup_policy jsonb,
 ADD COLUMN waiting_minor integer NOT NULL DEFAULT 0,
 ADD COLUMN cancellation_minor integer NOT NULL DEFAULT 0;
CREATE TABLE yamu.pickup_audit (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid NOT NULL REFERENCES yamu.accounts,
 trip_id uuid REFERENCES yamu.trips, details jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE yamu.pickup_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE yamu.pickup_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.pickup_policy,yamu.pickup_audit FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
 GRANT SELECT,UPDATE ON yamu.pickup_policy TO yamu_runtime;
 GRANT SELECT,INSERT ON yamu.pickup_audit TO yamu_runtime;
 GRANT UPDATE(arrived_at,pickup_policy,waiting_minor,cancellation_minor) ON yamu.trips TO yamu_runtime;
 CREATE POLICY runtime_pickup ON yamu.pickup_policy TO yamu_runtime USING(true) WITH CHECK(true);
 CREATE POLICY runtime_pickup_audit ON yamu.pickup_audit TO yamu_runtime USING(true) WITH CHECK(true);
END IF; END $$;
