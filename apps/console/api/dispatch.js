import { getVercelOidcToken } from '@vercel/oidc';

const uuid = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}';
const documentPath = new RegExp(`^admin/verifications/${uuid}/(licence|registration|insurance)$`, 'i');
const driverPhotos = new RegExp(`^admin/drivers/${uuid}/photos$`, 'i');
const sharing = new RegExp(`^admin/trips/${uuid}/sharing$`, 'i');
const offer = new RegExp(`^admin/trips/${uuid}/offers$`, 'i');
const riderAction = new RegExp(`^admin/riders/${uuid}/(status|wallet)$`, 'i');
const tripRefund = new RegExp(`^admin/payments/trips/${uuid}/refund$`, 'i');

const reads = new Set([
  'admin/operations',
  'me',
  'admin/trips',
  'admin/drivers',
  'admin/riders',
  'admin/audit',
  'admin/roles',
  'admin/staff',
  'admin/settings',
  'admin/release-policy',
  'admin/packages',
  'admin/payouts',
  'admin/landmarks',
  'admin/matching',
  'admin/map-settings',
  'admin/categories',
  'admin/promotions',
  'admin/finance',
  'admin/finance/offset',
  'admin/verifications',
  'admin/places',
  'admin/schedules',
  'admin/safety',
  'admin/safety-policy',
  'admin/privacy',
  'admin/pickup-policy',
  'admin/concurrent-rides',
  'admin/google-maps-usage',
  'admin/enterprise/performance',
  'admin/enterprise/surge-rules',
  'admin/enterprise/corporate',
]);

const writes = new Set([
  'admin/operations',
  'admin/finance/reports',
  'admin/finance/statement',
  'staff/redeem',
  'admin/staff',
  'admin/roles',
  'admin/settings',
  'admin/release-policy',
  'admin/packages',
  'admin/payouts',
  'admin/landmarks',
  'admin/pricing-plans',
  'admin/broadcast',
  'admin/privacy',
  'admin/promotions',
  'admin/concurrent-rides',
  'admin/pickup-policy',
  'admin/finance',
  'admin/finance/offset',
  'admin/categories',
  'admin/safety',
  'admin/safety-policy',
  'admin/schedules',
  'admin/places',
  'admin/feedback',
  'admin/support',
  'admin/verifications',
  'admin/matching',
  'admin/map-settings',
  'admin/enterprise/surge-rules',
  'admin/enterprise/corporate',
]);

export default {
  async fetch(request) {
    const path = new URL(request.url).searchParams.get('path') ?? '';
    const allowed = request.method === 'GET'
      ? reads.has(path) || /^admin\/release-policy\?page=[1-9]\d{0,5}$/.test(path) || documentPath.test(path) || driverPhotos.test(path) || sharing.test(path)
      : request.method === 'POST' && (
          writes.has(path) || offer.test(path) || sharing.test(path) || riderAction.test(path) || tripRefund.test(path)
        );
    if (process.env.VERCEL_TARGET_ENV !== 'staging' || !allowed) {
      return new Response(null, { status: 404 });
    }

    const authorization = request.headers.get('authorization');
    if (!authorization?.startsWith('Bearer ')) {
      return Response.json({ message: 'Please sign in again.' }, { status: 401 });
    }

    // Vercel verifies this server's identity. The API verifies the user's role and MFA.
    try {
      const response = await fetch('https://api-staging.yamu.taxi/v1/' + path, {
        method: request.method,
        headers: {
          authorization,
          'content-type': 'application/json',
          'x-vercel-trusted-oidc-idp-token': await getVercelOidcToken(),
        },
        body: request.method === 'POST' ? await request.text() : undefined,
        redirect: 'manual',
        signal: AbortSignal.timeout(10000),
      });
      if (response.headers.get('content-type')?.includes('application/json')) {
        return new Response(response.body, {
          status: response.status,
          headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' },
        });
      }
      console.error('Unexpected dispatch response', response.status);
    } catch (error) {
      console.error('Dispatch service unavailable', error.name);
    }
    return Response.json({ message: 'Dispatch service unavailable.' }, { status: 502 });
  },
};
