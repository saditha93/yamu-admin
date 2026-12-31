CREATE OR REPLACE FUNCTION yamu.redeem_staff_invite(subject uuid, digest text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE invitation yamu.staff_invites%ROWTYPE;
BEGIN
  SELECT * INTO invitation
  FROM yamu.staff_invites
  WHERE token_hash = digest AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()
  FOR UPDATE;

  IF NOT FOUND OR NOT EXISTS (
    SELECT 1 FROM auth.users
    WHERE id = subject AND lower(email) = invitation.email AND email_confirmed_at IS NOT NULL
  ) THEN
    RETURN false;
  END IF;

  -- A code cannot change a team member's permissions or lift suspension.
  IF EXISTS (SELECT FROM yamu.staff_access WHERE account_id=subject)
    OR NOT EXISTS (SELECT FROM yamu.staff_access s JOIN yamu.accounts a ON a.id=s.account_id
      WHERE s.account_id=invitation.created_by AND s.scope='admin' AND s.enabled AND a.enabled)
    OR EXISTS (SELECT FROM yamu.accounts WHERE id=subject AND NOT enabled)
  THEN RETURN false; END IF;

  INSERT INTO yamu.accounts(id, display_name, role, roles)
  VALUES (subject, invitation.name, 'dispatcher', ARRAY['dispatcher'])
  ON CONFLICT (id) DO UPDATE
    SET role = 'dispatcher',
        roles = CASE
          WHEN 'dispatcher' = ANY(yamu.accounts.roles) THEN yamu.accounts.roles
          ELSE array_append(yamu.accounts.roles, 'dispatcher')
        END,
        display_name = COALESCE(NULLIF(btrim(yamu.accounts.display_name), ''), EXCLUDED.display_name);

  INSERT INTO yamu.staff_access(account_id, scope, enabled)
  VALUES (subject, invitation.scope, true)
  ON CONFLICT (account_id) DO NOTHING;
  IF NOT FOUND THEN RETURN false; END IF;

  UPDATE yamu.staff_invites SET used_at = now() WHERE id = invitation.id;
  INSERT INTO yamu.staff_access_events(actor_id, target_id, action, detail)
  VALUES (invitation.created_by, subject, 'invitation redeemed', invitation.scope);

  RETURN true;
END $$;
