import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { audit } from '../lib/audit.js';
import type { Tx } from '../lib/prisma.js';
import { prisma } from '../lib/prisma.js';
import { transitionOrder } from './orders.service.js';

/**
 * Webhook Stripe — vérifications et application des paiements carte.
 *
 * Un paiement n'est déclaré `SUCCESSFUL` que si **toutes** les conditions
 * suivantes sont réunies :
 *   1. la signature Stripe est valide (HMAC-SHA256 sur le corps brut, horodatage
 *      dans la fenêtre de tolérance, comparaison à temps constant) ;
 *   2. l'événement est un paiement confirmé (`payment_status === 'paid'`) ;
 *   3. la commande existe et appartient bien à l'organisation annoncée ;
 *   4. la devise est celle facturée par GawJaay (`xof`, sans décimale) ;
 *   5. le montant réellement encaissé (`amount_total`) est **exactement** le
 *      total de la commande recalculé côté serveur ;
 *   6. l'identifiant de session Stripe identifie le paiement suivi côté GawJaay.
 *
 * Tout écart n'écrit **aucun** paiement réussi : il est journalisé (audit) pour
 * rapprochement humain, et le webhook répond 200 afin que Stripe ne rejoue pas
 * indéfiniment un événement qui échouera toujours.
 *
 * Idempotence : la ligne `OrderPayment` (référence = `cs_…`) est la clé. Les
 * transitions sont conditionnelles (`WHERE status = 'PENDING'`), donc un
 * événement rejoué ne crée pas de doublon, ne marque pas deux fois « payé » et
 * ne confirme pas la commande une seconde fois.
 */

/** Devise facturée par GawJaay (XOF : aucune décimale côté Stripe). */
export const BILLING_CURRENCY = 'xof';

/** Fenêtre de tolérance de l'horodatage de signature (secondes). */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

export interface StripeSessionLike {
  id?: string;
  object?: string;
  payment_status?: string;
  amount_total?: number | null;
  currency?: string | null;
  metadata?: Record<string, string> | null;
}

export interface StripeEventLike {
  id?: string;
  type?: string;
  data?: { object?: StripeSessionLike | null };
}

export type StripeOutcome =
  | { kind: 'ignored'; reason: string }
  | { kind: 'paid'; orderId: string; paymentId: string; duplicate: boolean }
  | { kind: 'failed'; reference: string }
  | { kind: 'mismatch'; reason: string; orderId: string | null };

const PAID_EVENTS = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded']);
const FAILED_EVENTS = new Set(['checkout.session.expired', 'checkout.session.async_payment_failed']);

/**
 * Vérifie l'en-tête `stripe-signature` (`t=…,v1=…`, éventuellement plusieurs
 * `v1` lors d'une rotation de secret). Le calcul porte sur le corps **brut**.
 */
export function verifyStripeSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  options: { secret?: string; now?: number; toleranceSeconds?: number } = {},
): boolean {
  const secret = options.secret ?? env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !signatureHeader) return false;

  const timestamp: number[] = [];
  const signatures: string[] = [];
  for (const part of signatureHeader.split(',')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key === 't') {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) timestamp.push(parsed);
    } else if (key === 'v1' && value) {
      signatures.push(value);
    }
  }
  if (timestamp.length === 0 || signatures.length === 0) return false;

  // L'horodatage doit être proche de « maintenant » : un événement rejoué hors
  // fenêtre est refusé, même si sa signature est mathématiquement correcte.
  const nowSeconds = Math.floor((options.now ?? Date.now()) / 1000);
  const tolerance = options.toleranceSeconds ?? SIGNATURE_TOLERANCE_SECONDS;
  const fresh = timestamp.every((t) => Math.abs(nowSeconds - t) <= tolerance);
  if (!fresh || !timestamp.some((t) => Math.abs(nowSeconds - t) <= tolerance)) return false;

  // Comparaison en hexadécimal (même représentation que l'en-tête `v1`).
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp[0]}.${rawBody.toString('utf8')}`)
    .digest('hex');

  const expectedBuffer = Buffer.from(expected, 'utf8');
  return signatures.some((candidate) => {
    const provided = Buffer.from(candidate, 'utf8');
    // Longueurs différentes → comparaison impossible, donc refus.
    return provided.length === expectedBuffer.length && crypto.timingSafeEqual(provided, expectedBuffer);
  });
}

/** Construit un en-tête de signature — utilisé par les tests, jamais en prod. */
export function buildSignatureHeader(
  rawBody: Buffer,
  secret: string,
  options: { timestamp?: number } = {},
): string {
  const t = options.timestamp ?? Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac('sha256', secret).update(`${t}.${rawBody.toString('utf8')}`).digest('hex');
  return `t=${t},v1=${v1}`;
}

async function flagMismatch(
  reason: string,
  details: { eventId?: string; sessionId?: string; orderId?: string | null; organizationId?: string | null; announcedOrganizationId?: string | null; expectedAmount?: number; receivedAmount?: number | null; currency?: string | null },
): Promise<StripeOutcome> {
  await audit({
    organizationId: details.organizationId ?? null,
    action: 'payment.stripe_mismatch',
    entity: 'order',
    entityId: details.orderId ?? undefined,
    meta: { reason, ...details },
  });
  return { kind: 'mismatch', reason, orderId: details.orderId ?? null };
}

async function applyPaidSession(session: StripeSessionLike, event: StripeEventLike): Promise<StripeOutcome> {
  if (session.payment_status !== 'paid') return { kind: 'ignored', reason: 'payment_status_not_paid' };

  const reference = typeof session.id === 'string' ? session.id : '';
  if (!reference.startsWith('cs_')) return { kind: 'ignored', reason: 'missing_session_id' };

  // Identifiant de commande : obligatoire, textuel et non vide. Une valeur
  // absente, vide ou faite d'espaces ne peut jamais confirmer un paiement.
  const rawOrderId = session.metadata?.orderId;
  const orderId = typeof rawOrderId === 'string' ? rawOrderId : '';
  if (orderId.trim().length === 0) {
    await audit({
      action: 'payment.stripe_unknown_order',
      entity: 'order',
      meta: { reason: 'missing_order_metadata', sessionId: reference, eventId: event.id },
    });
    return { kind: 'ignored', reason: 'missing_order_metadata' };
  }

  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) {
    await audit({ action: 'payment.stripe_unknown_order', entity: 'order', entityId: orderId, meta: { sessionId: reference, eventId: event.id } });
    return { kind: 'ignored', reason: 'order_not_found' };
  }

  // Identité de la commande — les DEUX identifiants sont obligatoires.
  // `metadata.organizationId` doit être présent, non vide et strictement égal à
  // l'organisation enregistrée de la commande. L'absence d'organisation n'est
  // jamais tolérée : un webhook sans organisation ne peut pas confirmer un
  // paiement (aucune écriture avant ces contrôles).
  const rawAnnouncedOrg = session.metadata?.organizationId;
  const announcedOrg = typeof rawAnnouncedOrg === 'string' ? rawAnnouncedOrg : '';
  if (announcedOrg.trim().length === 0) {
    return flagMismatch('organization_missing', {
      eventId: event.id, sessionId: reference, orderId: order.id, organizationId: order.organizationId,
      announcedOrganizationId: null,
      expectedAmount: order.total, receivedAmount: session.amount_total ?? null, currency: session.currency ?? null,
    });
  }
  if (announcedOrg !== order.organizationId) {
    return flagMismatch('organization_mismatch', {
      eventId: event.id, sessionId: reference, orderId: order.id, organizationId: order.organizationId,
      announcedOrganizationId: announcedOrg,
      expectedAmount: order.total, receivedAmount: session.amount_total ?? null, currency: session.currency ?? null,
    });
  }

  // Devise : GawJaay facture en XOF (sans décimale côté Stripe).
  const currency = typeof session.currency === 'string' ? session.currency.toLowerCase() : '';
  if (currency !== BILLING_CURRENCY) {
    return flagMismatch('currency_mismatch', {
      eventId: event.id, sessionId: reference, orderId: order.id, organizationId: order.organizationId,
      expectedAmount: order.total, receivedAmount: session.amount_total ?? null, currency,
    });
  }

  // Montant réellement encaissé = total recalculé serveur (à l'unité près).
  const paidAmount = typeof session.amount_total === 'number' && Number.isInteger(session.amount_total)
    ? session.amount_total
    : null;
  if (paidAmount === null || paidAmount !== order.total) {
    return flagMismatch('amount_mismatch', {
      eventId: event.id, sessionId: reference, orderId: order.id, organizationId: order.organizationId,
      expectedAmount: order.total, receivedAmount: session.amount_total ?? null, currency,
    });
  }

  // Session suivie : la référence de la session doit être celle du paiement carte
  // réellement initié par GawJaay pour cette commande. Un webhook dont la
  // référence n'est pas enregistrée ne crée ni ne confirme aucun paiement.
  const tracked = await prisma.orderPayment.findFirst({
    where: { orderId: order.id, reference, method: 'CARD' },
  });
  if (!tracked) {
    return flagMismatch('session_not_tracked', {
      eventId: event.id, sessionId: reference, orderId: order.id, organizationId: order.organizationId,
      announcedOrganizationId: announcedOrg,
      expectedAmount: order.total, receivedAmount: session.amount_total ?? null, currency,
    });
  }

  const outcome = await prisma.$transaction(async (tx: Tx): Promise<StripeOutcome> => {
    const current = await tx.order.findUnique({ where: { id: order.id } });
    // La commande a pu être annulée entre-temps : on refuse sans écrire de succès.
    if (!current) return { kind: 'ignored', reason: 'order_not_found' } as StripeOutcome;

    // `tracked` a été lu hors transaction : son état peut être obsolète. On
    // relit donc le paiement avant toute décision ou écriture.
    const currentPayment = await tx.orderPayment.findUnique({ where: { id: tracked.id } });
    if (!currentPayment) {
      return { kind: 'ignored', reason: 'payment_not_found' } as StripeOutcome;
    }
    if (currentPayment.status === 'SUCCESSFUL') {
      // Événement rejoué : aucun effet de bord, aucune double confirmation.
      return { kind: 'paid', orderId: order.id, paymentId: currentPayment.id, duplicate: true } as StripeOutcome;
    }
    if (currentPayment.status !== 'PENDING') {
      // FAILED, CANCELLED ou tout autre état ne peut pas devenir un succès ici.
      return { kind: 'ignored', reason: 'payment_not_successful' } as StripeOutcome;
    }

    // Transition conditionnelle : seul le premier webhook (PENDING → SUCCESSFUL)
    // écrit. Si une transaction concurrente a changé l'état entre la lecture et
    // cette mise à jour, on relit le paiement au lieu de présumer un succès.
    const claimed = await tx.orderPayment.updateMany({
      where: { id: currentPayment.id, status: 'PENDING' },
      data: { status: 'SUCCESSFUL', amount: paidAmount, reference },
    });
    if (claimed.count === 0) {
      const after = await tx.orderPayment.findUnique({ where: { id: currentPayment.id } });
      if (!after || after.status !== 'SUCCESSFUL') {
        return { kind: 'ignored', reason: 'payment_not_successful' } as StripeOutcome;
      }
      // Seul un succès effectivement persisté par l'autre transaction est un
      // doublon idempotent. Un paiement absent ou dans un autre état ne l'est pas.
      return { kind: 'paid', orderId: order.id, paymentId: after.id, duplicate: true } as StripeOutcome;
    }

    if (current.status === 'PENDING') {
      await transitionOrder(tx, current.organizationId, current.id, 'CONFIRMED', null, 'Paiement Stripe confirmé');
    }
    return { kind: 'paid', orderId: order.id, paymentId: currentPayment.id, duplicate: false } as StripeOutcome;
  });

  // Journalisation APRÈS validation de la transaction : une trace n'est écrite
  // que si le paiement a réellement été appliqué (et une seule fois par rejeu).
  if (outcome.kind === 'paid' && !outcome.duplicate) {
    await audit({
      organizationId: order.organizationId,
      action: 'payment.stripe_paid',
      entity: 'order',
      entityId: order.id,
      meta: { sessionId: reference, amount: paidAmount, currency, eventId: event.id },
    });
  }
  return outcome;
}

async function applyFailedSession(session: StripeSessionLike): Promise<StripeOutcome> {
  const reference = typeof session.id === 'string' ? session.id : '';
  if (!reference) return { kind: 'ignored', reason: 'missing_session_id' };
  // Idempotent : seules les lignes encore PENDING basculent, jamais un succès.
  await prisma.orderPayment.updateMany({
    where: { reference, method: 'CARD', status: 'PENDING' },
    data: { status: 'FAILED' },
  });
  return { kind: 'failed', reference };
}

/** Traite un événement Stripe déjà authentifié (signature vérifiée en amont). */
export async function handleStripeEvent(event: StripeEventLike): Promise<StripeOutcome> {
  const session = event.data?.object;
  if (!session || typeof session !== 'object') return { kind: 'ignored', reason: 'missing_session' };
  if (session.object && session.object !== 'checkout.session') {
    return { kind: 'ignored', reason: 'unsupported_object' };
  }

  if (event.type && PAID_EVENTS.has(event.type)) return applyPaidSession(session, event);
  if (event.type && FAILED_EVENTS.has(event.type)) return applyFailedSession(session);
  return { kind: 'ignored', reason: 'unsupported_event' };
}

/**
 * Point d'entrée HTTP : signature d'abord, analyse ensuite.
 * Retourne le statut à renvoyer à Stripe (`400` si la requête n'est pas
 * authentifiée, `200` sinon — y compris pour un écart de montant, qui doit être
 * rapproché à la main plutôt que rejoué indéfiniment).
 */
export async function processStripeWebhook(input: {
  rawBody: Buffer;
  signature?: string;
  secret?: string;
  now?: number;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const empty = input.rawBody.length === 0 ? Buffer.from('') : input.rawBody;
  if (empty.length === 0) {
    return { status: 400, body: { error: { code: 'INVALID_STRIPE_EVENT', message: 'Événement Stripe vide.' } } };
  }
  const validSignature = verifyStripeSignature(empty, input.signature, { secret: input.secret, now: input.now });
  if (!validSignature) {
    return { status: 400, body: { error: { code: 'INVALID_STRIPE_SIGNATURE', message: 'Signature Stripe invalide.' } } };
  }

  let event: StripeEventLike;
  try {
    event = JSON.parse(empty.toString('utf8')) as StripeEventLike;
  } catch {
    return { status: 400, body: { error: { code: 'INVALID_STRIPE_EVENT', message: 'Événement Stripe invalide.' } } };
  }

  const outcome = await handleStripeEvent(event);
  return { status: 200, body: { received: true, outcome: outcome.kind } };
}
