import { describe, expect, it } from 'vitest';
import { assertProductionSecrets } from '../src/config/secret-policy.js';

describe('production JWT secret policy', () => {
  it('accepts two distinct, sufficiently long random-looking secrets', () => {
    expect(() => assertProductionSecrets(
      'access-0123456789abcdef0123456789abcdef',
      'refresh-fedcba9876543210fedcba9876543210',
    )).not.toThrow();
  });

  it.each([
    ['REPLACE_WITH_openssl_rand_hex_32', 'valid-refresh-secret-0123456789abcdef'],
    ['SET_IN_OVH_PUBLIC_CLOUD-0123456789abcdef', 'valid-refresh-secret-0123456789abcdef'],
    ['change-me-this-is-long-enough-but-not-secret', 'valid-refresh-secret-0123456789abcdef'],
    ['your-secret-value-that-is-long-enough-123456', 'valid-refresh-secret-0123456789abcdef'],
  ])('rejects example or placeholder access secret: %s', (access, refresh) => {
    expect(() => assertProductionSecrets(access, refresh)).toThrow(/provisoire|placeholder/i);
  });

  it('rejects a placeholder refresh secret', () => {
    expect(() => assertProductionSecrets(
      'valid-access-secret-0123456789abcdef',
      'REPLACE_WITH_refresh_secret_0123456789',
    )).toThrow(/provisoire|placeholder/i);
  });

  it('rejects secrets shorter than 32 characters', () => {
    expect(() => assertProductionSecrets(
      'short-access-secret',
      'valid-refresh-secret-0123456789abcdef',
    )).toThrow(/JWT_ACCESS_SECRET.*32 caractères/);
  });

  it('rejects reuse of the same secret for access and refresh tokens', () => {
    const secret = 'same-secret-used-for-both-token-types-012345';
    expect(() => assertProductionSecrets(secret, secret)).toThrow(/deux secrets différents/);
  });
});
