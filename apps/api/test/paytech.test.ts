import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import { canMarkPayTechPaymentRefunded, decodePayTechCustomField, verifyPayTechIpn } from '../src/services/paytech.service.js';

const key = 'paytech-test-api-key';
const secret = 'paytech-test-api-secret';

describe('PayTech IPN security', () => {
  it('accepts a valid HMAC-SHA256 signature', () => {
    const payload = { ref_command: 'GW-ORDER-123', final_item_price: 1500 };
    const hmac_compute = crypto.createHmac('sha256', secret)
      .update(`${payload.final_item_price}|${payload.ref_command}|${key}`).digest('hex');
    expect(verifyPayTechIpn({ ...payload, hmac_compute }, key, secret)).toBe(true);
  });

  it('rejects altered amount, reference, malformed signatures and missing credentials', () => {
    const payload = { ref_command: 'GW-ORDER-123', item_price: 1500 };
    const signature = crypto.createHmac('sha256', secret)
      .update(`1500|${payload.ref_command}|${key}`).digest('hex');
    expect(verifyPayTechIpn({ ...payload, hmac_compute: signature, item_price: 1501 }, key, secret)).toBe(false);
    expect(verifyPayTechIpn({ ...payload, ref_command: 'GW-ORDER-124', hmac_compute: signature }, key, secret)).toBe(false);
    expect(verifyPayTechIpn({ ...payload, hmac_compute: 'bad' }, key, secret)).toBe(false);
    expect(verifyPayTechIpn({ ...payload, hmac_compute: signature }, '', secret)).toBe(false);
  });

  it('supports documented SHA256 key-hash fallback', () => {
    expect(verifyPayTechIpn({
      ref_command: 'GW-ORDER-123',
      api_key_sha256: crypto.createHash('sha256').update(key).digest('hex'),
      api_secret_sha256: crypto.createHash('sha256').update(secret).digest('hex'),
    }, key, secret)).toBe(true);
  });

  it('decodes only a base64-encoded JSON object in custom_field', () => {
    expect(decodePayTechCustomField(Buffer.from(JSON.stringify({ orderId: 'o1' })).toString('base64')))
      .toEqual({ orderId: 'o1' });
    expect(decodePayTechCustomField('not-base64-json')).toBeNull();
    expect(decodePayTechCustomField(undefined)).toBeNull();
  });
});

describe('PayTech refund state guard', () => {
  it('only allows a confirmed successful payment to become refunded', () => {
    expect(canMarkPayTechPaymentRefunded('SUCCESSFUL')).toBe(true);
    for (const status of ['PENDING', 'CANCELLED', 'FAILED', 'REFUNDED', 'PROCESSING', '']) {
      expect(canMarkPayTechPaymentRefunded(status)).toBe(false);
    }
  });
});
