ALTER TABLE yamu.vehicle_categories ADD COLUMN commission_bps integer NOT NULL DEFAULT 0 CHECK (commission_bps BETWEEN 0 AND 10000);
ALTER TABLE yamu.cash_receipts ADD COLUMN commission_bps integer NOT NULL DEFAULT 0 CHECK (commission_bps BETWEEN 0 AND 10000),
 ADD COLUMN commission_minor integer NOT NULL DEFAULT 0 CHECK (commission_minor BETWEEN 0 AND fare_minor);

CREATE TABLE yamu.finance_events (
 id uuid PRIMARY KEY,
 driver_id uuid NOT NULL REFERENCES yamu.accounts,
 actor_id uuid NOT NULL REFERENCES yamu.accounts,
 kind text NOT NULL CHECK(kind IN ('settlement','adjustment')),
 amount_minor integer NOT NULL CHECK(amount_minor <> 0 AND (kind <> 'settlement' OR amount_minor < 0)),
 reference text NOT NULL CHECK(char_length(reference) BETWEEN 3 AND 200),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX finance_events_driver ON yamu.finance_events(driver_id,created_at DESC);
CREATE TABLE yamu.commission_changes (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 category_code text NOT NULL REFERENCES yamu.vehicle_categories,
 actor_id uuid NOT NULL REFERENCES yamu.accounts,
 previous_bps integer NOT NULL,
 new_bps integer NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION yamu.record_commission() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.driver_id::text, 23));
 SELECT c.commission_bps INTO STRICT NEW.commission_bps
 FROM yamu.trips t JOIN yamu.quotes q ON q.id=t.quote_id
 JOIN yamu.vehicle_categories c ON c.code=q.category_code
 WHERE t.id=NEW.trip_id FOR SHARE OF c;
 NEW.commission_minor := round(NEW.fare_minor::numeric * NEW.commission_bps / 10000)::integer;
 RETURN NEW;
END;
$$;
CREATE TRIGGER receipt_commission BEFORE INSERT ON yamu.cash_receipts
FOR EACH ROW EXECUTE FUNCTION yamu.record_commission();

ALTER TABLE yamu.finance_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE yamu.commission_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.finance_events,yamu.commission_changes FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
 GRANT SELECT,INSERT ON yamu.finance_events,yamu.commission_changes TO yamu_runtime;
 GRANT UPDATE(commission_bps) ON yamu.vehicle_categories TO yamu_runtime;
 GRANT SELECT(commission_bps,commission_minor) ON yamu.cash_receipts TO yamu_runtime;
 CREATE POLICY runtime_finance ON yamu.finance_events TO yamu_runtime USING(true) WITH CHECK(true);
 CREATE POLICY runtime_commission_changes ON yamu.commission_changes TO yamu_runtime USING(true) WITH CHECK(true);
END IF; END $$;
