ALTER TABLE yamu.service_routes
  ADD COLUMN map_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN radius_km integer NOT NULL DEFAULT 15 CHECK (radius_km BETWEEN 1 AND 100),
  ADD COLUMN base_lkr integer NOT NULL DEFAULT 200 CHECK (base_lkr BETWEEN 0 AND 10000),
  ADD COLUMN km_lkr integer NOT NULL DEFAULT 92 CHECK (km_lkr BETWEEN 1 AND 10000),
  ADD CONSTRAINT map_requires_center CHECK (NOT map_enabled OR (pickup_lat IS NOT NULL AND pickup_lon IS NOT NULL));
ALTER TABLE yamu.quotes ADD COLUMN map_details jsonb;
