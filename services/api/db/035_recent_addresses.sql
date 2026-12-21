ALTER TABLE yamu.rider_places ADD COLUMN address_label text CHECK (length(address_label) BETWEEN 1 AND 200);
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
    GRANT UPDATE(address_label) ON yamu.rider_places TO yamu_runtime;
  END IF;
END $$;
