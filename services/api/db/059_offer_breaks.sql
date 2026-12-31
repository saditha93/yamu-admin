-- A break affects new offers only. Active trips and location sharing continue.
CREATE TABLE yamu.offer_breaks (
  driver_id uuid PRIMARY KEY REFERENCES yamu.accounts(id) ON DELETE CASCADE,
  declined_at timestamptz[] NOT NULL DEFAULT '{}',
  resume_at timestamptz
);
DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
  GRANT SELECT, INSERT, UPDATE ON yamu.offer_breaks TO yamu_runtime;
END IF; END $$;

-- Disabling the policy must release drivers immediately, including on re-enable.
CREATE FUNCTION yamu.reset_offer_breaks() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.config->>'offerBreakEnabled') IS DISTINCT FROM (NEW.config->>'offerBreakEnabled') THEN
    UPDATE yamu.offer_breaks SET declined_at='{}', resume_at=NULL
    WHERE resume_at IS NOT NULL OR cardinality(declined_at)>0;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER reset_offer_breaks AFTER UPDATE ON yamu.platform_settings
FOR EACH ROW EXECUTE FUNCTION yamu.reset_offer_breaks();
