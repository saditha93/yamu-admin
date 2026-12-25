-- OPEN-02 Fix: Back-to-Back pre-queuing & On My Way destination prioritization in offer_nearest.
CREATE OR REPLACE FUNCTION yamu.offer_nearest(uuid) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE chosen uuid;
BEGIN
  WITH trip_ctx AS (
    SELECT t.id, t.updated_at, q.category_code, COALESCE(q.dropoff, r.dropoff) AS dropoff_label,
      COALESCE((q.map_details #>> '{pickup,latitude}')::float8, r.pickup_lat) AS lat,
      COALESCE((q.map_details #>> '{pickup,longitude}')::float8, r.pickup_lon) AS lon
    FROM yamu.trips t
    JOIN yamu.quotes q ON q.id = t.quote_id
    JOIN yamu.service_routes r ON r.id = q.route_id
    WHERE t.id = $1 AND t.status = 'requested'
      AND t.updated_at > clock_timestamp() - interval '5 minutes'
      AND r.auto_offer AND r.enabled
      AND (q.map_details IS NULL OR r.map_enabled)
      AND NOT EXISTS (SELECT 1 FROM yamu.offers live WHERE live.trip_id = t.id AND live.expires_at > clock_timestamp())
  ),
  idle_candidates AS (
    SELECT p.driver_id, 0 AS queue_tier,
      CASE WHEN dp.destination_label IS NOT NULL AND position(lower(dp.destination_label) in lower(tc.dropoff_label)) > 0 THEN 0 ELSE 1 END AS dest_rank,
      power(sin(radians(p.latitude - tc.lat)/2),2)
        + cos(radians(p.latitude))*cos(radians(tc.lat))
        * power(sin(radians(p.longitude - tc.lon)/2),2) AS distance_key
    FROM trip_ctx tc
    CROSS JOIN yamu.driver_presence p
    JOIN yamu.accounts a ON a.id = p.driver_id
    LEFT JOIN yamu.driver_preferences dp ON dp.driver_id = p.driver_id
    WHERE a.enabled AND a.role = 'driver'
      AND p.captured_at > clock_timestamp() - interval '30 seconds'
      AND EXISTS (SELECT 1 FROM yamu.driver_checks dc WHERE dc.driver_id = a.id
        AND dc.category_code = tc.category_code AND dc.status = 'approved'
        AND least(dc.licence_until, dc.insurance_until) >= (clock_timestamp() AT TIME ZONE 'Asia/Colombo')::date)
      AND NOT EXISTS (SELECT 1 FROM yamu.offers prior WHERE prior.trip_id = tc.id AND prior.driver_id = p.driver_id)
      AND NOT EXISTS (SELECT 1 FROM yamu.trips busy WHERE busy.driver_id = p.driver_id AND busy.status IN ('assigned','arrived','in_progress'))
      AND NOT EXISTS (SELECT 1 FROM yamu.offers o JOIN yamu.trips open ON open.id = o.trip_id
        WHERE o.driver_id = p.driver_id AND open.status = 'requested' AND o.expires_at > clock_timestamp())
  ),
  b2b_candidates AS (
    SELECT cur.driver_id, 1 AS queue_tier,
      CASE WHEN dp.destination_label IS NOT NULL AND position(lower(dp.destination_label) in lower(tc.dropoff_label)) > 0 THEN 0 ELSE 1 END AS dest_rank,
      power(sin(radians(loc.latitude - tc.lat)/2),2)
        + cos(radians(loc.latitude))*cos(radians(tc.lat))
        * power(sin(radians(loc.longitude - tc.lon)/2),2) AS distance_key
    FROM trip_ctx tc
    CROSS JOIN yamu.trips cur
    JOIN yamu.driver_preferences dp ON dp.driver_id = cur.driver_id AND dp.accept_next_ride = true
    JOIN yamu.trip_locations loc ON loc.trip_id = cur.id AND loc.captured_at > clock_timestamp() - interval '30 seconds'
    JOIN yamu.accounts a ON a.id = cur.driver_id
    WHERE cur.status = 'in_progress' AND cur.driver_id IS NOT NULL
      AND a.enabled AND a.role = 'driver'
      AND EXISTS (SELECT 1 FROM yamu.driver_checks dc WHERE dc.driver_id = a.id
        AND dc.category_code = tc.category_code AND dc.status = 'approved'
        AND least(dc.licence_until, dc.insurance_until) >= (clock_timestamp() AT TIME ZONE 'Asia/Colombo')::date)
      AND NOT EXISTS (SELECT 1 FROM yamu.offers prior WHERE prior.trip_id = tc.id AND prior.driver_id = cur.driver_id)
      AND NOT EXISTS (SELECT 1 FROM yamu.offers o JOIN yamu.trips open ON open.id = o.trip_id
        WHERE o.driver_id = cur.driver_id AND open.status = 'requested' AND o.expires_at > clock_timestamp())
  ),
  all_candidates AS (
    SELECT * FROM idle_candidates
    UNION ALL
    SELECT * FROM b2b_candidates
  )
  SELECT driver_id INTO chosen
  FROM all_candidates
  WHERE distance_key <= power(sin(5.0/(2*6371)),2)
  ORDER BY queue_tier, dest_rank, distance_key, driver_id
  LIMIT 1;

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
