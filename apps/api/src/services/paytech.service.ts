import crypto from 'node:crypto';

export type PayTechIpn = {
  type_event?: string;
  ref_command?: string;
  item_price?: string | number;
  final_item_price?: string | number;
  payment_method?: string;
  token?: string;
  hmac_compute?: string;
  api_key_sha256?: string;
  api_secret_sha256?: string;
  custom_field?: string;
  env?: string;
  currency?: string;
};

function safeEqualHex(expected: string, received?: string): boolean {
  if (!received || !/^[a-f0-9]{64}$/i.test(received)) return false;
  const left = Buffer.from(expected, 'hex');
  const right = Buffer.from(received, 'hex');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/** Verify PayTech IPN using the documented HMAC-SHA256 first, SHA256 key hashes as fallback. */
export function verifyPayTechIpn(payload: PayTechIpn, apiKey: string, apiSecret: string): boolean {
  if (!apiKey || !apiSecret || !payload.ref_command) return false;
  if (payload.hmac_compute) {
    const amount = payload.final_item_price ?? payload.item_price;
    if (amount === undefined || amount === null) return false;
    const message = `${amount}|${payload.ref_command}|${apiKey}`;
    const expected = crypto.createHmac('sha256', apiSecret).update(message).digest('hex');
    return safeEqualHex(expected, payload.hmac_compute);
  }
  const keyHash = crypto.createHash('sha256').update(apiKey).digest('hex');
  const secretHash = crypto.createHash('sha256').update(apiSecret).digest('hex');
  return safeEqualHex(keyHash, payload.api_key_sha256) &&
    safeEqualHex(secretHash, payload.api_secret_sha256);
}


/** A refund notification may only refund a payment already confirmed as successful. */
export function canMarkPayTechPaymentRefunded(currentStatus: string): boolean {
  return currentStatus === 'SUCCESSFUL';
}

export function decodePayTechCustomField(value?: string): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64').toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}
