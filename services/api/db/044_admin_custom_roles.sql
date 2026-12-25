-- Admin Custom Roles with granular permission matrix.
CREATE TABLE IF NOT EXISTS yamu.custom_roles (
  code text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_-]{1,31}$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 60),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 200),
  permissions text[] NOT NULL DEFAULT '{}',
  created_by uuid REFERENCES yamu.accounts(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO yamu.custom_roles (code, name, description, permissions) VALUES
  ('admin', 'Administrator', 'Full platform access across all modules', ARRAY['dispatch','finance','pricing','promotions','verification','analytics','broadcast','refunds','roles']),
  ('dispatch', 'Dispatcher', 'Live fleet monitoring, rides, and schedules', ARRAY['dispatch','analytics','broadcast']),
  ('finance', 'Finance', 'Revenue, commissions, settlements, and refunds', ARRAY['finance','analytics','refunds']),
  ('verification', 'Verification', 'Driver KYC and vehicle category approval', ARRAY['verification']),
  ('support', 'Support', 'Safety, SOS incidents, and rider support cases', ARRAY['dispatch'])
ON CONFLICT (code) DO NOTHING;

DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
  GRANT SELECT, INSERT, UPDATE ON yamu.custom_roles TO yamu_runtime;
END IF; END $$;
