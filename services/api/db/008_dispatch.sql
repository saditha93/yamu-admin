ALTER TABLE yamu.offers ADD COLUMN declined_at timestamptz,
  ADD CONSTRAINT single_response CHECK (declined_at IS NULL OR accepted_at IS NULL);
CREATE INDEX offers_by_trip_driver ON yamu.offers(trip_id,driver_id);
ALTER TABLE yamu.trips ADD COLUMN cancellation_reason text;
CREATE INDEX waiting_deadline ON yamu.trips(updated_at) WHERE status='requested';
-- A system timeout has no human actor.
ALTER TABLE yamu.trip_events ALTER COLUMN actor_id DROP NOT NULL;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
    GRANT UPDATE(declined_at), INSERT(expires_at) ON yamu.offers TO yamu_runtime;
    GRANT UPDATE(cancellation_reason) ON yamu.trips TO yamu_runtime;
  END IF;
END $$;
