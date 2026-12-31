import { createHash, timingSafeEqual } from 'node:crypto';

export function payHereEnabled(): boolean {
  const base=process.env.PUBLIC_API_URL?.trim()??'';
  if(!/^https:\/\/[a-zA-Z0-9.-]+\/?$/.test(base) &&
    !(process.env.APP_ENV==='local' && /^http:\/\/127\.0\.0\.1:\d+$/.test(base)))return false;
  if(process.env.APP_ENV!=='production' && process.env.PAYHERE_SANDBOX?.toLowerCase()==='false')return false;
  return Boolean(process.env.PAYHERE_MERCHANT_ID?.trim() && process.env.PAYHERE_MERCHANT_SECRET?.trim());
}

export function payHereCheckoutEndpoint(): string {
  const sandbox = (process.env.PAYHERE_SANDBOX ?? 'true').toLowerCase() !== 'false';
  return sandbox ? 'https://sandbox.payhere.lk/pay/checkout' : 'https://www.payhere.lk/pay/checkout';
}

function md5Upper(input: string): string {
  return createHash('md5').update(input, 'utf8').digest('hex').toUpperCase();
}

export function payHereCheckoutHash(params: {
  merchantId: string;
  merchantSecret: string;
  orderId: string;
  amountFormatted: string;
  currency?: string;
}): string {
  const currency = params.currency ?? 'LKR';
  const secretHash = md5Upper(params.merchantSecret);
  return md5Upper(`${params.merchantId}${params.orderId}${params.amountFormatted}${currency}${secretHash}`);
}

export function verifyPayHereIpnSignature(params: {
  merchantId: string;
  orderId: string;
  payhereAmount: string;
  payhereCurrency: string;
  statusCode: string;
  md5sig: string;
  merchantSecret?: string;
}): boolean {
  const secret = (params.merchantSecret ?? process.env.PAYHERE_MERCHANT_SECRET ?? '').trim();
  if (!secret || !params.md5sig) return false;
  const expected = md5Upper(
    `${params.merchantId}${params.orderId}${params.payhereAmount}${params.payhereCurrency}${params.statusCode}${md5Upper(secret)}`,
  );
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(params.md5sig.trim().toUpperCase(), 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function buildPayHereFormFields(input: {
  orderId: string;
  amountMinor: number;
  items: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  address?: string;
  city?: string;
  returnUrl: string;
  cancelUrl: string;
  notifyUrl: string;
}) {
  const merchantId = (process.env.PAYHERE_MERCHANT_ID ?? '').trim();
  const merchantSecret = (process.env.PAYHERE_MERCHANT_SECRET ?? '').trim();
  const amountFormatted = (input.amountMinor / 100).toFixed(2);
  const hash = payHereCheckoutHash({
    merchantId,
    merchantSecret,
    orderId: input.orderId,
    amountFormatted,
    currency: 'LKR',
  });
  return {
    merchant_id: merchantId,
    return_url: input.returnUrl,
    cancel_url: input.cancelUrl,
    notify_url: input.notifyUrl,
    order_id: input.orderId,
    items: input.items.slice(0, 120),
    currency: 'LKR',
    amount: amountFormatted,
    first_name: input.firstName.slice(0, 60) || 'Yamu',
    last_name: input.lastName.slice(0, 60) || 'Rider',
    email: input.email || 'rider@yamu.taxi',
    phone: input.phone || '+94770000000',
    address: input.address || 'Colombo',
    city: input.city || 'Colombo',
    country: 'Sri Lanka',
    hash,
  };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function renderPayHereAutoSubmitHtml(actionUrl: string, fields: Record<string, string>): string {
  const inputs = Object.entries(fields)
    .map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}"/>`)
    .join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Yamu Taxi · Secure LKR Card Checkout</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#FBF8F3;font-family:-apple-system,BlinkMacSystemFont,sans-serif;color:#0F3D3E;}
  .box{background:#fff;padding:28px 24px;border-radius:20px;box-shadow:0 8px 24px rgba(15,61,62,.1);text-align:center;max-width:360px;width:90%;}
  .dot{width:42px;height:42px;border-radius:50%;border:4px solid #E8A838;border-top-color:#0F3D3E;margin:0 auto 14px;animation:spin .9s linear infinite;}
  @keyframes spin{to{transform:rotate(360deg)}}
  button{margin-top:14px;padding:12px 20px;border:0;border-radius:12px;background:#0F3D3E;color:#fff;font-weight:700;cursor:pointer;}
</style>
</head>
<body>
  <div class="box">
    <div class="dot"></div>
    <h2 style="margin:0 0 6px;font-size:19px;">Connecting to Secure LKR Card Checkout…</h2>
    <p style="margin:0;font-size:13px;color:#536761;">Redirecting you safely to PayHere Sri Lanka.</p>
    <form id="ph" method="POST" action="${escapeHtml(actionUrl)}">
      ${inputs}
      <noscript><button type="submit">Continue to Card Payment</button></noscript>
    </form>
  </div>
  <script>document.getElementById('ph').submit();</script>
</body>
</html>`;
}

export function payHereRefundEnabled() {
  return payHereEnabled() && Boolean(process.env.PAYHERE_APP_ID?.trim() && process.env.PAYHERE_APP_SECRET?.trim());
}

export async function payHereRefundToken() {
  const credentials=Buffer.from(process.env.PAYHERE_APP_ID!.trim()+':'+process.env.PAYHERE_APP_SECRET!.trim()).toString('base64');
  const response=await fetch(merchantEndpoint('oauth/token'),{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
    headers:{Authorization:'Basic '+credentials,'Content-Type':'application/x-www-form-urlencoded'},
    body:'grant_type=client_credentials'
  });
  const result=await response.json() as {access_token?:string};
  if(!response.ok||typeof result.access_token!=='string'||!result.access_token.trim())throw new Error('Refund authorization failed');
  return result.access_token;
}

function merchantEndpoint(path:string){
  const mock=process.env.PAYHERE_LOCAL_MERCHANT_URL;
  if(process.env.APP_ENV==='local' && mock && /^http:\/\/127\.0\.0\.1:\d+$/.test(mock))
    return mock+'/merchant/v1/'+path;
  return new URL('/merchant/v1/'+path,payHereCheckoutEndpoint()).href;
}

export async function requestPayHereRefund(token:string,paymentId:string){
  const response=await fetch(merchantEndpoint('payment/refund'),{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({payment_id:paymentId,description:'Full Yamu trip refund'})
  });
  const result=await response.json() as {status?:number;data?:unknown};
  if(response.ok && result.status===1 && (typeof result.data==='string'||Number.isSafeInteger(result.data)) &&
     /^\d+$/.test(String(result.data)))return String(result.data);
  if(response.ok && (result.status===0||result.status===-1))return null;
  throw new Error('Refund outcome unknown');
}
