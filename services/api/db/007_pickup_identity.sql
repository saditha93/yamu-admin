ALTER TABLE yamu.trips ADD COLUMN pickup_identity jsonb;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
    GRANT UPDATE(pickup_identity) ON yamu.trips TO yamu_runtime;
  END IF;
END $$;
