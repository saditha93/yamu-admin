-- Tokens stay in the private schema. Jobs reference a binding, never a raw token.
CREATE TABLE yamu.push_devices(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES yamu.accounts,
  token text NOT NULL UNIQUE CHECK(length(token) BETWEEN 32 AND 512),
  refreshed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX push_by_account ON yamu.push_devices(account_id,refreshed_at DESC);
CREATE TABLE yamu.push_jobs(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device uuid NOT NULL REFERENCES yamu.push_devices ON DELETE CASCADE,
  event_key text NOT NULL,
  kind text NOT NULL,
  trip uuid REFERENCES yamu.trips,
  offer uuid REFERENCES yamu.offers,
  expires timestamptz NOT NULL,
  available timestamptz NOT NULL DEFAULT now(),
  attempts int NOT NULL DEFAULT 0,
  UNIQUE(device,event_key)
);
CREATE INDEX push_ready ON yamu.push_jobs(available);
ALTER TABLE yamu.push_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE yamu.push_devices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.push_devices,yamu.push_jobs FROM PUBLIC;

CREATE FUNCTION yamu.bind_push(owner_id uuid,device_token text,previous_token text,remove_only boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(owner_id::text,13));
  IF remove_only THEN
    DELETE FROM yamu.push_devices WHERE account_id=owner_id AND token=device_token;
    RETURN;
  END IF;
  DELETE FROM yamu.push_devices WHERE account_id=owner_id AND token=previous_token AND token<>device_token;
  DELETE FROM yamu.push_devices WHERE token=device_token AND account_id<>owner_id;
  INSERT INTO yamu.push_devices(account_id,token) VALUES(owner_id,device_token)
    ON CONFLICT(token) DO UPDATE SET refreshed_at=clock_timestamp()
    WHERE yamu.push_devices.account_id=owner_id;
  DELETE FROM yamu.push_devices WHERE id IN (SELECT id FROM yamu.push_devices WHERE account_id=owner_id
    ORDER BY refreshed_at DESC,id OFFSET 5);
END $$;

CREATE FUNCTION yamu.enqueue_push() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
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
        SELECT id,identifier,'cancelled',ride,deadline FROM yamu.push_devices WHERE account_id=NEW.driver_id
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
    ON CONFLICT DO NOTHING;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Could not queue a ride alert (%)',SQLSTATE;
  RETURN NEW;
END $$;
CREATE TRIGGER push_offer AFTER INSERT ON yamu.offers FOR EACH ROW EXECUTE FUNCTION yamu.enqueue_push();
CREATE TRIGGER push_trip AFTER UPDATE OF status ON yamu.trips FOR EACH ROW EXECUTE FUNCTION yamu.enqueue_push();
CREATE TRIGGER push_schedule AFTER UPDATE OF status ON yamu.scheduled_rides FOR EACH ROW EXECUTE FUNCTION yamu.enqueue_push();
CREATE TRIGGER push_driver AFTER INSERT ON yamu.driver_check_events FOR EACH ROW EXECUTE FUNCTION yamu.enqueue_push();

-- RPCs accessible only to the delivery worker. A lease allows safe parallel drains.
CREATE FUNCTION public.yamu_claim_push()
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
      AND (j.trip IS NULL OR t.status=CASE WHEN j.kind IN ('offer','searching') THEN 'requested' ELSE j.kind END)
      AND (j.offer IS NULL OR (o.accepted_at IS NULL AND o.declined_at IS NULL AND o.expires_at>clock_timestamp()))
    ORDER BY j.expires LIMIT 25 FOR UPDATE OF j SKIP LOCKED
  )
  UPDATE yamu.push_jobs j SET attempts=j.attempts+1,available=clock_timestamp()+interval '30 seconds'
    FROM ready r WHERE j.id=r.id
    RETURNING j.id,j.attempts,r.token,j.kind,r.role,j.expires,coalesce(j.trip,j.id)::text
$$;
CREATE FUNCTION public.yamu_finish_push(job uuid,lease int,outcome text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF outcome='invalid' THEN
    DELETE FROM yamu.push_devices WHERE id IN (SELECT device FROM yamu.push_jobs WHERE id=job AND attempts=lease);
  ELSIF outcome IN ('sent','discard') THEN
    DELETE FROM yamu.push_jobs WHERE id=job AND attempts=lease;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.yamu_claim_push(),public.yamu_finish_push(uuid,int,text),
  yamu.bind_push(uuid,text,text,boolean),yamu.enqueue_push() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
    GRANT EXECUTE ON FUNCTION yamu.bind_push(uuid,text,text,boolean) TO yamu_runtime;
  END IF;
  IF EXISTS(SELECT FROM pg_roles WHERE rolname='service_role') THEN
    REVOKE ALL ON FUNCTION public.yamu_claim_push(),public.yamu_finish_push(uuid,int,text) FROM anon,authenticated;
    GRANT EXECUTE ON FUNCTION public.yamu_claim_push(),public.yamu_finish_push(uuid,int,text) TO service_role;
  END IF;
END $$;
