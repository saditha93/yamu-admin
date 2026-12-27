-- Advanced per-category tiered pricing (first X km fare, extra per-km rate, per-min rate, min fare),
-- display ordering, promo badges, and custom vehicle image URLs.

ALTER TABLE yamu.vehicle_categories
  ADD COLUMN IF NOT EXISTS first_km_included numeric(5,2) NOT NULL DEFAULT 1.00 CHECK (first_km_included >= 0 AND first_km_included <= 50),
  ADD COLUMN IF NOT EXISTS first_km_minor integer NOT NULL DEFAULT 0 CHECK (first_km_minor >= 0 AND first_km_minor <= 10000000),
  ADD COLUMN IF NOT EXISTS extra_km_minor integer NOT NULL DEFAULT 0 CHECK (extra_km_minor >= 0 AND extra_km_minor <= 5000000),
  ADD COLUMN IF NOT EXISTS per_min_minor integer NOT NULL DEFAULT 0 CHECK (per_min_minor >= 0 AND per_min_minor <= 500000),
  ADD COLUMN IF NOT EXISTS min_fare_minor integer NOT NULL DEFAULT 0 CHECK (min_fare_minor >= 0 AND min_fare_minor <= 10000000),
  ADD COLUMN IF NOT EXISTS promo_badge text CHECK (promo_badge IS NULL OR length(promo_badge) <= 32),
  ADD COLUMN IF NOT EXISTS image_url text CHECK (image_url IS NULL OR length(image_url) <= 2048),
  ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 10 CHECK (sort_order BETWEEN 0 AND 999);

-- Seed sensible Sri Lanka tiered defaults ONLY where custom pricing is still 0,
-- while preserving existing behavior for legacy test databases (where route fare_minor is used if first_km_minor = 0).
UPDATE yamu.vehicle_categories SET sort_order = 10, promo_badge = COALESCE(promo_badge, 'Budget') WHERE code = 'tuk';
UPDATE yamu.vehicle_categories SET sort_order = 20 WHERE code IN ('flex', 'economy');
UPDATE yamu.vehicle_categories SET sort_order = 30, promo_badge = COALESCE(promo_badge, 'Popular') WHERE code = 'standard';
UPDATE yamu.vehicle_categories SET sort_order = 40 WHERE code IN ('xl', 'van');

DO $$ BEGIN IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'yamu_runtime') THEN
  GRANT SELECT, INSERT, UPDATE (
    first_km_included, first_km_minor, extra_km_minor, per_min_minor,
    min_fare_minor, promo_badge, image_url, sort_order
  ) ON yamu.vehicle_categories TO yamu_runtime;
END IF; END $$;
