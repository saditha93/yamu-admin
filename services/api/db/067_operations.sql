ALTER TABLE yamu.request_windows DROP CONSTRAINT request_windows_operation_check;
ALTER TABLE yamu.request_windows ADD CONSTRAINT request_windows_operation_check
 CHECK(operation IN ('registration','maps','fares','ride_call','screen_error'));

CREATE TABLE yamu.incidents(
 kind text PRIMARY KEY CHECK(kind IN ('booking','payment','api','rider','driver','checkout','request')),
 state text NOT NULL DEFAULT 'open' CHECK(state IN ('open','reviewing','resolved')),
 occurrences bigint NOT NULL DEFAULT 1,
 version bigint NOT NULL DEFAULT 1,
 started timestamptz NOT NULL DEFAULT now(),
 latest timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE yamu.incident_actions(
 kind text NOT NULL REFERENCES yamu.incidents,
 version bigint NOT NULL,
 actor uuid NOT NULL REFERENCES yamu.accounts,
 state text NOT NULL CHECK(state IN ('reviewing','resolved')),
 acted_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(kind,version)
);
ALTER TABLE yamu.incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE yamu.incident_actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.incidents,yamu.incident_actions FROM PUBLIC;

CREATE FUNCTION yamu.report_incident(category text) RETURNS void
 LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 INSERT INTO yamu.incidents AS i(kind) VALUES(category)
 ON CONFLICT(kind) DO UPDATE SET
   state=CASE WHEN i.state='resolved' THEN 'open' ELSE i.state END,
   occurrences=CASE WHEN i.state='resolved' THEN 1 ELSE i.occurrences+1 END,
   started=CASE WHEN i.state='resolved' THEN clock_timestamp() ELSE i.started END,
   latest=clock_timestamp(),version=i.version+1
$$;

CREATE FUNCTION yamu.operation_alert() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM yamu.report_incident(TG_ARGV[0]);
 RETURN NEW;
EXCEPTION WHEN OTHERS THEN
 RAISE WARNING 'Operational alert unavailable (%)',SQLSTATE;
 RETURN NEW;
END $$;
CREATE TRIGGER unmatched_alert AFTER UPDATE OF status ON yamu.trips
 FOR EACH ROW WHEN (OLD.status='requested' AND NEW.status='cancelled' AND NEW.cancellation_reason='No driver available')
 EXECUTE FUNCTION yamu.operation_alert('booking');
CREATE TRIGGER payment_alert AFTER UPDATE OF status ON yamu.trip_payments
 FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status='failed')
 EXECUTE FUNCTION yamu.operation_alert('payment');
CREATE TRIGGER failed_payment_insert AFTER INSERT ON yamu.trip_payments
 FOR EACH ROW WHEN (NEW.status='failed') EXECUTE FUNCTION yamu.operation_alert('payment');
REVOKE ALL ON FUNCTION yamu.report_incident(text),yamu.operation_alert() FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
   GRANT EXECUTE ON FUNCTION yamu.report_incident(text) TO yamu_runtime;
   GRANT SELECT,UPDATE(state,version) ON yamu.incidents TO yamu_runtime;
   GRANT SELECT,INSERT ON yamu.incident_actions TO yamu_runtime;
   CREATE POLICY runtime_incidents ON yamu.incidents TO yamu_runtime USING(true) WITH CHECK(true);
   CREATE POLICY runtime_actions ON yamu.incident_actions TO yamu_runtime USING(true) WITH CHECK(true);
 END IF;
END $$;
