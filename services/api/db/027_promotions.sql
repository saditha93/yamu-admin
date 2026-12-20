CREATE TABLE yamu.promotions (
 code text PRIMARY KEY CHECK(code ~ '^[A-Z0-9]{3,24}$'),
 enabled boolean NOT NULL DEFAULT false,
 percent integer NOT NULL CHECK(percent BETWEEN 0 AND 100),
 fixed_minor integer NOT NULL CHECK(fixed_minor BETWEEN 0 AND 10000000),
 CHECK((percent>0) <> (fixed_minor>0)),
 expires_at timestamptz NOT NULL,
 max_uses integer NOT NULL CHECK(max_uses BETWEEN 1 AND 100000),
 per_rider integer NOT NULL CHECK(per_rider BETWEEN 1 AND 100),
 budget_minor bigint NOT NULL CHECK(budget_minor>0),
 first_ride boolean NOT NULL DEFAULT false,
 category_code text REFERENCES yamu.vehicle_categories,
 route_id uuid REFERENCES yamu.service_routes,
 updated_by uuid NOT NULL REFERENCES yamu.accounts,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE yamu.promotion_redemptions (
 trip_id uuid PRIMARY KEY REFERENCES yamu.trips,
 code text NOT NULL REFERENCES yamu.promotions,
 rider_id uuid NOT NULL REFERENCES yamu.accounts,
 discount_minor integer NOT NULL CHECK(discount_minor>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX redemption_campaign ON yamu.promotion_redemptions(code,rider_id);
ALTER TABLE yamu.quotes ADD COLUMN promotion_code text REFERENCES yamu.promotions,
 ADD COLUMN discount_minor integer NOT NULL DEFAULT 0 CHECK(discount_minor BETWEEN 0 AND fare_minor);
ALTER TABLE yamu.cash_receipts ADD COLUMN discount_minor integer NOT NULL DEFAULT 0 CHECK(discount_minor BETWEEN 0 AND fare_minor);

ALTER TABLE yamu.promotions ENABLE ROW LEVEL SECURITY;
ALTER TABLE yamu.promotion_redemptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.promotions,yamu.promotion_redemptions FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
 GRANT SELECT,INSERT,UPDATE ON yamu.promotions TO yamu_runtime;
 GRANT SELECT,INSERT ON yamu.promotion_redemptions TO yamu_runtime;
 GRANT UPDATE(promotion_code,discount_minor) ON yamu.quotes TO yamu_runtime;
 GRANT INSERT(discount_minor),SELECT(discount_minor) ON yamu.cash_receipts TO yamu_runtime;
 CREATE POLICY runtime_promotions ON yamu.promotions TO yamu_runtime USING(true) WITH CHECK(true);
 CREATE POLICY runtime_redemptions ON yamu.promotion_redemptions TO yamu_runtime USING(true) WITH CHECK(true);
END IF; END $$;
CREATE TABLE yamu.referral_policy (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 enabled boolean NOT NULL DEFAULT false,
 reward_minor integer NOT NULL DEFAULT 10000 CHECK(reward_minor BETWEEN 100 AND 100000),
 budget_minor bigint NOT NULL DEFAULT 100000 CHECK(budget_minor BETWEEN 100 AND 2000000000),
 updated_by uuid REFERENCES yamu.accounts
);
INSERT INTO yamu.referral_policy DEFAULT VALUES;
CREATE TABLE yamu.referral_codes (
 rider_id uuid PRIMARY KEY REFERENCES yamu.accounts,
 code text UNIQUE NOT NULL DEFAULT upper(replace(gen_random_uuid()::text,'-',''))
);
CREATE TABLE yamu.referrals (
 referred_id uuid PRIMARY KEY REFERENCES yamu.accounts,
 referrer_id uuid NOT NULL REFERENCES yamu.accounts,
 reward_minor integer NOT NULL CHECK(reward_minor>0),
 awarded_at timestamptz,
 reward_code text UNIQUE REFERENCES yamu.promotions,
 CHECK(referred_id<>referrer_id)
);
ALTER TABLE yamu.promotions ADD COLUMN owner_id uuid REFERENCES yamu.accounts;
ALTER TABLE yamu.referral_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE yamu.referral_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE yamu.referrals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.referral_policy,yamu.referral_codes,yamu.referrals FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
 GRANT SELECT,UPDATE ON yamu.referral_policy TO yamu_runtime;
 GRANT SELECT,INSERT ON yamu.referral_codes TO yamu_runtime;
 GRANT SELECT,INSERT,UPDATE ON yamu.referrals TO yamu_runtime;
 CREATE POLICY runtime_referral_policy ON yamu.referral_policy TO yamu_runtime USING(true) WITH CHECK(true);
 CREATE POLICY runtime_referral_codes ON yamu.referral_codes TO yamu_runtime USING(true) WITH CHECK(true);
 CREATE POLICY runtime_referrals ON yamu.referrals TO yamu_runtime USING(true) WITH CHECK(true);
END IF; END $$;

ALTER TABLE yamu.finance_events DROP CONSTRAINT finance_events_kind_check;
ALTER TABLE yamu.finance_events ADD CONSTRAINT finance_events_kind_check CHECK(kind IN ('settlement','adjustment','payout'));
ALTER TABLE yamu.finance_events ADD CONSTRAINT finance_payout_positive CHECK(kind<>'payout' OR amount_minor>0);

CREATE FUNCTION yamu.award_referral() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE referral yamu.referrals%ROWTYPE; reward text; staff uuid;
BEGIN
 SELECT * INTO referral FROM yamu.referrals WHERE referred_id=NEW.rider_id AND awarded_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN NEW; END IF;
 SELECT updated_by INTO staff FROM yamu.referral_policy;
 reward := 'R'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,23));
 INSERT INTO yamu.promotions(code,enabled,percent,fixed_minor,expires_at,max_uses,per_rider,budget_minor,updated_by,owner_id)
 VALUES(reward,true,0,referral.reward_minor,clock_timestamp()+interval '90 days',1,1,referral.reward_minor,staff,referral.referrer_id);
 UPDATE yamu.referrals SET awarded_at=clock_timestamp(),reward_code=reward WHERE referred_id=NEW.rider_id;
 RETURN NEW;
END $$;
CREATE TRIGGER referral_on_completion AFTER UPDATE OF status ON yamu.trips
 FOR EACH ROW WHEN(NEW.status='completed' AND OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION yamu.award_referral();
