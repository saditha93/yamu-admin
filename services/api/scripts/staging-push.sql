-- Staging only. Enable delivery after configuring the Firebase service account.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pg_net;
CREATE TABLE IF NOT EXISTS yamu.push_switch(
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  enabled boolean NOT NULL DEFAULT false
);
INSERT INTO yamu.push_switch DEFAULT VALUES ON CONFLICT DO NOTHING;
ALTER TABLE yamu.push_switch ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.push_switch FROM PUBLIC;
CREATE OR REPLACE FUNCTION yamu.wake_push() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE secret_value text;
BEGIN
  IF NOT EXISTS(SELECT FROM yamu.push_switch WHERE enabled) OR
    NOT EXISTS(SELECT FROM yamu.push_jobs WHERE available<=now() AND expires>now() AND attempts<4) THEN RETURN; END IF;
  SELECT decrypted_secret INTO secret_value FROM vault.decrypted_secrets WHERE name='yamu_push_wake';
  IF secret_value IS NULL THEN RETURN; END IF;
  PERFORM net.http_post(url:='https://onbmbkmoukooltyaiarv.supabase.co/functions/v1/ride-alerts',
    headers:=jsonb_build_object('Content-Type','application/json','x-yamu-wake',secret_value),
    body:='{}'::jsonb,timeout_milliseconds:=20000);
EXCEPTION WHEN OTHERS THEN RAISE WARNING 'Alert worker unavailable (%)',SQLSTATE;
END $$;
CREATE OR REPLACE FUNCTION yamu.push_inserted() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF EXISTS(SELECT FROM inserted) THEN PERFORM yamu.wake_push(); END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION yamu.wake_push(),yamu.push_inserted() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS wake_after_push ON yamu.push_jobs;
CREATE TRIGGER wake_after_push AFTER INSERT ON yamu.push_jobs
REFERENCING NEW TABLE AS inserted FOR EACH STATEMENT EXECUTE FUNCTION yamu.push_inserted();
SELECT cron.schedule('yamu-alert-retry','* * * * *',$job$
  DELETE FROM yamu.push_jobs WHERE expires<=now() OR attempts>=4 AND available<=now();
  DELETE FROM yamu.push_devices WHERE refreshed_at<now()-interval '30 days';
  SELECT yamu.wake_push();
$job$);
COMMIT;
