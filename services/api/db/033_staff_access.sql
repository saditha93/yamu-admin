CREATE TABLE yamu.staff_access (
 account_id uuid PRIMARY KEY REFERENCES yamu.accounts,
 enabled boolean NOT NULL DEFAULT true,
 scope text NOT NULL CHECK(scope IN ('admin','dispatch','finance','support','verification'))
);
INSERT INTO yamu.staff_access(account_id,scope) SELECT id,'admin' FROM yamu.accounts WHERE role='dispatcher';
CREATE TABLE yamu.staff_invites (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 email text NOT NULL,
 name text NOT NULL,
 scope text NOT NULL CHECK(scope IN ('dispatch','finance','support','verification')),
 token_hash text NOT NULL UNIQUE,
 created_by uuid NOT NULL REFERENCES yamu.accounts,
 expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours',
 used_at timestamptz,
 revoked_at timestamptz
);
CREATE TABLE yamu.staff_access_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 actor_id uuid NOT NULL REFERENCES yamu.accounts,
 target_id uuid NOT NULL REFERENCES yamu.accounts,
 action text NOT NULL,
 detail text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE yamu.staff_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE yamu.staff_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE yamu.staff_access_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.staff_access,yamu.staff_invites,yamu.staff_access_events FROM PUBLIC;
CREATE FUNCTION yamu.redeem_staff_invite(subject uuid, digest text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE invitation yamu.staff_invites%ROWTYPE;
BEGIN
 SELECT * INTO invitation FROM yamu.staff_invites WHERE token_hash=digest AND used_at IS NULL
 AND revoked_at IS NULL AND expires_at>now() FOR UPDATE;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM auth.users WHERE id=subject AND lower(email)=invitation.email AND email_confirmed_at IS NOT NULL)
 OR EXISTS(SELECT 1 FROM yamu.accounts WHERE id=subject) THEN RETURN false; END IF;
 INSERT INTO yamu.accounts(id,display_name,role) VALUES(subject,invitation.name,'dispatcher');
 INSERT INTO yamu.staff_access(account_id,scope) VALUES(subject,invitation.scope);
 UPDATE yamu.staff_invites SET used_at=now() WHERE id=invitation.id;
 INSERT INTO yamu.staff_access_events(actor_id,target_id,action,detail) VALUES(invitation.created_by,subject,'invitation redeemed',invitation.scope);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION yamu.redeem_staff_invite(uuid,text) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
 GRANT SELECT,UPDATE(scope,enabled) ON yamu.staff_access TO yamu_runtime;
 GRANT SELECT,INSERT,UPDATE(revoked_at) ON yamu.staff_invites TO yamu_runtime;
 GRANT SELECT,INSERT ON yamu.staff_access_events TO yamu_runtime;
 GRANT EXECUTE ON FUNCTION yamu.redeem_staff_invite(uuid,text) TO yamu_runtime;
 CREATE POLICY runtime_staff_access ON yamu.staff_access TO yamu_runtime USING(true) WITH CHECK(true);
 CREATE POLICY runtime_staff_invites ON yamu.staff_invites TO yamu_runtime USING(true) WITH CHECK(true);
 CREATE POLICY runtime_staff_events ON yamu.staff_access_events TO yamu_runtime USING(true) WITH CHECK(true);
END IF; END $$;
