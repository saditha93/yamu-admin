-- Historical guest names were erased on completion. Only known non-guest
-- rides may contribute to an account rating.
ALTER TABLE yamu.trips ADD COLUMN passenger_rating_eligible boolean NOT NULL DEFAULT false;
CREATE FUNCTION yamu.mark_passenger_eligible() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 NEW.passenger_rating_eligible:=NEW.guest_name IS NULL;
 RETURN NEW;
END $$;
CREATE TRIGGER passenger_eligibility BEFORE INSERT ON yamu.trips FOR EACH ROW EXECUTE FUNCTION yamu.mark_passenger_eligible();
CREATE TABLE yamu.passenger_reviews(
 trip_id uuid PRIMARY KEY REFERENCES yamu.trips ON DELETE CASCADE,
 stars smallint NOT NULL CHECK(stars BETWEEN 1 AND 5),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE yamu.safety_preferences(
 account_id uuid REFERENCES yamu.accounts ON DELETE CASCADE,
 app text CHECK(app IN ('rider','driver')),
 reminders boolean NOT NULL DEFAULT false,
 checks boolean NOT NULL DEFAULT false,
 PRIMARY KEY(account_id,app)
);
CREATE TABLE yamu.safety_policy(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 reminders boolean NOT NULL DEFAULT true,
 checks boolean NOT NULL DEFAULT true,
 ratings boolean NOT NULL DEFAULT true,
 minutes int NOT NULL DEFAULT 5 CHECK(minutes BETWEEN 3 AND 30),
 version int NOT NULL DEFAULT 1
);
INSERT INTO yamu.safety_policy DEFAULT VALUES;
ALTER TABLE yamu.safety_incidents ADD COLUMN reporter_role text CHECK(reporter_role IN ('driver','rider'));
ALTER TABLE yamu.safety_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE yamu.safety_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE yamu.passenger_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.safety_preferences,yamu.safety_policy,yamu.passenger_reviews FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
   GRANT SELECT,INSERT,UPDATE ON yamu.safety_preferences TO yamu_runtime;
   GRANT SELECT,UPDATE ON yamu.safety_policy TO yamu_runtime;
   GRANT SELECT,INSERT ON yamu.passenger_reviews TO yamu_runtime;
   GRANT INSERT(reporter_role),SELECT(reporter_role) ON yamu.safety_incidents TO yamu_runtime;
   GRANT SELECT(passenger_rating_eligible) ON yamu.trips TO yamu_runtime;
   CREATE POLICY preferences_runtime ON yamu.safety_preferences TO yamu_runtime USING(true) WITH CHECK(true);
   CREATE POLICY policy_runtime ON yamu.safety_policy TO yamu_runtime USING(true) WITH CHECK(true);
   CREATE POLICY passenger_reviews_runtime ON yamu.passenger_reviews TO yamu_runtime USING(true) WITH CHECK(true);
 END IF;
END $$;
