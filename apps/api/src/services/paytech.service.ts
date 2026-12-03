import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';

export interface PayTechNotification {
  type_event?: unknown;
  ref_command?: unknown;
  item_price?: unknown;
  final_item_price?: unknown;
  currency?: unknown;
  env?: unknown;
  payment_method?: unknown;
  token?: unknown;
  hmac_compute?: unknown;
  api_key_sha256?: unknown;
  api_secret_sha256?: unknown;
}

export interface PayTechCheckoutInput {
  orderId: string;
  amount: number;
  itemName: string;
  customerName: string;
  customerPhone: string;
  reference: string;
}

export interface PayTechCheckoutResult {
  reference: string;
  token: string;
  redirectUrl: string;
}

function credentialsReady(): boolean {
  return Boolean(env.PAYTECH_API_KEY && env.PAYTECH_API_SECRET);
}

function validatePayTechConfiguration(): { apiBase: URL; apiPublicUrl: URL; appPublicUrl: URL } {
  if (env.NODE_ENV === 'production' && env.PAYTECH_MODE !== 'prod') {
    throw AppError.unavailable('Le mode Sandbox PayTech est interdit sur le serveur de production.');
  }
  if (env.PAYTECH_MODE === 'disabled' || !credentialsReady()) {
    throw AppError.unavailable('Le paiement PayTech n’est pas configuré.');
  }
  if (!env.API_PUBLIC_URL || !env.APP_PUBLIC_URL) {
    throw AppError.unavailable('Les URL publiques de paiement PayTech ne sont pas configurées.');
  }

  let apiBase: URL;
  let apiPublicUrl: URL;
  let appPublicUrl: URL;
  try {
    apiBase = new URL(env.PAYTECH_API_URL);
    apiPublicUrl = new URL(env.API_PUBLIC_URL);
    appPublicUrl = new URL(env.APP_PUBLIC_URL);
  } catch {
    throw AppError.unavailable('Les URL publiques ou l’URL API PayTech sont invalides.');
  }
  if (apiBase.protocol !== 'https:' || apiBase.hostname !== 'paytech.sn' || apiBase.pathname.replace(/\/$/, '') !== '/api'
    || apiBase.username || apiBase.password) {
    throw AppError.unavailable('L’URL API doit pointer vers https://paytech.sn/api.');
  }
  for (const publicUrl of [apiPublicUrl, appPublicUrl]) {
    if (publicUrl.protocol !== 'https:' || publicUrl.username || publicUrl.password) {
      throw AppError.unavailable('Les URL publiques PayTech doivent utiliser HTTPS.');
    }
  }
  return { apiBase, apiPublicUrl, appPublicUrl };
}

function safeEqualHex(expected: string, received: unknown): boolean {
  if (typeof received !== 'string' || !/^[a-f0-9]{64}$/i.test(received)) return false;
  const left = Buffer.from(expected, 'hex');
  const right = Buffer.from(received, 'hex');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export function assertPayTechConfiguration(): void {
  validatePayTechConfiguration();
}

export async function createPayTechCheckout(input: PayTechCheckoutInput): Promise<PayTechCheckoutResult> {
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) {
    throw AppError.badRequest('Montant de paiement invalide.');
  }

  const { apiBase, apiPublicUrl, appPublicUrl } = validatePayTechConfiguration();
  const reference = input.reference;
  const response = await fetch(`${apiBase.toString().replace(/\/$/, '')}/payment/request-payment`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      API_KEY: env.PAYTECH_API_KEY!,
      API_SECRET: env.PAYTECH_API_SECRET!,
    },
    body: JSON.stringify({
      item_name: input.itemName.slice(0, 120),
      item_price: input.amount,
      currency: 'XOF',
      ref_command: reference,
      command_name: `Commande GawJaay ${input.orderId}`,
      env: env.PAYTECH_MODE,
      target_payment: 'Orange Money, Wave, Free Money, Wizall, Carte Bancaire',
      ipn_url: `${apiPublicUrl.toString().replace(/\/$/, '')}/api/v1/payments/paytech/ipn`,
      success_url: `${appPublicUrl.toString().replace(/\/$/, '')}/orders/${encodeURIComponent(input.orderId)}?payment=success`,
      cancel_url: `${appPublicUrl.toString().replace(/\/$/, '')}/checkout?payment=cancelled`,
      custom_field: JSON.stringify({ orderId: input.orderId, source: 'gawjaay' }),
    }),
    signal: AbortSignal.timeout(15_000),
  });

  let payload: { success?: number; token?: string; redirect_url?: string; redirectUrl?: string };
  try {
    payload = await response.json() as typeof payload;
  } catch {
    throw AppError.unavailable('Réponse PayTech illisible.');
  }
  if (!response.ok || payload.success !== 1 || !payload.token) {
    throw AppError.unavailable('PayTech n’a pas pu créer la session de paiement.');
  }

  const redirectValue = payload.redirect_url ?? payload.redirectUrl;
  if (!redirectValue) throw AppError.unavailable('PayTech n’a pas fourni de lien de paiement.');
  let redirect: URL;
  try {
    redirect = new URL(redirectValue);
  } catch {
    throw AppError.unavailable('PayTech a fourni un lien de paiement invalide.');
  }
  if (redirect.protocol !== 'https:' || redirect.hostname !== 'paytech.sn' || !redirect.pathname.startsWith('/payment/checkout/')) {
    throw AppError.unavailable('Le lien de paiement PayTech ne respecte pas le domaine attendu.');
  }

  return { reference, token: payload.token, redirectUrl: redirect.toString() };
}

export function verifyPayTechNotification(notification: PayTechNotification): boolean {
  if (!credentialsReady()) return false;
  const apiKey = env.PAYTECH_API_KEY!;
  const apiSecret = env.PAYTECH_API_SECRET!;
  const ref = typeof notification.ref_command === 'string' ? notification.ref_command : '';
  const amountValue = notification.final_item_price ?? notification.item_price;
  const amount = typeof amountValue === 'number' || typeof amountValue === 'string' ? String(amountValue) : '';
  if (!ref || !amount || !/^\d+(?:\.\d+)?$/.test(amount)) return false;

  if (typeof notification.hmac_compute === 'string' && notification.hmac_compute.length > 0) {
    const expected = crypto.createHmac('sha256', apiSecret).update(`${amount}|${ref}|${apiKey}`).digest('hex');
    return safeEqualHex(expected, notification.hmac_compute);
  }

  const expectedKeyHash = crypto.createHash('sha256').update(apiKey).digest('hex');
  const expectedSecretHash = crypto.createHash('sha256').update(apiSecret).digest('hex');
  return safeEqualHex(expectedKeyHash, notification.api_key_sha256)
    && safeEqualHex(expectedSecretHash, notification.api_secret_sha256);
}
