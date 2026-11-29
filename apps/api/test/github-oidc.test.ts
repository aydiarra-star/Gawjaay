import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { verifyGitHubActionsOidc } from '../src/lib/github-oidc.js';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'gawjaay-test-key' };

function token(overrides: Record<string, unknown> = {}, signer = privateKey) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'gawjaay-test-key', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: 'https://token.actions.githubusercontent.com',
    aud: 'gawjaay-backup',
    exp: now + 300,
    iat: now,
    nbf: now - 1,
    repository: 'aydiarra-star/GawJaay',
    ref: 'refs/heads/main',
    workflow_ref: 'aydiarra-star/GawJaay/.github/workflows/backup-postgres.yml@refs/heads/main',
    event_name: 'schedule',
    ...overrides,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signature = sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), signer).toString('base64url');
  return `${header}.${payload}.${signature}`;
}

function stubJwks() {
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    json: async () => ({ keys: [jwk] }),
  })));
}

afterEach(() => vi.unstubAllGlobals());

describe('verifyGitHubActionsOidc', () => {
  it('accepts only the scheduled main backup workflow with a valid GitHub signature', async () => {
    stubJwks();
    const claims = await verifyGitHubActionsOidc(token());
    expect(claims?.repository).toBe('aydiarra-star/GawJaay');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('accepts a push on main from the exact backup workflow', async () => {
    stubJwks();
    const claims = await verifyGitHubActionsOidc(token({ event_name: 'push' }));
    expect(claims?.event_name).toBe('push');
  });

  it('rejects another repository or workflow before granting access', async () => {
    stubJwks();
    expect(await verifyGitHubActionsOidc(token({ repository: 'attacker/repo' }))).toBeNull();
    expect(await verifyGitHubActionsOidc(token({ workflow_ref: 'attacker/repo/.github/workflows/x.yml@refs/heads/main' }))).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects expired tokens and unexpected audiences', async () => {
    stubJwks();
    const now = Math.floor(Date.now() / 1000);
    expect(await verifyGitHubActionsOidc(token({ exp: now - 10 }))).toBeNull();
    expect(await verifyGitHubActionsOidc(token({ aud: 'other-audience' }))).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects invalid signatures and unexpected event types', async () => {
    stubJwks();
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
    expect(await verifyGitHubActionsOidc(token({}, other.privateKey))).toBeNull();
    expect(await verifyGitHubActionsOidc(token({ event_name: 'pull_request' }))).toBeNull();
  });

  it('rejects malformed JWTs and failed JWKS requests', async () => {
    expect(await verifyGitHubActionsOidc('not-a-jwt')).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })));
    expect(await verifyGitHubActionsOidc(token())).toBeNull();
  });
});
