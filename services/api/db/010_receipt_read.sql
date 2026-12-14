DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
    GRANT SELECT(driver_id,fare_minor) ON yamu.cash_receipts TO yamu_runtime;
  END IF;
END $$;
