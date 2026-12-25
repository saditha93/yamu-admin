-- Per-zone dynamic surge percentage (100 = 1.00x normal up to 200 = 2.00x peak).
ALTER TABLE yamu.service_routes
  ADD COLUMN IF NOT EXISTS surge_percent integer NOT NULL DEFAULT 100 CHECK (surge_percent BETWEEN 100 AND 200);
