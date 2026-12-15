ALTER TABLE yamu.service_routes
  ADD COLUMN schedule_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN lead_minutes integer NOT NULL DEFAULT 15 CHECK (lead_minutes BETWEEN 10 AND 720),
  ADD COLUMN horizon_days integer NOT NULL DEFAULT 7 CHECK (horizon_days BETWEEN 1 AND 30),
  ADD COLUMN schedule_editor uuid REFERENCES yamu.accounts,
  ADD COLUMN schedule_edited_at timestamptz;

CREATE TABLE yamu.scheduled_rides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_id uuid UNIQUE NOT NULL REFERENCES yamu.quotes,
  rider_id uuid NOT NULL REFERENCES yamu.accounts,
  pickup_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  status text NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','dispatched','cancelled','failed')),
  trip_id uuid UNIQUE REFERENCES yamu.trips,
  reason text,
  acted_by uuid REFERENCES yamu.accounts,
  acted_at timestamptz,
  CHECK ((status='dispatched')=(trip_id IS NOT NULL))
);
CREATE INDEX due_rides ON yamu.scheduled_rides(pickup_at) WHERE status='scheduled';
CREATE INDEX rider_schedule ON yamu.scheduled_rides(rider_id,pickup_at);
ALTER TABLE yamu.scheduled_rides ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.scheduled_rides FROM PUBLIC;

-- The caller holds the trip lock. Serialize competing offers on fresh presence.
CREATE FUNCTION yamu.offer_nearest(uuid) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE chosen uuid;
BEGIN
  WITH candidates AS (
        SELECT p.driver_id, power(sin(radians(p.latitude - pos.lat)/2),2)
  + cos(radians(p.latitude))*cos(radians(pos.lat))
  * power(sin(radians(p.longitude - pos.lon)/2),2) AS distance_key
        FROM yamu.trips t JOIN yamu.quotes q ON q.id = t.quote_id
  JOIN yamu.service_routes r ON r.id = q.route_id
  CROSS JOIN LATERAL (SELECT
    COALESCE((q.map_details #>> '{pickup,latitude}')::float8,r.pickup_lat) AS lat,
    COALESCE((q.map_details #>> '{pickup,longitude}')::float8,r.pickup_lon) AS lon) pos
  CROSS JOIN yamu.driver_presence p JOIN yamu.accounts a ON a.id = p.driver_id
        WHERE t.id = $1 AND t.status='requested' AND t.updated_at > clock_timestamp() - interval '5 minutes' AND r.auto_offer AND r.enabled
  AND (q.map_details IS NULL OR r.map_enabled) AND a.enabled AND a.role='driver' AND EXISTS (SELECT 1 FROM yamu.driver_checks dc WHERE dc.driver_id=a.id
    AND dc.status='approved' AND least(dc.licence_until,dc.insurance_until)>=(clock_timestamp() AT TIME ZONE 'Asia/Colombo')::date)
  AND NOT EXISTS (SELECT 1 FROM yamu.offers prior
    WHERE prior.trip_id=t.id AND prior.driver_id=p.driver_id)
          AND NOT EXISTS (SELECT 1 FROM yamu.offers live WHERE live.trip_id=t.id AND live.expires_at > clock_timestamp())
          AND p.captured_at > clock_timestamp() - interval '30 seconds'
          AND NOT EXISTS (SELECT 1 FROM yamu.trips busy WHERE busy.driver_id = p.driver_id
            AND busy.status IN ('assigned','arrived','in_progress'))
          AND NOT EXISTS (SELECT 1 FROM yamu.offers o JOIN yamu.trips open ON open.id=o.trip_id
            WHERE o.driver_id=p.driver_id AND open.status='requested' AND o.expires_at > clock_timestamp())
        ORDER BY distance_key,p.driver_id LIMIT 1 FOR UPDATE OF p SKIP LOCKED
      )
      SELECT driver_id INTO chosen FROM candidates WHERE distance_key <= power(sin(5.0/(2*6371)),2);
  IF chosen IS NULL THEN RETURN; END IF;
  INSERT INTO yamu.offers(trip_id,driver_id,expires_at)
       SELECT $1,chosen,least(clock_timestamp()+interval '45 seconds',waiting.updated_at+interval '5 minutes')
       FROM yamu.trips waiting WHERE waiting.id=$1 AND waiting.status='requested'
       AND waiting.updated_at > clock_timestamp()-interval '5 minutes' AND NOT EXISTS (
         SELECT 1 FROM yamu.offers o JOIN yamu.trips t ON t.id=o.trip_id
         WHERE o.driver_id=chosen AND t.status='requested' AND o.expires_at > clock_timestamp()
       );
END $$;

-- Run once per minute. Manual dispatch uses the same eligibility and locking.
CREATE FUNCTION yamu.dispatch_due(target uuid DEFAULT NULL,staff uuid DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE item record; ride uuid; failure text; processed integer := 0;
BEGIN
  IF target IS NULL THEN
    WITH expired AS (
      UPDATE yamu.trips SET status='cancelled', cancellation_reason='No driver available',
        version=version+1,updated_at=clock_timestamp()
      WHERE status='requested' AND updated_at<=now()-interval '5 minutes'
      RETURNING id,version
    ) INSERT INTO yamu.trip_events(trip_id,version,actor_id,status)
        SELECT id,version,NULL,'cancelled' FROM expired;
  END IF;
  FOR item IN
    SELECT s.*,a.enabled AND a.role='rider' AND r.enabled AND r.auto_offer AND
      (q.map_details IS NULL OR r.map_enabled) AS available
    FROM yamu.scheduled_rides s JOIN yamu.accounts a ON a.id=s.rider_id
    JOIN yamu.quotes q ON q.id=s.quote_id JOIN yamu.service_routes r ON r.id=q.route_id
    WHERE s.status='scheduled' AND s.pickup_at<=now()+interval '5 minutes'
      AND (target IS NULL OR s.id=target)
    ORDER BY s.pickup_at LIMIT 100 FOR UPDATE OF s SKIP LOCKED
  LOOP
    ride := NULL;
    failure := NULL;
    IF item.pickup_at<=clock_timestamp() THEN failure := 'Pickup time passed';
    ELSIF NOT item.available THEN failure := 'Scheduled service unavailable';
    ELSE
      INSERT INTO yamu.trips(quote_id,rider_id) VALUES(item.quote_id,item.rider_id)
        ON CONFLICT DO NOTHING RETURNING id INTO ride;
      IF ride IS NULL THEN failure := 'Another ride is active';
      ELSE
        INSERT INTO yamu.trip_events(trip_id,version,actor_id,status) VALUES(ride,1,staff,'requested');
        PERFORM yamu.offer_nearest(ride);
      END IF;
    END IF;
    UPDATE yamu.scheduled_rides SET status=CASE WHEN ride IS NULL THEN 'failed' ELSE 'dispatched' END,
      reason=failure,trip_id=ride,acted_by=staff,acted_at=clock_timestamp() WHERE id=item.id;
    processed := processed+1;
  END LOOP;
  RETURN processed;
END $$;
REVOKE ALL ON FUNCTION yamu.offer_nearest(uuid),yamu.dispatch_due(uuid,uuid) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
    GRANT UPDATE(schedule_enabled,lead_minutes,horizon_days,schedule_editor,schedule_edited_at)
      ON yamu.service_routes TO yamu_runtime;
    GRANT SELECT,INSERT(quote_id,rider_id,pickup_at),UPDATE(status,trip_id,reason,acted_by,acted_at)
      ON yamu.scheduled_rides TO yamu_runtime;
    CREATE POLICY runtime_schedules ON yamu.scheduled_rides TO yamu_runtime USING(true) WITH CHECK(true);
    GRANT EXECUTE ON FUNCTION yamu.offer_nearest(uuid),yamu.dispatch_due(uuid,uuid) TO yamu_runtime;
  END IF;
END $$;
