ALTER TABLE yamu.trips ADD COLUMN guest_name text
  CHECK (guest_name IS NULL OR char_length(guest_name) BETWEEN 2 AND 60);

-- The passenger's name is needed only while dispatch and pickup are active.
CREATE FUNCTION yamu.clear_guest_name() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  NEW.guest_name := NULL;
  RETURN NEW;
END;
$$;

CREATE TRIGGER clear_guest_name_on_trip_end
BEFORE UPDATE OF status ON yamu.trips FOR EACH ROW
WHEN (NEW.guest_name IS NOT NULL AND NEW.status IN ('completed', 'cancelled'))
EXECUTE FUNCTION yamu.clear_guest_name();

DO $$ BEGIN IF EXISTS (SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
  GRANT INSERT (guest_name) ON yamu.trips TO yamu_runtime;
END IF; END $$;
