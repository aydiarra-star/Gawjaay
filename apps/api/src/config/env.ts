import { z } from 'zod';
import { assertProductionSecrets } from './secret-policy.js';

/**
 * Configuration d'environnement validée au démarrage (fail-fast).
 * En production, les secrets JWT doivent être fournis et suffisamment longs.
 */
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  /** Interface d'écoute. `0.0.0.0` en production (proxy/hébergeur), localhost en dev. */
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL est requis'),
  JWT_ACCESS_SECRET: z.string().min(16).default('dev-access-secret-change-me-at-least-32-chars'),
  JWT_REFRESH_SECRET: z.string().min(16).default('dev-refresh-secret-change-me-at-least-32-chars'),
  JWT_ACCESS_EXPIRES: z.string().default('15m'),
  JWT_REFRESH_EXPIRES: z.string().default('7d'),
  FRONTEND_URL: z.string().default('http://localhost:5173'),
  PAYMENTS_MODE: z.enum(['disabled', 'stripe', 'paytech']).default('disabled'),
  PAYTECH_API_KEY: z.string().optional(),
  PAYTECH_API_SECRET: z.string().optional(),
  PAYTECH_ENV: z.enum(['test', 'prod']).default('test'),
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  APP_PUBLIC_URL: z.preprocess((value) => value === '' ? undefined : value, z.string().url().optional()),
  API_PUBLIC_URL: z.preprocess((value) => value === '' ? undefined : value, z.string().url().optional()),
  // Envoi transactionnel des liens de récupération via l'API HTTPS Resend.
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().optional(),
});

export type Env = z.infer<typeof schema>;

function load(): Env {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Configuration d'environnement invalide: ${issues}`);
  }
  const env = parsed.data;

  if (env.NODE_ENV === 'production') {
    // Refuse les secrets par défaut, les placeholders du fichier .env.example,
    // les secrets trop courts et la réutilisation d'une même clé pour les deux usages.
    assertProductionSecrets(env.JWT_ACCESS_SECRET, env.JWT_REFRESH_SECRET);
    if (env.PAYMENTS_MODE === 'paytech' && (!env.PAYTECH_API_KEY || !env.PAYTECH_API_SECRET || !env.API_PUBLIC_URL?.startsWith('https://') || !env.APP_PUBLIC_URL?.startsWith('https://'))) {
      throw new Error('PAYMENTS_MODE=paytech exige PAYTECH_API_KEY, PAYTECH_API_SECRET et API_PUBLIC_URL et APP_PUBLIC_URL HTTPS.');
    }
    if (env.PAYMENTS_MODE === 'stripe' && (!env.STRIPE_SECRET_KEY || !env.STRIPE_WEBHOOK_SECRET)) {
      throw new Error('PAYMENTS_MODE=stripe exige STRIPE_SECRET_KEY et STRIPE_WEBHOOK_SECRET.');
    }
  }

  return env;
}

export const env: Env = load();
export const isProd = env.NODE_ENV === 'production';
export const isTest = env.NODE_ENV === 'test';
