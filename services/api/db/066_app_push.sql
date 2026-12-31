-- A device token identifies one installation. Legacy dual-role tokens have
-- no package information. Let those installations refresh on their next sync.
ALTER TABLE yamu.push_devices ADD COLUMN app_role text CHECK(app_role IN ('driver','rider'));
UPDATE yamu.push_devices d SET app_role=a.role FROM yamu.accounts a
 WHERE a.id=d.account_id AND cardinality(a.roles)=1 AND a.role IN ('driver','rider');
DELETE FROM yamu.push_devices WHERE app_role IS NULL;
ALTER TABLE yamu.push_devices ALTER COLUMN app_role SET NOT NULL;

DROP FUNCTION yamu.bind_push_locale(uuid,text,text,text);
DROP FUNCTION yamu.bind_push(uuid,text,text,boolean);
CREATE FUNCTION yamu.remove_app_push(owner_id uuid,app text,device_token text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  DELETE FROM yamu.push_devices WHERE account_id=owner_id AND app_role=app AND token=device_token
$$;

CREATE FUNCTION yamu.bind_app_push(owner_id uuid,app text,device_token text,previous_token text,locale text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(owner_id::text,13));
  IF NOT EXISTS(SELECT FROM yamu.accounts WHERE id=owner_id AND enabled AND app=ANY(roles)) THEN
    RAISE EXCEPTION 'App access required' USING ERRCODE='42501';
  END IF;
  IF previous_token<>device_token THEN
    PERFORM yamu.remove_app_push(owner_id,app,previous_token);
  END IF;
  -- A change of account or app must cascade-delete pending jobs.
  PERFORM pg_advisory_xact_lock(hashtextextended(device_token,66));
  DELETE FROM yamu.push_devices WHERE token=device_token AND (account_id<>owner_id OR app_role<>app);
  INSERT INTO yamu.push_devices(account_id,app_role,token,language)
    VALUES(owner_id,app,device_token,locale)
    ON CONFLICT(token) DO UPDATE SET refreshed_at=clock_timestamp(),language=excluded.language
    WHERE yamu.push_devices.account_id=owner_id AND yamu.push_devices.app_role=app;
  DELETE FROM yamu.push_devices WHERE id IN (SELECT id FROM yamu.push_devices
    WHERE account_id=owner_id AND app_role=app ORDER BY refreshed_at DESC,id OFFSET 5);
END $$;
REVOKE ALL ON FUNCTION yamu.bind_app_push(uuid,text,text,text,text),yamu.remove_app_push(uuid,text,text) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
    GRANT EXECUTE ON FUNCTION yamu.bind_app_push(uuid,text,text,text,text),yamu.remove_app_push(uuid,text,text) TO yamu_runtime;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION yamu.enqueue_push() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE recipient uuid; event_name text; identifier text; ride uuid; invitation uuid;
  deadline timestamptz:=clock_timestamp()+interval '15 minutes';
BEGIN
  IF TG_TABLE_NAME='offers' THEN
    recipient:=NEW.driver_id; event_name:='offer'; ride:=NEW.trip_id;
    invitation:=NEW.id; identifier:=NEW.id::text; deadline:=NEW.expires_at;
  ELSIF TG_TABLE_NAME='trips' THEN
    IF OLD.status=NEW.status THEN RETURN NEW; END IF;
    recipient:=NEW.rider_id; event_name:=NEW.status; ride:=NEW.id;
    identifier:=NEW.id::text||':'||NEW.version;
    IF NEW.status='cancelled' AND NEW.driver_id IS NOT NULL THEN
      INSERT INTO yamu.push_jobs(device,event_key,kind,trip,expires)
        SELECT id,identifier,'cancelled',ride,deadline FROM yamu.push_devices WHERE account_id=NEW.driver_id AND app_role='driver'
        ON CONFLICT DO NOTHING;
    END IF;
  ELSIF TG_TABLE_NAME='scheduled_rides' THEN
    IF NEW.status='cancelled' AND NEW.acted_by=NEW.rider_id THEN RETURN NEW; END IF;
    recipient:=NEW.rider_id; identifier:=NEW.id::text||':'||NEW.status; ride:=NEW.trip_id;
    event_name:=CASE WHEN NEW.status='dispatched' THEN 'searching' ELSE 'reservation_changed' END;
  ELSIF TG_TABLE_NAME='driver_check_events' THEN
    IF NEW.action='submitted' THEN RETURN NEW; END IF;
    recipient:=NEW.driver_id; identifier:=NEW.id::text; event_name:='verification';
  END IF;
  INSERT INTO yamu.push_jobs(device,event_key,kind,trip,offer,expires)
    SELECT id,identifier,event_name,ride,invitation,deadline FROM yamu.push_devices WHERE account_id=recipient
      AND app_role=CASE WHEN TG_TABLE_NAME IN ('offers','driver_check_events') THEN 'driver' ELSE 'rider' END
    ON CONFLICT DO NOTHING;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Could not queue a ride alert (%)',SQLSTATE;
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION yamu.driver_trip_alert() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  INSERT INTO yamu.push_jobs(device,event_key,kind,trip,expires)
    SELECT d.id,NEW.id::text||':driver:'||NEW.version,
      CASE WHEN NEW.status='completed' THEN 'driver_completed'
        WHEN d.account_id=NEW.driver_id THEN 'driver_assigned' ELSE 'offer_closed' END,
      NEW.id,clock_timestamp()+interval '5 minutes'
    FROM yamu.push_devices d
    WHERE d.app_role='driver' AND (d.account_id=NEW.driver_id OR (NEW.status<>'completed' AND EXISTS(
      SELECT FROM yamu.offers o WHERE o.trip_id=NEW.id AND o.dispatch_round=NEW.dispatch_round AND o.driver_id=d.account_id AND o.declined_at IS NULL
    ))) ON CONFLICT DO NOTHING;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Driver status alert unavailable (%)',SQLSTATE;
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION public.yamu_claim_push()
RETURNS TABLE(job_id uuid,attempt int,token text,kind text,role text,expires timestamptz,group_id text)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  WITH ready AS (
    SELECT j.id,d.token,d.app_role AS role FROM yamu.push_jobs j
    JOIN yamu.push_devices d ON d.id=j.device
    JOIN yamu.accounts a ON a.id=d.account_id AND a.enabled AND d.app_role=ANY(a.roles)
    LEFT JOIN yamu.trips t ON t.id=j.trip
    LEFT JOIN yamu.offers o ON o.id=j.offer
    WHERE j.available<=now() AND j.expires>clock_timestamp() AND j.attempts<4
      AND d.refreshed_at>now()-interval '30 days'
      AND (j.trip IS NULL OR (j.kind='offer_closed' AND t.status<>'requested') OR t.status=CASE WHEN j.kind='driver_assigned' THEN 'assigned' WHEN j.kind='driver_completed' THEN 'completed' WHEN j.kind IN ('offer','searching') THEN 'requested' ELSE j.kind END)
      AND (j.offer IS NULL OR (o.dispatch_round=t.dispatch_round AND o.accepted_at IS NULL AND o.declined_at IS NULL AND o.expires_at>clock_timestamp()))
    ORDER BY j.expires LIMIT 25 FOR UPDATE OF j SKIP LOCKED
  )
  UPDATE yamu.push_jobs j SET attempts=j.attempts+1,available=clock_timestamp()+interval '30 seconds'
    FROM ready r WHERE j.id=r.id
    RETURNING j.id,j.attempts,r.token,j.kind,r.role,j.expires,coalesce(j.trip,j.id)::text
$$;
