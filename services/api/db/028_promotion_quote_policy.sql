DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
 CREATE POLICY runtime_quote_promotion ON yamu.quotes FOR UPDATE TO yamu_runtime
 USING(true) WITH CHECK(true);
END IF; END $$;
