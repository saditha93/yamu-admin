CREATE TABLE yamu.vehicle_categories (
  code text PRIMARY KEY CHECK(code ~ '^[a-z][a-z0-9-]{1,23}$'),
  name text NOT NULL CHECK(length(name) BETWEEN 2 AND 50),
  seats integer NOT NULL CHECK(seats BETWEEN 1 AND 12),
  multiplier integer NOT NULL CHECK(multiplier BETWEEN 50 AND 400),
  enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES yamu.accounts
);
INSERT INTO yamu.vehicle_categories(code,name,seats,multiplier,enabled) VALUES
('standard','Standard',4,100,true),('economy','Economy',3,85,false),('xl','XL',6,150,false);
ALTER TABLE yamu.quotes ADD COLUMN category_code text NOT NULL DEFAULT 'standard' REFERENCES yamu.vehicle_categories,
  ADD COLUMN category_name text NOT NULL DEFAULT 'Standard';
ALTER TABLE yamu.driver_checks ADD COLUMN category_code text NOT NULL DEFAULT 'standard' REFERENCES yamu.vehicle_categories;
CREATE INDEX driver_category ON yamu.driver_checks(category_code,driver_id);
ALTER TABLE yamu.vehicle_categories ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.vehicle_categories FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
 GRANT SELECT,INSERT,UPDATE ON yamu.vehicle_categories TO yamu_runtime;
 CREATE POLICY runtime_categories ON yamu.vehicle_categories TO yamu_runtime USING(true) WITH CHECK(true);
END IF; END $$;

CREATE OR REPLACE FUNCTION yamu.offer_nearest(uuid) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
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
    AND dc.category_code=q.category_code AND dc.status='approved' AND least(dc.licence_until,dc.insurance_until)>=(clock_timestamp() AT TIME ZONE 'Asia/Colombo')::date)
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

