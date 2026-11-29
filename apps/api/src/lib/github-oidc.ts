import { createPublicKey, verify as verifySignature } from 'node:crypto';

const JWKS_URL = 'https://token.actions.githubusercontent.com/.well-known/jwks';
const EXPECTED_REPOSITORY = 'aydiarra-star/GawJaay';
const EXPECTED_REF = 'refs/heads/main';
const EXPECTED_WORKFLOW = 'aydiarra-star/GawJaay/.github/workflows/backup-postgres.yml@refs/heads/main';
const EXPECTED_AUDIENCE = 'gawjaay-backup';

type JwtHeader = { alg?: string; kid?: string; typ?: string };
type JwtClaims = {
  iss?: string;
  aud?: string | string[];
  exp?: number;
  iat?: number;
  nbf?: number;
  repository?: string;
  ref?: string;
  workflow_ref?: string;
  event_name?: string;
  [key: string]: unknown;
};

function decodeJson<T>(part: string): T {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as T;
}

/**
 * Vérifie un jeton OIDC GitHub Actions. Seul le workflow de sauvegarde
 * de ce dépôt, exécuté depuis main, obtient l'accès aux exports/déchiffrements.
 */
export async function verifyGitHubActionsOidc(token: string): Promise<JwtClaims | null> {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;

    const header = decodeJson<JwtHeader>(parts[0]);
    const claims = decodeJson<JwtClaims>(parts[1]);
    if (header.alg !== 'RS256' || !header.kid) return null;

    const now = Math.floor(Date.now() / 1000);
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (
      claims.iss !== 'https://token.actions.githubusercontent.com' ||
      !audiences.includes(EXPECTED_AUDIENCE) ||
      typeof claims.exp !== 'number' ||
      claims.exp <= now ||
      (typeof claims.nbf === 'number' && claims.nbf > now + 30) ||
      (typeof claims.iat === 'number' && claims.iat > now + 60) ||
      claims.repository !== EXPECTED_REPOSITORY ||
      claims.ref !== EXPECTED_REF ||
      claims.workflow_ref !== EXPECTED_WORKFLOW ||
      !['push', 'schedule', 'workflow_dispatch'].includes(String(claims.event_name))
    ) {
      return null;
    }

    const response = await fetch(JWKS_URL, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;

    const jwks = await response.json() as { keys?: Array<JsonWebKey & { kid?: string }> };
    const jwk = jwks.keys?.find((key) => key.kid === header.kid);
    if (!jwk) return null;

    const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
    const signedContent = Buffer.from(`${parts[0]}.${parts[1]}`);
    const signature = Buffer.from(parts[2], 'base64url');
    if (!verifySignature('RSA-SHA256', signedContent, publicKey, signature)) return null;

    return claims;
  } catch {
    return null;
  }
}
