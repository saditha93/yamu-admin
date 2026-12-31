import QRCode from 'qrcode';

function tlv(tag: string, value: string): string {
  const len = String(value.length).padStart(2, '0');
  return `${tag}${len}${value}`;
}

/** Standard EMVCo CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF). */
export function emvCrc16(payload: string): string {
  let crc = 0xffff;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

export function lankaQrEnabled(): boolean {
  return ['MERCHANT_ID','BANK_BIN','MERCHANT_NAME','MERCHANT_CITY','WEBHOOK_SECRET']
    .every(key=>Boolean(process.env['LANKAQR_'+key]?.trim())) &&
    (process.env.APP_ENV==='local'||process.env.LANKAQR_ADAPTER_VERIFIED==='true');
}

export function buildLankaQrPayload(input: {
  amountMinor: number;
  reference: string;
  merchantId?: string;
  bankBin?: string;
  merchantName?: string;
  merchantCity?: string;
}): string {
  const merchantId = (input.merchantId ?? process.env.LANKAQR_MERCHANT_ID ?? '').trim().slice(0, 32);
  const bankBin = (input.bankBin ?? process.env.LANKAQR_BANK_BIN ?? '162000').trim().slice(0, 11);
  const merchantName = (input.merchantName ?? process.env.LANKAQR_MERCHANT_NAME ?? 'Yamu Taxi').trim().slice(0, 25);
  const merchantCity = (input.merchantCity ?? process.env.LANKAQR_MERCHANT_CITY ?? 'Colombo').trim().slice(0, 15);
  const amountLkr = (Math.max(100, input.amountMinor) / 100).toFixed(2);
  const ref = input.reference.replace(/[^A-Za-z0-9-]/g, '').slice(0, 20) || 'YAMU';

  // Tag 26: LankaClear / LankaQR Merchant Account Information
  const mai = tlv('00', 'lk.lankaclear.lankaqr') + tlv('01', bankBin) + tlv('02', merchantId);
  // Tag 62: Additional Data Field (Bill Number + Reference Label)
  const extra = tlv('01', ref) + tlv('05', ref);

  const body =
    tlv('00', '01') +      // Payload Format Indicator
    tlv('01', '12') +      // Dynamic QR (exact fare)
    tlv('26', mai) +       // LankaQR Merchant Account Info
    tlv('52', '4121') +    // MCC 4121: Taxicabs & Limousines
    tlv('53', '144') +     // ISO 4217 LKR (144)
    tlv('54', amountLkr) + // Exact LKR fare
    tlv('58', 'LK') +      // Sri Lanka
    tlv('59', merchantName) +
    tlv('60', merchantCity) +
    tlv('62', extra) +
    '6304';

  return body + emvCrc16(body);
}

export async function renderLankaQrPngBase64(payload: string): Promise<string> {
  const dataUrl = await QRCode.toDataURL(payload, {
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 360,
    color: { dark: '#0F3D3E', light: '#FFFFFF' },
  });
  return dataUrl.replace(/^data:image\/png;base64,/, '');
}
