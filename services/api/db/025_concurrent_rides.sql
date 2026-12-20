-- Existing bookings and older clients use slot 1. New clients may explicitly
-- request another slot while the account already has an active trip.
ALTER TABLE yamu.trips ADD COLUMN rider_slot integer NOT NULL DEFAULT 1 CHECK(rider_slot BETWEEN 1 AND 3);
DROP INDEX yamu.one_active_ride_per_rider;
CREATE UNIQUE INDEX one_active_ride_per_rider ON yamu.trips(rider_id,rider_slot)
 WHERE status IN ('requested','assigned','arrived','in_progress');
DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
 GRANT INSERT(rider_slot) ON yamu.trips TO yamu_runtime;
END IF; END $$;
CREATE TABLE yamu.concurrent_policy (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 max_rides integer NOT NULL DEFAULT 1 CHECK(max_rides BETWEEN 1 AND 3),
 updated_by uuid REFERENCES yamu.accounts,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO yamu.concurrent_policy DEFAULT VALUES;
ALTER TABLE yamu.concurrent_policy ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.concurrent_policy FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
 GRANT SELECT,UPDATE ON yamu.concurrent_policy TO yamu_runtime;
 CREATE POLICY runtime_concurrent ON yamu.concurrent_policy TO yamu_runtime USING(true) WITH CHECK(true);
END IF; END $$;

CREATE OR REPLACE FUNCTION yamu.dispatch_due(target uuid DEFAULT NULL,staff uuid DEFAULT NULL)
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
      PERFORM pg_advisory_xact_lock(hashtextextended(item.rider_id::text,25));
      -- Preserve advance booking behavior: reservations activate only when
      -- the account has no other active ride.
      INSERT INTO yamu.trips(quote_id,rider_id)
        SELECT item.quote_id,item.rider_id WHERE NOT EXISTS(
          SELECT FROM yamu.trips WHERE rider_id=item.rider_id AND status IN ('requested','assigned','arrived','in_progress')
        ) ON CONFLICT DO NOTHING RETURNING id INTO ride;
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
