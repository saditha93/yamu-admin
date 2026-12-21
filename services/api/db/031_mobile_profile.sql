-- Allow the API to update only the display name on existing accounts.
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
    GRANT UPDATE(display_name) ON yamu.accounts TO yamu_runtime;
    CREATE POLICY runtime_profile_update ON yamu.accounts
      FOR UPDATE TO yamu_runtime USING (role IN ('rider','driver') AND enabled)
      WITH CHECK (role IN ('rider','driver') AND enabled);
  END IF;
END $$;
