import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSingleFlightProbe, DEFAULT_PROBE_TIMEOUT_MS } from './single-flight-probe.js';
import { prisma } from './prisma.js';

/**
 * État de la base tel qu'il est observé au démarrage par
 * `apps/api/scripts/db-migrate.mjs` (fichier écrit avant le lancement de l'API).
 *
 * Pourquoi : un échec de migration ne doit plus tuer le conteneur (il rendait
 * TOUS les déploiements Render impossibles, cf. incident du 2026-10-06). En
 * contrepartie, ce mode dégradé doit être VISIBLE : il l'est ici, via
 * `GET /api/v1/health` → `database.schema`.
 */
export type DbPrepStatus = {
  provider?: string;
  mode?: 'migrations' | 'db-push' | 'degraded' | 'migrations-failed' | 'unreachable';
  ok?: boolean;
  degraded?: boolean;
  detail?: string;
  at?: string;
};

const STATUS_FILE = process.env.DB_STATUS_FILE ?? join(tmpdir(), 'gawjaay-db-status.json');

/** Dernier état de préparation de la base, écrit par le script de démarrage. */
export function dbPrepStatus(): DbPrepStatus {
  try {
    return JSON.parse(readFileSync(STATUS_FILE, 'utf8')) as DbPrepStatus;
  } catch {
    // Dev local / fichier absent (API lancée sans le script de démarrage) :
    // l'état reste « inconnu » — aucune affirmation fausse n'est exposée.
    return {};
  }
}

/** `ok` (migrations à jour) | `degraded` (schéma non garanti) | `unknown`. */
export function dbSchemaState(): 'ok' | 'degraded' | 'unknown' {
  const prep = dbPrepStatus();
  if (prep.ok === true) return 'ok';
  if (prep.ok === false) return 'degraded';
  return 'unknown';
}

function logProbeFailure(error: unknown): void {
  const candidate = error && typeof error === 'object' ? error as { name?: unknown; code?: unknown } : {};
  const code = typeof candidate.code === 'string' && /^[A-Z0-9_]{1,24}$/.test(candidate.code)
    ? candidate.code
    : undefined;
  // Ne jamais journaliser le message brut : il peut contenir des détails de connexion.
  console.warn(JSON.stringify({
    event: 'database_health_probe_failed',
    errorName: typeof candidate.name === 'string' ? candidate.name : 'UnknownError',
    ...(code ? { code } : {}),
  }));
}

const databaseConnectionProbe = createSingleFlightProbe(
  () => prisma.$queryRaw`SELECT 1`,
  {
    // Le réveil du compute Neon peut dépasser 2 s ; cette sonde est manuelle
    // et détaillée (Render utilise /health/live sans SQL).
    timeoutMs: DEFAULT_PROBE_TIMEOUT_MS,
    onError: logProbeFailure,
    onTimeout: () => console.warn(JSON.stringify({
      event: 'database_health_probe_timeout',
      timeoutMs: DEFAULT_PROBE_TIMEOUT_MS,
    })),
  },
);

/**
 * Test réel de la base, borné à dix secondes et partagé entre les sondes
 * concurrentes. Une requête SQL ayant dépassé le délai reste suivie jusqu'à sa
 * résolution : les appels suivants ne créent pas une nouvelle requête en plus.
 */
export function dbConnected(): Promise<boolean> {
  return databaseConnectionProbe();
}
