-- P1 PickMe Feature Parity: Automatic Referral Wallet Credits + Outstation & Hourly Ride Packages.

ALTER TABLE yamu.rider_wallet_entries
  DROP CONSTRAINT IF EXISTS rider_wallet_entries_kind_check;
ALTER TABLE yamu.rider_wallet_entries
  ADD CONSTRAINT rider_wallet_entries_kind_check
  CHECK (kind IN ('topup', 'refund', 'ride_debit', 'adjustment', 'referral_bonus'));

CREATE OR REPLACE FUNCTION yamu.award_referral() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE referral yamu.referrals%ROWTYPE; reward text; staff uuid;
BEGIN
  SELECT * INTO referral FROM yamu.referrals WHERE referred_id = NEW.rider_id AND awarded_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT updated_by INTO staff FROM yamu.referral_policy;
  reward := 'R' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 23));
  INSERT INTO yamu.promotions(code, enabled, percent, fixed_minor, expires_at, max_uses, per_rider, budget_minor, updated_by, owner_id)
  VALUES(reward, true, 0, referral.reward_minor, clock_timestamp() + interval '90 days', 1, 1, referral.reward_minor, staff, referral.referrer_id);
  UPDATE yamu.referrals SET awarded_at = clock_timestamp(), reward_code = reward WHERE referred_id = NEW.rider_id;
  -- Auto-credit Yamu Wallet for both referrer and referred rider
  IF referral.reward_minor > 0 THEN
    INSERT INTO yamu.rider_wallet_entries(rider_id, trip_id, kind, amount_minor, note, actor_id)
    VALUES
      (referral.referrer_id, NEW.id, 'referral_bonus', referral.reward_minor, 'Referral reward · friend completed first ride', staff),
      (NEW.rider_id, NEW.id, 'referral_bonus', referral.reward_minor, 'Welcome referral bonus · first ride completed', staff);
  END IF;
  RETURN NEW;
END $$;

CREATE TABLE IF NOT EXISTS yamu.ride_packages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text UNIQUE NOT NULL CHECK (char_length(code) BETWEEN 2 AND 32),
  name text NOT NULL CHECK (char_length(name) BETWEEN 3 AND 80),
  kind text NOT NULL CHECK (kind IN ('hourly', 'outstation', 'airport')),
  hours integer NOT NULL CHECK (hours BETWEEN 1 AND 72),
  included_km integer NOT NULL CHECK (included_km BETWEEN 5 AND 1000),
  extra_km_minor integer NOT NULL DEFAULT 15000 CHECK (extra_km_minor >= 0),
  base_fare_minor integer NOT NULL CHECK (base_fare_minor > 0),
  category_code text NOT NULL DEFAULT 'standard',
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 240),
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO yamu.ride_packages (code, name, kind, hours, included_km, extra_km_minor, base_fare_minor, category_code, description)
VALUES
  ('CITY_4H', '4 hr · 40 km City Package', 'hourly', 4, 40, 14000, 450000, 'standard', 'Ideal for errands, meetings, and multi-stop city trips.'),
  ('HALF_8H', '8 hr · 80 km Half-Day', 'hourly', 8, 80, 14000, 820000, 'standard', 'Flexible half-day hire with dedicated driver waiting.'),
  ('OUTSTATION_RT', 'Outstation Return Trip', 'outstation', 12, 180, 15000, 1650000, 'standard', 'Same-day return hire (e.g. Colombo ↔ Kandy, Galle, or Ella).')
ON CONFLICT (code) DO NOTHING;

DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname = 'yamu_runtime') THEN
  GRANT SELECT, INSERT, UPDATE ON yamu.ride_packages TO yamu_runtime;
END IF; END $$;
