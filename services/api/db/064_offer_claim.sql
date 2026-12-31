-- A candidate SELECT can predate another dispatch's commit, including when
-- SKIP LOCKED succeeds. Take a driver claim and check again in a fresh
-- READ COMMITTED snapshot inside this VOLATILE trigger before enqueueing push.
CREATE FUNCTION yamu.claim_driver_offer() RETURNS trigger
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog AS $$
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtextextended(NEW.driver_id::text,64)) THEN
   RETURN NULL;
 END IF;
 IF EXISTS (
   SELECT FROM yamu.offers o JOIN yamu.trips t ON t.id=o.trip_id
   WHERE o.driver_id=NEW.driver_id AND o.accepted_at IS NULL AND o.declined_at IS NULL
     AND o.expires_at>clock_timestamp() AND t.status='requested'
     AND t.dispatch_round=o.dispatch_round
 ) THEN
   RETURN NULL;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER claim_driver_offer BEFORE INSERT ON yamu.offers
FOR EACH ROW EXECUTE FUNCTION yamu.claim_driver_offer();
