-- Optional cash tip recorded by rider after a completed trip.
ALTER TABLE yamu.trips
  ADD COLUMN IF NOT EXISTS tip_minor integer NOT NULL DEFAULT 0 CHECK (tip_minor BETWEEN 0 AND 1000000);
DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
  GRANT UPDATE(tip_minor) ON yamu.trips TO yamu_runtime;
END IF; END $$;
