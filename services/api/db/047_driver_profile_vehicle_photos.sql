-- Driver profile portrait and vehicle photos (uploadable anytime, shown to Rider & Admin).
CREATE TABLE IF NOT EXISTS yamu.driver_photos (
  driver_id uuid PRIMARY KEY REFERENCES yamu.accounts(id) ON DELETE CASCADE,
  profile_photo bytea,
  vehicle_photo bytea,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
  GRANT SELECT, INSERT, UPDATE ON yamu.driver_photos TO yamu_runtime;
END IF; END $$;
