-- Replace the tray offer using the same trip notification tag.
CREATE FUNCTION yamu.driver_trip_alert() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  INSERT INTO yamu.push_jobs(device,event_key,kind,trip,expires)
    SELECT d.id,NEW.id::text||':driver:'||NEW.version,
      CASE WHEN NEW.status='completed' THEN 'driver_completed'
        WHEN d.account_id=NEW.driver_id THEN 'driver_assigned' ELSE 'offer_closed' END,
      NEW.id,clock_timestamp()+interval '5 minutes'
    FROM yamu.push_devices d
    WHERE d.account_id=NEW.driver_id OR (NEW.status<>'completed' AND EXISTS(
      SELECT FROM yamu.offers o WHERE o.trip_id=NEW.id AND o.driver_id=d.account_id AND o.declined_at IS NULL
    )) ON CONFLICT DO NOTHING;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Driver status alert unavailable (%)',SQLSTATE;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION yamu.driver_trip_alert() FROM PUBLIC;
CREATE TRIGGER push_driver_trip AFTER UPDATE OF status ON yamu.trips
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND
    (NEW.status IN ('assigned','completed') OR (NEW.status='cancelled' AND NEW.driver_id IS NULL)))
  EXECUTE FUNCTION yamu.driver_trip_alert();

CREATE OR REPLACE FUNCTION public.yamu_claim_push()
RETURNS TABLE(job_id uuid,attempt int,token text,kind text,role text,expires timestamptz,group_id text)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  WITH ready AS (
    SELECT j.id,d.token,a.role FROM yamu.push_jobs j
    JOIN yamu.push_devices d ON d.id=j.device
    JOIN yamu.accounts a ON a.id=d.account_id AND a.enabled
    LEFT JOIN yamu.trips t ON t.id=j.trip
    LEFT JOIN yamu.offers o ON o.id=j.offer
    WHERE j.available<=now() AND j.expires>clock_timestamp() AND j.attempts<4
      AND d.refreshed_at>now()-interval '30 days'
      AND (j.trip IS NULL OR (j.kind='offer_closed' AND t.status<>'requested') OR t.status=CASE WHEN j.kind='driver_assigned' THEN 'assigned' WHEN j.kind='driver_completed' THEN 'completed' WHEN j.kind IN ('offer','searching') THEN 'requested' ELSE j.kind END)
      AND (j.offer IS NULL OR (o.accepted_at IS NULL AND o.declined_at IS NULL AND o.expires_at>clock_timestamp()))
    ORDER BY j.expires LIMIT 25 FOR UPDATE OF j SKIP LOCKED
  )
  UPDATE yamu.push_jobs j SET attempts=j.attempts+1,available=clock_timestamp()+interval '30 seconds'
    FROM ready r WHERE j.id=r.id
    RETURNING j.id,j.attempts,r.token,j.kind,r.role,j.expires,coalesce(j.trip,j.id)::text
$$;
