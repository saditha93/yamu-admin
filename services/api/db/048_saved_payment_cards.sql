-- PCI-safe tokenized/masked saved cards for Riders (card payments) and Drivers (commission settlement & online-ride payouts).
CREATE TABLE IF NOT EXISTS yamu.saved_cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES yamu.accounts(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('rider', 'driver')),
  purpose text NOT NULL DEFAULT 'payment' CHECK (purpose IN ('payment', 'commission_payout')),
  brand text NOT NULL CHECK (brand IN ('Visa', 'Mastercard', 'Amex', 'Card')),
  last4 text NOT NULL CHECK (last4 ~ '^[0-9]{4}$'),
  exp_month smallint NOT NULL CHECK (exp_month BETWEEN 1 AND 12),
  exp_year smallint NOT NULL CHECK (exp_year BETWEEN 2025 AND 2060),
  holder_name text NOT NULL CHECK (char_length(holder_name) BETWEEN 2 AND 80),
  bank_name text NOT NULL DEFAULT '' CHECK (char_length(bank_name) <= 80),
  is_default boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS saved_cards_account_idx ON yamu.saved_cards(account_id, is_default DESC, created_at DESC);

DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
  GRANT SELECT, INSERT, UPDATE, DELETE ON yamu.saved_cards TO yamu_runtime;
END IF; END $$;
