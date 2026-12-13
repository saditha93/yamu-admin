-- Hosted environments use a separate, column-restricted runtime role.
DO $policy$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'yamu_runtime') THEN
    CREATE POLICY api_update_configured_routes ON yamu.service_routes
      FOR UPDATE TO yamu_runtime
      USING (enabled AND pickup_lat IS NOT NULL AND pickup_lon IS NOT NULL)
      WITH CHECK (enabled AND pickup_lat IS NOT NULL AND pickup_lon IS NOT NULL);
  END IF;
END
$policy$;
