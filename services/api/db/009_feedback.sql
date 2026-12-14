CREATE TABLE yamu.reviews (
  trip_id uuid PRIMARY KEY REFERENCES yamu.trips,
  stars smallint NOT NULL CHECK (stars BETWEEN 1 AND 5),
  comment text NOT NULL CHECK (length(comment)<=500),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE yamu.support_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL REFERENCES yamu.trips,
  reporter uuid NOT NULL REFERENCES yamu.accounts,
  category text NOT NULL CHECK (category IN ('Fare','Lost item','Conduct','Other')),
  details text NOT NULL CHECK (length(details) BETWEEN 5 AND 1000),
  owner_id uuid REFERENCES yamu.accounts,
  reply text CHECK (length(reply) BETWEEN 3 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  resolved_at timestamptz,
  UNIQUE(trip_id,reporter),
  CHECK ((owner_id IS NULL)=(claimed_at IS NULL)),
  CHECK ((reply IS NULL)=(resolved_at IS NULL)),
  CHECK (resolved_at IS NULL OR owner_id IS NOT NULL)
);
CREATE INDEX support_inbox ON yamu.support_cases(created_at DESC,id DESC);
CREATE INDEX reviews_recent ON yamu.reviews(created_at DESC,trip_id DESC);
CREATE INDEX rider_history ON yamu.trips(rider_id,updated_at DESC,id DESC);
CREATE INDEX driver_history ON yamu.trips(driver_id,updated_at DESC,id DESC);
CREATE INDEX driver_cash ON yamu.cash_receipts(driver_id,recorded_at);
ALTER TABLE yamu.reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE yamu.support_cases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.reviews,yamu.support_cases FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
    GRANT SELECT,INSERT ON yamu.reviews,yamu.support_cases TO yamu_runtime;
    GRANT UPDATE(owner_id,claimed_at,reply,resolved_at) ON yamu.support_cases TO yamu_runtime;
    CREATE POLICY runtime_reviews ON yamu.reviews TO yamu_runtime USING(true) WITH CHECK(true);
    CREATE POLICY runtime_cases ON yamu.support_cases TO yamu_runtime USING(true) WITH CHECK(true);
  END IF;
END $$;
