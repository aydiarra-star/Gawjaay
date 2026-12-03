/**
 * Garde-fous pour les secrets utilisés en production.
 * Les valeurs d'exemple ne doivent jamais pouvoir démarrer une API exposée.
 */
const PLACEHOLDER_PREFIX = /^(?:replace[_-]?with|set[_-]?in|change[_-]?me|changeme|your[_-]|example[_-]|<[^>]+>)/i;

export function assertProductionSecrets(accessSecret: string, refreshSecret: string): void {
  const entries = [
    ['JWT_ACCESS_SECRET', accessSecret],
    ['JWT_REFRESH_SECRET', refreshSecret],
  ] as const;

  for (const [name, value] of entries) {
    if (value.length < 32) {
      throw new Error(`${name} doit faire au moins 32 caractères en production.`);
    }
    if (PLACEHOLDER_PREFIX.test(value.trim())) {
      throw new Error(`${name} contient encore une valeur provisoire ou un placeholder.`);
    }
  }

  if (accessSecret === refreshSecret) {
    throw new Error('JWT_ACCESS_SECRET et JWT_REFRESH_SECRET doivent être deux secrets différents.');
  }
}
