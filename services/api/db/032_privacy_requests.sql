CREATE TABLE yamu.privacy_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 account_id uuid NOT NULL REFERENCES yamu.accounts,
 kind text NOT NULL CHECK(kind IN ('access','deletion')),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','reviewing','closed')),
 created_at timestamptz NOT NULL DEFAULT now(),
 reviewer_id uuid REFERENCES yamu.accounts,
 reviewed_at timestamptz,
 note text
);
CREATE UNIQUE INDEX privacy_open_request ON yamu.privacy_requests(account_id,kind) WHERE status <> 'closed';
ALTER TABLE yamu.privacy_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON yamu.privacy_requests FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
  GRANT SELECT,INSERT,UPDATE(status,reviewer_id,reviewed_at,note) ON yamu.privacy_requests TO yamu_runtime;
  CREATE POLICY runtime_privacy ON yamu.privacy_requests TO yamu_runtime USING(true) WITH CHECK(true);
 END IF;
END $$;
