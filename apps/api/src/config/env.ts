import { z } from 'zod';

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
  PAYMENTS_MODE: z.enum(['disabled', 'stripe']).default('disabled'),
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  APP_PUBLIC_URL: z.string().url().optional(),
  // Fournisseur d'email interchangeable ; Resend est l'adaptateur initial (API HTTPS).
  EMAIL_PROVIDER: z.string().min(1).default('resend'),
  EMAIL_API_KEY: z.string().optional(),
  // Compatibilité temporaire avec l'ancien nom de variable Resend.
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
    // Refuse les secrets de développement en production.
    const weak = ['dev-access-secret-change-me-at-least-32-chars', 'dev-refresh-secret-change-me-at-least-32-chars'];
    if (weak.includes(env.JWT_ACCESS_SECRET) || weak.includes(env.JWT_REFRESH_SECRET)) {
      throw new Error('Les secrets JWT de développement sont interdits en production.');
    }
    if (env.JWT_ACCESS_SECRET.length < 32 || env.JWT_REFRESH_SECRET.length < 32) {
      throw new Error('Les secrets JWT doivent faire au moins 32 caractères en production.');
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
