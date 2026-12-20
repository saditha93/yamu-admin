CREATE TABLE yamu.trip_messages (
  trip_id uuid NOT NULL REFERENCES yamu.trips ON DELETE CASCADE,
  id text NOT NULL CHECK (char_length(id) BETWEEN 12 AND 64),
  sender_id uuid NOT NULL REFERENCES yamu.accounts,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 300),
  sent_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (trip_id,id)
);
CREATE INDEX trip_messages_timeline ON yamu.trip_messages(trip_id,sent_at DESC,id DESC);
ALTER TABLE yamu.trip_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.trip_messages FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
  GRANT SELECT,INSERT ON yamu.trip_messages TO yamu_runtime;
  CREATE POLICY runtime_chat ON yamu.trip_messages TO yamu_runtime USING(true) WITH CHECK(true);
 END IF;
END $$;
