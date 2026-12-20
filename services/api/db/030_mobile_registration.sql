-- Provision only verified phone users. Existing roles and account status are immutable here.
CREATE FUNCTION yamu.register_mobile_account(subject uuid, account_role text, account_name text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF account_role NOT IN ('rider','driver') OR NOT EXISTS (
    SELECT 1 FROM auth.users WHERE id=subject AND phone IS NOT NULL AND phone_confirmed_at IS NOT NULL
  ) THEN RETURN false; END IF;
  INSERT INTO yamu.accounts(id,display_name,role) VALUES(subject,account_name,account_role)
    ON CONFLICT(id) DO NOTHING;
  RETURN EXISTS(SELECT 1 FROM yamu.accounts WHERE id=subject AND role=account_role AND enabled);
END;
$$;
REVOKE ALL ON FUNCTION yamu.register_mobile_account(uuid,text,text) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
    GRANT EXECUTE ON FUNCTION yamu.register_mobile_account(uuid,text,text) TO yamu_runtime;
  END IF;
END $$;
