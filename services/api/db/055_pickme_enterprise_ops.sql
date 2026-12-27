-- PickMe Enterprise Parity: Time-of-Day Automatic Peak Surge Rules & Corporate/Hotel Business Accounts.

CREATE TABLE IF NOT EXISTS yamu.peak_surge_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  route_id uuid REFERENCES yamu.service_routes(id) ON DELETE CASCADE,
  days_of_week smallint[] NOT NULL DEFAULT ARRAY[1,2,3,4,5]::smallint[],
  start_minute smallint NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
  end_minute smallint NOT NULL CHECK (end_minute BETWEEN 0 AND 1439),
  surge_percent integer NOT NULL CHECK (surge_percent BETWEEN 100 AND 250),
  enabled boolean NOT NULL DEFAULT false,
  updated_by uuid REFERENCES yamu.accounts(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO yamu.peak_surge_rules (name, days_of_week, start_minute, end_minute, surge_percent, enabled)
SELECT v.name, v.days, v.s_min, v.e_min, v.pct, false
FROM (VALUES
  ('Morning Rush (07:30–09:30)', ARRAY[1,2,3,4,5]::smallint[], 450, 570, 120),
  ('Evening Peak (17:00–19:30)', ARRAY[1,2,3,4,5]::smallint[], 1020, 1170, 125),
  ('Late Night Tariff (22:00–05:00)', ARRAY[0,1,2,3,4,5,6]::smallint[], 1320, 300, 120)
) AS v(name, days, s_min, e_min, pct)
WHERE NOT EXISTS (SELECT 1 FROM yamu.peak_surge_rules);

CREATE TABLE IF NOT EXISTS yamu.corporate_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9_-]{3,32}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 100),
  contact_name text NOT NULL CHECK (length(contact_name) BETWEEN 2 AND 80),
  contact_email text NOT NULL CHECK (length(contact_email) BETWEEN 4 AND 120),
  credit_limit_minor integer NOT NULL DEFAULT 5000000 CHECK (credit_limit_minor BETWEEN 0 AND 500000000),
  used_minor integer NOT NULL DEFAULT 0 CHECK (used_minor >= 0),
  enabled boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES yamu.accounts(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

DO $$ BEGIN IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'yamu_runtime') THEN
  GRANT SELECT, INSERT, UPDATE, DELETE ON yamu.peak_surge_rules TO yamu_runtime;
  GRANT SELECT, INSERT, UPDATE ON yamu.corporate_accounts TO yamu_runtime;
END IF; END $$;
