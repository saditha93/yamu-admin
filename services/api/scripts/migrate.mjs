import { readFile } from 'node:fs/promises';
import pg from 'pg';

const connectionString = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
if (!connectionString) throw new Error('Set MIGRATION_DATABASE_URL or DATABASE_URL.');

const client = new pg.Client({ connectionString, connectionTimeoutMillis: 3000 });
await client.connect();
try {
  await client.query('BEGIN');
  await client.query('SELECT pg_advisory_xact_lock($1)', [821350417]);
  await client.query('CREATE SCHEMA IF NOT EXISTS yamu');
  await client.query('REVOKE ALL ON SCHEMA yamu FROM PUBLIC');
  await client.query('CREATE TABLE IF NOT EXISTS yamu.migrations (name text PRIMARY KEY)');
  for (const name of ['001_booking', '002_trip_location', '003_nearby', '004_map_quotes', '005_route_policy', '006_verification', '007_pickup_identity', '008_dispatch', '009_feedback', '010_receipt_read','011_places','012_schedules','013_push','014_driver_alerts','015_google_maps','016_driver_tracking','017_traffic_eta','018_route_changes','019_trip_sharing','020_safety','021_vehicle_categories','022_guest_rides','023_driver_finance','024_pickup_policy','025_concurrent_rides','026_push_languages','027_promotions','028_promotion_quote_policy','029_trip_chat','030_mobile_registration','031_mobile_profile','032_privacy_requests','033_staff_access','034_email_registration','035_recent_addresses','036_request_windows','037_restore_recent_names','038_zone_surge','039_driver_tips','040_payment_and_driver_prefs','041_stripe_payments','042_paypal_payments','043_back_to_back_dispatch','044_admin_custom_roles','045_platform_settings','046_wallet_landmarks_polygons','047_driver_profile_vehicle_photos','048_saved_payment_cards','049_lankaqr_payments','050_p1_pickme_features','051_p0_sms_payhere','052_multi_role_accounts','053_category_pricing_and_art','054_admin_invites_and_roles','055_pickme_enterprise_ops','056_verified_settlements','057_provider_reconciliation','058_driver_rating_priority','059_offer_breaks','060_driver_redispatch','061_release_policy','062_settlement_reports','063_ride_calls','064_offer_claim','065_staff_invitation_guard','066_app_push','067_operations','068_explicit_roles','069_trip_safety']) {
    const applied = await client.query('SELECT 1 FROM yamu.migrations WHERE name = $1', [name]);
    if (!applied.rowCount) {
      await client.query(await readFile(new URL('../db/' + name + '.sql', import.meta.url), 'utf8'));
      await client.query('INSERT INTO yamu.migrations (name) VALUES ($1)', [name]);
    }
  }
  await client.query('COMMIT');
  console.log('Booking migration is applied.');
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  await client.end();
}
