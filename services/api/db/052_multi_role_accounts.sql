-- Allow a single verified email/phone user to hold both 'rider' and 'driver' roles
-- while preserving strict isolation for 'dispatcher' staff access and disabled accounts.

ALTER TABLE yamu.accounts
  ADD COLUMN IF NOT EXISTS roles text[];

UPDATE yamu.accounts
  SET roles = ARRAY[role]
  WHERE roles IS NULL;

ALTER TABLE yamu.accounts
  ALTER COLUMN roles SET NOT NULL,
  ALTER COLUMN roles SET DEFAULT ARRAY['rider']::text[];

ALTER TABLE yamu.accounts
  DROP CONSTRAINT IF EXISTS accounts_roles_check;
ALTER TABLE yamu.accounts
  ADD CONSTRAINT accounts_roles_check
  CHECK (
    cardinality(roles) >= 1
    AND roles <@ ARRAY['rider', 'driver', 'dispatcher']::text[]
  );

-- Keep primary `role` always present inside `roles` for any legacy insert/update.
CREATE OR REPLACE FUNCTION yamu.sync_account_roles()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.roles IS NULL OR cardinality(NEW.roles) = 0 THEN
    NEW.roles := ARRAY[NEW.role];
  ELSIF NOT (NEW.role = ANY(NEW.roles)) THEN
    NEW.roles := array_append(NEW.roles, NEW.role);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_account_roles ON yamu.accounts;
CREATE TRIGGER trg_sync_account_roles
  BEFORE INSERT OR UPDATE ON yamu.accounts
  FOR EACH ROW
  EXECUTE FUNCTION yamu.sync_account_roles();

DO $$ BEGIN IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'yamu_runtime') THEN
  GRANT SELECT, INSERT, UPDATE (roles) ON yamu.accounts TO yamu_runtime;
END IF; END $$;

-- Allow registering a companion mobile role ('rider' <-> 'driver') on the same verified account.
-- Disabled accounts and 'dispatcher' role remain strictly blocked.
CREATE OR REPLACE FUNCTION yamu.register_mobile_account(subject uuid, account_role text, account_name text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF account_role NOT IN ('rider', 'driver') OR NOT EXISTS (
    SELECT 1 FROM auth.users WHERE id = subject AND (
      (email IS NOT NULL AND email_confirmed_at IS NOT NULL)
      OR (phone IS NOT NULL AND phone_confirmed_at IS NOT NULL)
    )
  ) THEN
    RETURN false;
  END IF;

  INSERT INTO yamu.accounts(id, display_name, role, roles)
  VALUES (subject, account_name, account_role, ARRAY[account_role])
  ON CONFLICT (id) DO UPDATE
    SET roles = CASE
          WHEN account_role = ANY(yamu.accounts.roles) THEN yamu.accounts.roles
          ELSE array_append(yamu.accounts.roles, account_role)
        END,
        display_name = COALESCE(NULLIF(btrim(yamu.accounts.display_name), ''), EXCLUDED.display_name)
    WHERE yamu.accounts.enabled;

  RETURN EXISTS(
    SELECT 1 FROM yamu.accounts
    WHERE id = subject AND account_role = ANY(roles) AND enabled
  );
END;
$$;

-- Update offer_nearest to match drivers via `'driver' = ANY(a.roles)`.
CREATE OR REPLACE FUNCTION yamu.offer_nearest(uuid) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE chosen uuid;
BEGIN
  WITH candidates AS (
    SELECT p.driver_id,
      CASE WHEN dp.destination_label IS NOT NULL AND position(lower(dp.destination_label) in lower(COALESCE(q.dropoff, r.dropoff))) > 0 THEN 0 ELSE 1 END AS dest_rank,
      power(sin(radians(p.latitude - pos.lat)/2),2)
        + cos(radians(p.latitude))*cos(radians(pos.lat))
        * power(sin(radians(p.longitude - pos.lon)/2),2) AS distance_key
    FROM yamu.trips t
    JOIN yamu.quotes q ON q.id = t.quote_id
    JOIN yamu.service_routes r ON r.id = q.route_id
    CROSS JOIN LATERAL (SELECT
      COALESCE((q.map_details #>> '{pickup,latitude}')::float8, r.pickup_lat) AS lat,
      COALESCE((q.map_details #>> '{pickup,longitude}')::float8, r.pickup_lon) AS lon) pos
    CROSS JOIN yamu.driver_presence p
    JOIN yamu.accounts a ON a.id = p.driver_id
    LEFT JOIN yamu.driver_preferences dp ON dp.driver_id = p.driver_id
    WHERE t.id = $1 AND t.status = 'requested'
      AND t.updated_at > clock_timestamp() - interval '5 minutes'
      AND r.auto_offer AND r.enabled
      AND (q.map_details IS NULL OR r.map_enabled)
      AND a.enabled AND 'driver' = ANY(a.roles)
      AND EXISTS (SELECT 1 FROM yamu.driver_checks dc WHERE dc.driver_id = a.id
        AND dc.category_code = q.category_code AND dc.status = 'approved'
        AND least(dc.licence_until, dc.insurance_until) >= (clock_timestamp() AT TIME ZONE 'Asia/Colombo')::date)
      AND NOT EXISTS (SELECT 1 FROM yamu.offers prior WHERE prior.trip_id = t.id AND prior.driver_id = p.driver_id)
      AND NOT EXISTS (SELECT 1 FROM yamu.offers live WHERE live.trip_id = t.id AND live.expires_at > clock_timestamp())
      AND p.captured_at > clock_timestamp() - interval '30 seconds'
      AND NOT EXISTS (SELECT 1 FROM yamu.trips busy WHERE busy.driver_id = p.driver_id AND busy.status IN ('assigned','arrived','in_progress'))
      AND NOT EXISTS (SELECT 1 FROM yamu.offers o JOIN yamu.trips open ON open.id = o.trip_id
        WHERE o.driver_id = p.driver_id AND open.status = 'requested' AND o.expires_at > clock_timestamp())
    ORDER BY dest_rank, distance_key, p.driver_id
    LIMIT 1 FOR UPDATE OF p SKIP LOCKED
  )
  SELECT driver_id INTO chosen FROM candidates WHERE distance_key <= power(sin(5.0/(2*6371)),2);

  IF chosen IS NULL THEN
    WITH b2b AS (
      SELECT cur.driver_id,
        CASE WHEN dp.destination_label IS NOT NULL AND position(lower(dp.destination_label) in lower(COALESCE(q.dropoff, r.dropoff))) > 0 THEN 0 ELSE 1 END AS dest_rank,
        power(sin(radians(loc.latitude - pos.lat)/2),2)
          + cos(radians(loc.latitude))*cos(radians(pos.lat))
          * power(sin(radians(loc.longitude - pos.lon)/2),2) AS distance_key
      FROM yamu.trips t
      JOIN yamu.quotes q ON q.id = t.quote_id
      JOIN yamu.service_routes r ON r.id = q.route_id
      CROSS JOIN LATERAL (SELECT
        COALESCE((q.map_details #>> '{pickup,latitude}')::float8, r.pickup_lat) AS lat,
        COALESCE((q.map_details #>> '{pickup,longitude}')::float8, r.pickup_lon) AS lon) pos
      CROSS JOIN yamu.trips cur
      JOIN yamu.driver_preferences dp ON dp.driver_id = cur.driver_id AND dp.accept_next_ride = true
      JOIN yamu.trip_locations loc ON loc.trip_id = cur.id AND loc.captured_at > clock_timestamp() - interval '30 seconds'
      JOIN yamu.accounts a ON a.id = cur.driver_id
      WHERE t.id = $1 AND t.status = 'requested'
        AND t.updated_at > clock_timestamp() - interval '5 minutes'
        AND r.auto_offer AND r.enabled
        AND (q.map_details IS NULL OR r.map_enabled)
        AND cur.status = 'in_progress' AND cur.driver_id IS NOT NULL
        AND a.enabled AND 'driver' = ANY(a.roles)
        AND EXISTS (SELECT 1 FROM yamu.driver_checks dc WHERE dc.driver_id = a.id
          AND dc.category_code = q.category_code AND dc.status = 'approved'
          AND least(dc.licence_until, dc.insurance_until) >= (clock_timestamp() AT TIME ZONE 'Asia/Colombo')::date)
        AND NOT EXISTS (SELECT 1 FROM yamu.offers prior WHERE prior.trip_id = t.id AND prior.driver_id = cur.driver_id)
        AND NOT EXISTS (SELECT 1 FROM yamu.offers live WHERE live.trip_id = t.id AND live.expires_at > clock_timestamp())
        AND NOT EXISTS (SELECT 1 FROM yamu.offers o JOIN yamu.trips open ON open.id = o.trip_id
          WHERE o.driver_id = cur.driver_id AND open.status = 'requested' AND o.expires_at > clock_timestamp())
      ORDER BY dest_rank, distance_key, cur.driver_id
      LIMIT 1 FOR UPDATE OF cur SKIP LOCKED
    )
    SELECT driver_id INTO chosen FROM b2b WHERE distance_key <= power(sin(5.0/(2*6371)),2);
  END IF;

  IF chosen IS NULL THEN RETURN; END IF;
  INSERT INTO yamu.offers(trip_id, driver_id, expires_at)
  SELECT $1, chosen, least(clock_timestamp() + interval '45 seconds', waiting.updated_at + interval '5 minutes')
  FROM yamu.trips waiting
  WHERE waiting.id = $1 AND waiting.status = 'requested'
    AND waiting.updated_at > clock_timestamp() - interval '5 minutes'
    AND NOT EXISTS (
      SELECT 1 FROM yamu.offers o JOIN yamu.trips t ON t.id = o.trip_id
      WHERE o.driver_id = chosen AND t.status = 'requested' AND o.expires_at > clock_timestamp()
    );
END $$;

-- Update dispatch_due to match riders via `'rider' = ANY(a.roles)`.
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
    SELECT s.*,a.enabled AND 'rider' = ANY(a.roles) AND r.enabled AND r.auto_offer AND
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
