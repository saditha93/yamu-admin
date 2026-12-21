import { getVercelOidcToken } from '@vercel/oidc';

const documentPath = /^admin\/verifications\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\/(licence|registration|insurance)$/;
const reads = new Set(['admin/staff','admin/privacy','admin/promotions','admin/concurrent-rides','admin/pickup-policy','admin/finance','admin/categories','admin/safety','admin/google-maps-usage','admin/schedules','admin/places', 'admin/verifications', 'me', 'admin/trips', 'admin/drivers', 'admin/matching', 'admin/map-settings']);
const sharing = /^admin\/trips\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\/sharing$/i;
const offer = /^admin\/trips\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\/offers$/i;

export default {
  async fetch(request) {
    const path = new URL(request.url).searchParams.get('path');
    const allowed = request.method === 'GET' ? reads.has(path) || documentPath.test(path) || sharing.test(path)
      : request.method === 'POST' && (path === 'staff/redeem' || path === 'admin/staff' || path === 'admin/privacy' || path === 'admin/promotions' || path === 'admin/concurrent-rides' || path === 'admin/pickup-policy' || path === 'admin/finance' || path === 'admin/categories' || path === 'admin/safety' || path === 'admin/schedules' || path === 'admin/places' || path === 'admin/feedback' || path === 'admin/support' || path === 'admin/verifications' || offer.test(path) || sharing.test(path) || path === 'admin/matching' || path === 'admin/map-settings');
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
        signal: AbortSignal.timeout(6000),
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
