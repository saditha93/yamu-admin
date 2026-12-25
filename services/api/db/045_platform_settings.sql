-- Dynamic Admin-configurable platform settings (eliminates hardcoded operational constants).
CREATE TABLE IF NOT EXISTS yamu.platform_settings (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  config jsonb NOT NULL,
  updated_by uuid REFERENCES yamu.accounts(id),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO yamu.platform_settings (id, config) VALUES (
  1,
  jsonb_build_object(
    'dailyQuestTargetRides', 5,
    'dailyQuestBonusLkr', 500,
    'docExpiryWarningDays', 30,
    'tipPresetsLkr', jsonb_build_array(100, 200, 500),
    'nearbyRadiusKm', 8,
    'freeMapsFallbackEnabled', true,
    'paypalLkrPerUsdOverride', 0,
    'supportPhone', '+94 11 200 9268',
    'supportEmail', 'support@yamu.taxi',
    'announcementBanner', ''
  )
) ON CONFLICT (id) DO NOTHING;

DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
  GRANT SELECT, INSERT, UPDATE ON yamu.platform_settings TO yamu_runtime;
END IF; END $$;
