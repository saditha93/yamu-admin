-- Only enrich existing, retained pins from booked quotes of the same account and area.
UPDATE yamu.rider_places p SET address_label=(
  SELECT trim(q.dropoff) FROM yamu.quotes q JOIN yamu.trips t ON t.quote_id=q.id
  WHERE q.rider_id=p.rider_id AND t.rider_id=p.rider_id AND q.route_id=p.route_id
    AND q.expires_at-interval '5 minutes' >= now()-make_interval(days=>policy.days)
    AND round((q.map_details#>>'{dropoff,latitude}')::numeric,5)=p.latitude
    AND round((q.map_details#>>'{dropoff,longitude}')::numeric,5)=p.longitude
    AND length(trim(q.dropoff)) BETWEEN 1 AND 200
    AND trim(q.dropoff) !~* '^([-+0-9.]+, *[-+0-9.]+|Current location|Recent destination|Selected on map)$'
  ORDER BY q.expires_at DESC LIMIT 1
) FROM yamu.place_policy policy
WHERE policy.enabled AND policy.days>0 AND p.label IS NULL AND p.address_label IS NULL AND p.expires_at>now();
