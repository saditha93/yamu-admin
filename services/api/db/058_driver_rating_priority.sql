-- Multi-category driver ratings and priority dispatch metadata
ALTER TABLE yamu.reviews
  ADD COLUMN IF NOT EXISTS categories text[] NOT NULL DEFAULT '{}';

ALTER TABLE yamu.reviews
  ADD COLUMN IF NOT EXISTS category_ratings jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE yamu.reviews
  DROP CONSTRAINT IF EXISTS reviews_categories_limit;
ALTER TABLE yamu.reviews
  ADD CONSTRAINT reviews_categories_limit CHECK (cardinality(categories) <= 6);

ALTER TABLE yamu.reviews
  DROP CONSTRAINT IF EXISTS reviews_category_ratings_object;
ALTER TABLE yamu.reviews
  ADD CONSTRAINT reviews_category_ratings_object CHECK (jsonb_typeof(category_ratings) = 'object');

DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'yamu_runtime') THEN
    GRANT SELECT, INSERT ON yamu.reviews TO yamu_runtime;
  END IF;
END $$;
