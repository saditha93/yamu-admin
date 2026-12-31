ALTER TABLE yamu.request_windows DROP CONSTRAINT request_windows_operation_check;
ALTER TABLE yamu.request_windows ADD CONSTRAINT request_windows_operation_check
 CHECK(operation IN ('registration','maps','fares','ride_call'));

-- Never copy personal numbers or dial codes into the ride ledger.
CREATE TABLE yamu.ride_calls (
 trip_id uuid NOT NULL REFERENCES yamu.trips ON DELETE CASCADE,
 caller uuid NOT NULL REFERENCES yamu.accounts,
 round integer NOT NULL,
 proof text NOT NULL UNIQUE,
 expires_at timestamptz NOT NULL,
 consumed_at timestamptz,
 PRIMARY KEY(trip_id,caller)
);
ALTER TABLE yamu.ride_calls ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.ride_calls FROM PUBLIC;

CREATE FUNCTION yamu.ride_phones(ride uuid, caller uuid)
RETURNS TABLE(origin text, destination text, round_no int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 RETURN QUERY
 SELECT ltrim(u.phone,'+'),ltrim(v.phone,'+'),t.dispatch_round
 FROM yamu.trips t
 JOIN yamu.accounts a ON a.id=caller AND a.enabled
 JOIN yamu.accounts b ON b.id=CASE WHEN caller=t.driver_id THEN t.rider_id ELSE t.driver_id END AND b.enabled
 JOIN auth.users u ON u.id=a.id AND u.phone_confirmed_at IS NOT NULL
 JOIN auth.users v ON v.id=b.id AND v.phone_confirmed_at IS NOT NULL
 WHERE t.id=ride AND caller IN (t.rider_id,t.driver_id)
 AND t.status IN ('assigned','arrived','in_progress') AND t.guest_name IS NULL
 AND u.phone ~ '^\+?947[0-9]{8}$' AND v.phone ~ '^\+?947[0-9]{8}$'
 AND ltrim(u.phone,'+')<>ltrim(v.phone,'+')
 AND EXISTS (SELECT FROM yamu.platform_settings WHERE id=1 AND config->>'rideCallsEnabled'='true');
END $$;
REVOKE ALL ON FUNCTION yamu.ride_phones(uuid,uuid) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
 GRANT SELECT,INSERT,UPDATE ON yamu.ride_calls TO yamu_runtime;
 CREATE POLICY runtime_ride_calls ON yamu.ride_calls TO yamu_runtime USING(true) WITH CHECK(true);
 GRANT EXECUTE ON FUNCTION yamu.ride_phones(uuid,uuid) TO yamu_runtime;
END IF; END $$;

-- Turning the service back on must not revive an unused code.
CREATE FUNCTION yamu.stop_ride_calls() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 UPDATE yamu.ride_calls SET consumed_at=clock_timestamp()
 WHERE consumed_at IS NULL AND expires_at>now();
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION yamu.stop_ride_calls() FROM PUBLIC;
CREATE TRIGGER stop_ride_calls AFTER UPDATE OF config ON yamu.platform_settings
 FOR EACH ROW WHEN (OLD.config->>'rideCallsEnabled'='true' AND NEW.config->>'rideCallsEnabled' IS DISTINCT FROM 'true')
 EXECUTE FUNCTION yamu.stop_ride_calls();
CREATE INDEX active_call_window ON yamu.ride_calls(expires_at) WHERE consumed_at IS NULL;
