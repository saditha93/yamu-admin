-- The BEFORE trigger supplies the primary role when no roles were specified.
-- Existing memberships may be intentional and are preserved.
ALTER TABLE yamu.accounts ALTER COLUMN roles DROP DEFAULT;
