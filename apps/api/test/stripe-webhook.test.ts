import crypto from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, auth, createOrg, createProduct, resetDb, setStock } from './helpers.js';
import { prisma } from '../src/lib/prisma.js';
import { env } from '../src/config/env.js';
import { buildSignatureHeader, handleStripeEvent, verifyStripeSignature } from '../src/services/stripe-webhook.service.js';
import { transitionOrder } from '../src/services/orders.service.js';

/**
 * Webhook Stripe — vérifications de sécurité (aucun paiement réel).
 *
 * Les événements sont construits et signés en local avec le secret de test
 * (`STRIPE_WEBHOOK_SECRET` de `vitest.config.ts`) : aucun appel réseau vers
 * Stripe, aucune carte, aucun encaissement.
 *
 * Ce qui est vérifié :
 *   - signature absente / invalide / rejouée hors fenêtre → refus ;
 *   - montant encaissé ≠ total serveur → jamais `SUCCESSFUL` ;
 *   - devise ≠ XOF → jamais `SUCCESSFUL` ;
 *   - commande inconnue ou organisation incohérente → aucun paiement réussi ;
 *   - événement répété → un seul paiement, une seule confirmation ;
 *   - événement d'échec → paiement `FAILED`, idempotent.
 */

const SECRET = env.STRIPE_WEBHOOK_SECRET as string;

beforeEach(resetDb);
afterAll(async () => {
  await resetDb();
  await prisma.$disconnect();
});

async function createBuyer(prefix: string) {
  const email = `${prefix}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}@example.test`;
  const res = await request(app).post('/api/v1/auth/register').send({
    email,
    password: 'Password123!',
    fullName: `Acheteur ${prefix}`,
    accountType: 'CUSTOMER',
  });
  expect(res.status).toBe(201);
  return { token: res.body.accessToken as string };
}

/** Commande marketplace réelle (stock et prix posés par l'API). */
async function createOrder(prefix: string, options: { price?: number; quantity?: number } = {}) {
  const org = await createOrg(prefix);
  const { variantId } = await createProduct(org, { price: options.price ?? 5000, marketplaceVisible: true });
  const quantity = options.quantity ?? 1;
  await setStock(org, variantId, quantity + 2);
  const buyer = await createBuyer(`${prefix}-buyer`);
  const res = await request(app)
    .post('/api/v1/me/orders')
    .set({ Authorization: `Bearer ${buyer.token}` })
    .send({
      storeId: org.storeId,
      customerName: 'Client Stripe',
      customerPhone: '+221770000000',
      items: [{ variantId, quantity }],
    });
  expect(res.status).toBe(201);
  const order = await prisma.order.findUniqueOrThrow({ where: { id: res.body.orderId as string } });
  return { org, order, variantId };
}

/** Session Stripe telle que l'aurait produite `POST /payments/stripe/checkout`. */
function stripeSession(order: { id: string; organizationId: string; total: number }, overrides: Record<string, unknown> = {}) {
  return {
    object: 'checkout.session',
    id: 'cs_test_gawjaay_0001',
    payment_status: 'paid',
    amount_total: order.total,
    currency: 'xof',
    metadata: { orderId: order.id, organizationId: order.organizationId },
    ...overrides,
  };
}

function stripeEvent(type: string, session: Record<string, unknown>, id = 'evt_test_0001') {
  return { id, type, data: { object: session } };
}

async function postWebhook(
  event: unknown,
  options: { secret?: string; timestamp?: number; signature?: string; rawBody?: string } = {},
) {
  const raw = options.rawBody ?? JSON.stringify(event);
  const signature = options.signature
    ?? buildSignatureHeader(Buffer.from(raw), options.secret ?? SECRET, { timestamp: options.timestamp });
  // Le corps est envoyé tel quel (chaîne) : la signature porte sur ces octets
  // exacts, comme dans la requête réelle de Stripe.
  return request(app)
    .post('/api/v1/payments/stripe/webhook')
    .set('Content-Type', 'application/json')
    .set('stripe-signature', signature)
    .send(raw);
}

/** Paiement carte en attente, comme après la création de la session Stripe. */
async function pendingCardPayment(order: { id: string; total: number }, reference = 'cs_test_gawjaay_0001') {
  return prisma.orderPayment.create({
    data: { orderId: order.id, amount: order.total, method: 'CARD', status: 'PENDING', reference },
  });
}

/**
 * Injecte une transition concurrente juste avant l'UPDATE conditionnel du webhook.
 * L'UPDATE d'origine est ensuite réellement exécuté : il doit donc retourner
 * `count = 0`, et le code sous test doit relire l'état persisté.
 */
async function withClaimInterleaving(
  competingTransition: (tx: any) => Promise<void>,
  run: () => Promise<void>,
): Promise<void> {
  const originalTransaction = prisma.$transaction;
  (prisma as any).$transaction = async (callback: any) => {
    return originalTransaction.call(prisma, async (tx: any) => {
      const updateMany = tx.orderPayment.updateMany.bind(tx.orderPayment);
      let injected = false;
      tx.orderPayment.updateMany = async (args: any) => {
        if (!injected) {
          injected = true;
          await competingTransition(tx);
        }
        return updateMany(args);
      };
      return callback(tx);
    });
  };
  try {
    await run();
  } finally {
    // Prisma expose cette méthode via son prototype : la restaurer comme
    // propriété propre avec `mockRestore` masquerait la fonction d'origine.
    (prisma as any).$transaction = originalTransaction;
  }
}

/** Simule les effets d'un autre webhook qui a réellement confirmé le paiement. */
async function completePaymentConcurrently(
  tx: any,
  order: { id: string; organizationId: string; total: number },
  payment: { id: string; reference: string | null },
): Promise<void> {
  await tx.orderPayment.update({
    where: { id: payment.id },
    data: { status: 'SUCCESSFUL', amount: order.total, reference: payment.reference },
  });
  await transitionOrder(tx, order.organizationId, order.id, 'CONFIRMED', null, 'Paiement Stripe concurrent');
  await tx.auditLog.create({
    data: {
      organizationId: order.organizationId,
      action: 'payment.stripe_paid',
      entity: 'order',
      entityId: order.id,
      meta: JSON.stringify({ sessionId: payment.reference, concurrent: true }),
    },
  });
}

/**
 * Vérifie qu'un webhook refusé n'a laissé AUCUNE trace de succès :
 * paiement toujours PENDING, aucun paiement SUCCESSFUL, commande non confirmée,
 * et une trace d'audit `payment.stripe_mismatch` portant la raison attendue.
 */
async function expectRefusedWithoutSuccess(orderId: string, paymentId: string, reason: string) {
  const payment = await prisma.orderPayment.findUniqueOrThrow({ where: { id: paymentId } });
  expect(payment.status).toBe('PENDING');
  expect(await prisma.orderPayment.count({ where: { orderId, status: 'SUCCESSFUL' } })).toBe(0);

  const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
  expect(order.status).toBe('PENDING');
  expect(await prisma.orderEvent.count({ where: { orderId, toStatus: 'CONFIRMED' } })).toBe(0);

  const log = await prisma.auditLog.findFirst({
    where: { action: 'payment.stripe_mismatch', entityId: orderId },
    orderBy: { createdAt: 'desc' },
  });
  expect(log, 'une trace d’audit doit être écrite').not.toBeNull();
  expect(String(log?.meta ?? '')).toContain(reason);
}

describe('signature Stripe', () => {
  const body = Buffer.from('{"type":"ping"}');
  const now = 1_800_000_000_000;

  it('accepte une signature valide récente', () => {
    const header = buildSignatureHeader(body, SECRET, { timestamp: Math.floor(now / 1000) });
    expect(verifyStripeSignature(body, header, { now })).toBe(true);
  });

  it('refuse une signature absente, malformée ou calculée avec un autre secret', () => {
    expect(verifyStripeSignature(body, undefined, { now })).toBe(false);
    expect(verifyStripeSignature(body, 'garbage', { now })).toBe(false);
    expect(verifyStripeSignature(body, 't=1', { now })).toBe(false);
    expect(verifyStripeSignature(body, 'v1=abc', { now })).toBe(false);
    const other = buildSignatureHeader(body, 'whsec_autre_secret', { timestamp: Math.floor(now / 1000) });
    expect(verifyStripeSignature(body, other, { now })).toBe(false);
  });

  it('refuse un corps modifié après signature', () => {
    const header = buildSignatureHeader(body, SECRET, { timestamp: Math.floor(now / 1000) });
    const tampered = Buffer.from('{"type":"paid"}');
    expect(verifyStripeSignature(tampered, header, { now })).toBe(false);
  });

  it('refuse un horodatage hors de la fenêtre de tolérance (rejeu)', () => {
    const old = buildSignatureHeader(body, SECRET, { timestamp: Math.floor(now / 1000) - 3600 });
    expect(verifyStripeSignature(body, old, { now })).toBe(false);
  });

  it('accepte une rotation de secret (plusieurs signatures v1)', () => {
    const timestamp = Math.floor(now / 1000);
    const good = crypto.createHmac('sha256', SECRET).update(`${timestamp}.${body.toString('utf8')}`).digest('hex');
    const header = `t=${timestamp},v1=${'0'.repeat(64)},v1=${good}`;
    expect(verifyStripeSignature(body, header, { now })).toBe(true);
  });

  it('refuse tout si aucun secret n’est configuré', () => {
    const header = buildSignatureHeader(body, '', { timestamp: Math.floor(now / 1000) });
    expect(verifyStripeSignature(body, header, { now, secret: '' })).toBe(false);
  });
});

describe('webhook Stripe — paiement conforme', () => {
  it('marque le paiement réussi au montant réellement encaissé et confirme la commande', async () => {
    const { order } = await createOrder('stripe-ok');
    const payment = await pendingCardPayment(order);

    const res = await postWebhook(stripeEvent('checkout.session.completed', stripeSession(order)));
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe('paid');

    const stored = await prisma.orderPayment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(stored.status).toBe('SUCCESSFUL');
    expect(stored.amount).toBe(order.total);
    expect(stored.reference).toBe('cs_test_gawjaay_0001');

    const confirmed = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(confirmed.status).toBe('CONFIRMED');

    const paidLogs = await prisma.auditLog.count({ where: { action: 'payment.stripe_paid', entityId: order.id } });
    expect(paidLogs).toBe(1);
  });

  it('accepte `checkout.session.async_payment_succeeded` (paiement différé)', async () => {
    const { order } = await createOrder('stripe-async');
    await pendingCardPayment(order);
    const res = await postWebhook(stripeEvent('checkout.session.async_payment_succeeded', stripeSession(order)));
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe('paid');
  });
});

describe('webhook Stripe — montants et devises non conformes', () => {
  it('refuse un montant inférieur au total de la commande', async () => {
    const { order } = await createOrder('stripe-under');
    const payment = await pendingCardPayment(order);

    const res = await postWebhook(stripeEvent('checkout.session.completed', stripeSession(order, { amount_total: order.total - 500 })));
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe('mismatch');

    const stored = await prisma.orderPayment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(stored.status).toBe('PENDING');
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.status).toBe('PENDING');
    expect(await prisma.auditLog.count({ where: { action: 'payment.stripe_mismatch' } })).toBe(1);
  });

  it('refuse un montant supérieur au total de la commande', async () => {
    const { order } = await createOrder('stripe-over');
    const payment = await pendingCardPayment(order);
    const res = await postWebhook(stripeEvent('checkout.session.completed', stripeSession(order, { amount_total: order.total + 1 })));
    expect(res.body.outcome).toBe('mismatch');
    expect((await prisma.orderPayment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('PENDING');
  });

  it('refuse un montant absent ou non entier', async () => {
    const { order } = await createOrder('stripe-missing-amount');
    await pendingCardPayment(order);
    for (const amount of [null, undefined, '5000', 5000.5]) {
      const res = await postWebhook(stripeEvent('checkout.session.completed', stripeSession(order, { amount_total: amount })));
      expect(res.status).toBe(200);
      expect(res.body.outcome).toBe('mismatch');
    }
    expect(await prisma.orderPayment.count({ where: { orderId: order.id, status: 'SUCCESSFUL' } })).toBe(0);
  });

  it('refuse une devise différente de XOF', async () => {
    const { order } = await createOrder('stripe-currency');
    const payment = await pendingCardPayment(order);
    const res = await postWebhook(stripeEvent('checkout.session.completed', stripeSession(order, { currency: 'eur' })));
    expect(res.body.outcome).toBe('mismatch');
    expect((await prisma.orderPayment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('PENDING');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PENDING');
  });
});

describe('webhook Stripe — identité de la commande', () => {
  it('ignore une commande inconnue sans écrire de paiement', async () => {
    const { order } = await createOrder('stripe-unknown');
    const session = stripeSession(order, { metadata: { orderId: 'order_inexistant', organizationId: order.organizationId } });
    const res = await postWebhook(stripeEvent('checkout.session.completed', session));
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe('ignored');
    expect(await prisma.orderPayment.count({ where: { status: 'SUCCESSFUL' } })).toBe(0);
  });

  it('refuse une organisation annoncée incohérente avec la commande', async () => {
    const { order } = await createOrder('stripe-org');
    const payment = await pendingCardPayment(order);
    const session = stripeSession(order, { metadata: { orderId: order.id, organizationId: 'org_autre' } });
    const res = await postWebhook(stripeEvent('checkout.session.completed', session));
    expect(res.body.outcome).toBe('mismatch');
    expect((await prisma.orderPayment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('PENDING');
  });

  it('ignore un événement sans metadata de commande', async () => {
    const { order } = await createOrder('stripe-no-metadata');
    const session = stripeSession(order, { metadata: null });
    const res = await postWebhook(stripeEvent('checkout.session.completed', session));
    expect(res.body.outcome).toBe('ignored');
    expect(await prisma.orderPayment.count({ where: { status: 'SUCCESSFUL' } })).toBe(0);
  });

  it('ignore un paiement non confirmé (`payment_status` ≠ paid)', async () => {
    const { order } = await createOrder('stripe-unpaid');
    const payment = await pendingCardPayment(order);
    const res = await postWebhook(stripeEvent('checkout.session.completed', stripeSession(order, { payment_status: 'unpaid' })));
    expect(res.body.outcome).toBe('ignored');
    expect((await prisma.orderPayment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('PENDING');
  });
});

describe('webhook Stripe — organisation obligatoire (identité stricte)', () => {
  it('refuse un webhook sans metadata.organizationId', async () => {
    const { order } = await createOrder('stripe-org-missing');
    const payment = await pendingCardPayment(order);
    const session = stripeSession(order, { metadata: { orderId: order.id } });

    const res = await postWebhook(stripeEvent('checkout.session.completed', session));
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe('mismatch');
    // Réponse HTTP minimale : aucun identifiant ni détail interne.
    expect(Object.keys(res.body).sort()).toEqual(['outcome', 'received']);

    await expectRefusedWithoutSuccess(order.id, payment.id, 'organization_missing');
  });

  it('refuse un webhook dont metadata.organizationId est une chaîne vide', async () => {
    const { order } = await createOrder('stripe-org-empty');
    const payment = await pendingCardPayment(order);
    const session = stripeSession(order, { metadata: { orderId: order.id, organizationId: '' } });

    const res = await postWebhook(stripeEvent('checkout.session.completed', session));
    expect(res.body.outcome).toBe('mismatch');
    await expectRefusedWithoutSuccess(order.id, payment.id, 'organization_missing');
  });

  it('refuse un webhook dont metadata.organizationId ne contient que des espaces', async () => {
    const { order } = await createOrder('stripe-org-blank');
    const payment = await pendingCardPayment(order);
    const session = stripeSession(order, { metadata: { orderId: order.id, organizationId: '   ' } });

    const res = await postWebhook(stripeEvent('checkout.session.completed', session));
    expect(res.body.outcome).toBe('mismatch');
    await expectRefusedWithoutSuccess(order.id, payment.id, 'organization_missing');
  });

  it('refuse un webhook dont metadata.organizationId désigne une autre organisation', async () => {
    const { order } = await createOrder('stripe-org-wrong');
    const payment = await pendingCardPayment(order);
    const session = stripeSession(order, { metadata: { orderId: order.id, organizationId: 'org_autre_organisation' } });

    const res = await postWebhook(stripeEvent('checkout.session.completed', session));
    expect(res.body.outcome).toBe('mismatch');
    await expectRefusedWithoutSuccess(order.id, payment.id, 'organization_mismatch');
  });

  it('refuse un webhook qui utilise l’organisation d’une AUTRE commande', async () => {
    const first = await createOrder('stripe-org-cross-a');
    const second = await createOrder('stripe-org-cross-b');
    const payment = await pendingCardPayment(first.order);
    // Métadonnées cohérentes entre elles… mais pas avec la commande visée.
    const session = stripeSession(first.order, {
      metadata: { orderId: first.order.id, organizationId: second.order.organizationId },
    });

    const res = await postWebhook(stripeEvent('checkout.session.completed', session));
    expect(res.body.outcome).toBe('mismatch');
    await expectRefusedWithoutSuccess(first.order.id, payment.id, 'organization_mismatch');
    // Aucune commande de l'autre organisation n'a été touchée.
    expect((await prisma.order.findUniqueOrThrow({ where: { id: second.order.id } })).status).toBe('PENDING');
    expect(await prisma.orderPayment.count({ where: { orderId: second.order.id, status: 'SUCCESSFUL' } })).toBe(0);
  });

  it('accepte uniquement une organisation strictement identique', async () => {
    const { order } = await createOrder('stripe-org-exact');
    const payment = await pendingCardPayment(order);
    const session = stripeSession(order, { metadata: { orderId: order.id, organizationId: order.organizationId } });

    const res = await postWebhook(stripeEvent('checkout.session.completed', session));
    expect(res.body.outcome).toBe('paid');

    const stored = await prisma.orderPayment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(stored.status).toBe('SUCCESSFUL');
    expect(stored.amount).toBe(order.total);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('CONFIRMED');
    expect(await prisma.auditLog.count({ where: { action: 'payment.stripe_mismatch', entityId: order.id } })).toBe(0);
  });
});

describe('webhook Stripe — identifiants et session stricts', () => {
  it('ne confirme rien sans metadata.orderId', async () => {
    const { order } = await createOrder('stripe-no-order-id');
    const payment = await pendingCardPayment(order);
    const session = stripeSession(order, { metadata: { organizationId: order.organizationId } });

    const res = await postWebhook(stripeEvent('checkout.session.completed', session));
    expect(res.body.outcome).toBe('ignored');
    expect((await prisma.orderPayment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('PENDING');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PENDING');
    expect(await prisma.orderPayment.count({ where: { orderId: order.id, status: 'SUCCESSFUL' } })).toBe(0);
  });

  it('ne confirme rien avec un metadata.orderId vide', async () => {
    const { order } = await createOrder('stripe-empty-order-id');
    const payment = await pendingCardPayment(order);
    const session = stripeSession(order, { metadata: { orderId: '', organizationId: order.organizationId } });

    const res = await postWebhook(stripeEvent('checkout.session.completed', session));
    expect(res.body.outcome).toBe('ignored');
    expect((await prisma.orderPayment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('PENDING');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PENDING');
  });

  it('refuse une session dont la référence n’est pas celle suivie dans OrderPayment', async () => {
    const { order } = await createOrder('stripe-untracked-session');
    const payment = await pendingCardPayment(order, 'cs_test_suivie');
    // Même commande, montant et organisation corrects, mais autre session Stripe.
    const session = stripeSession(order, { id: 'cs_test_non_suivie' });

    const res = await postWebhook(stripeEvent('checkout.session.completed', session));
    expect(res.body.outcome).toBe('mismatch');
    await expectRefusedWithoutSuccess(order.id, payment.id, 'session_not_tracked');
    // Aucun paiement inventé pour l'autre session.
    expect(await prisma.orderPayment.count({ where: { orderId: order.id } })).toBe(1);
  });

  it('refuse une commande sans aucun paiement carte suivi', async () => {
    const { order } = await createOrder('stripe-no-payment-row');
    const res = await postWebhook(stripeEvent('checkout.session.completed', stripeSession(order)));
    expect(res.body.outcome).toBe('mismatch');
    expect(await prisma.orderPayment.count({ where: { orderId: order.id } })).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PENDING');
    const log = await prisma.auditLog.findFirst({ where: { action: 'payment.stripe_mismatch', entityId: order.id } });
    expect(String(log?.meta ?? '')).toContain('session_not_tracked');
  });
});

describe('webhook Stripe — rejeu et idempotence', () => {
  it('un événement répété ne duplique pas le paiement ni la confirmation', async () => {
    const { order } = await createOrder('stripe-replay');
    await pendingCardPayment(order);
    const event = stripeEvent('checkout.session.completed', stripeSession(order));

    const first = await postWebhook(event);
    const second = await postWebhook(event);
    const third = await postWebhook(event);

    expect(first.body.outcome).toBe('paid');
    expect(second.status).toBe(200);
    expect(third.status).toBe(200);

    const payments = await prisma.orderPayment.findMany({ where: { orderId: order.id } });
    expect(payments).toHaveLength(1);
    expect(payments[0].status).toBe('SUCCESSFUL');

    const confirmations = await prisma.orderEvent.count({ where: { orderId: order.id, toStatus: 'CONFIRMED' } });
    expect(confirmations).toBe(1);
    // Une seule trace de paiement réussi, même après trois webhooks.
    expect(await prisma.auditLog.count({ where: { action: 'payment.stripe_paid', entityId: order.id } })).toBe(1);
  });

  it('un paiement déjà réussi n’est jamais rétrogradé par un événement d’échec', async () => {
    const { order } = await createOrder('stripe-no-downgrade');
    await pendingCardPayment(order);
    await postWebhook(stripeEvent('checkout.session.completed', stripeSession(order)));
    await postWebhook(stripeEvent('checkout.session.expired', stripeSession(order, { payment_status: 'unpaid' }), 'evt_expired'));
    const payments = await prisma.orderPayment.findMany({ where: { orderId: order.id } });
    expect(payments).toHaveLength(1);
    expect(payments[0].status).toBe('SUCCESSFUL');
  });

  it('un événement d’échec est idempotent', async () => {
    const { order } = await createOrder('stripe-failed');
    const payment = await pendingCardPayment(order);
    const event = stripeEvent('checkout.session.expired', stripeSession(order, { payment_status: 'unpaid' }));
    await postWebhook(event);
    await postWebhook(event);
    const stored = await prisma.orderPayment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(stored.status).toBe('FAILED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PENDING');
  });
});

describe('webhook Stripe — concurrence de la réclamation', () => {
  it('ne produit aucun succès si le paiement passe à FAILED avant la réclamation', async () => {
    const { order } = await createOrder('stripe-race-failed');
    const payment = await pendingCardPayment(order);

    await withClaimInterleaving(
      async (tx) => {
        // Interleaving : une transaction concurrente échoue le paiement avant
        // que le webhook ne tente sa transition PENDING → SUCCESSFUL.
        await tx.orderPayment.update({ where: { id: payment.id }, data: { status: 'FAILED' } });
      },
      async () => {
        const outcome = await handleStripeEvent(
          stripeEvent('checkout.session.completed', stripeSession(order)),
        );
        expect(outcome).toEqual({ kind: 'ignored', reason: 'payment_not_successful' });
      },
    );

    expect((await prisma.orderPayment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('FAILED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PENDING');
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, toStatus: 'CONFIRMED' } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: 'payment.stripe_paid', entityId: order.id } })).toBe(0);
  });

  it('traite comme doublon un paiement SUCCESSFUL persisté par une autre transaction', async () => {
    const { order } = await createOrder('stripe-race-success');
    const payment = await pendingCardPayment(order);

    await withClaimInterleaving(
      async (tx) => completePaymentConcurrently(tx, order, payment),
      async () => {
        const outcome = await handleStripeEvent(
          stripeEvent('checkout.session.completed', stripeSession(order)),
        );
        expect(outcome).toEqual({ kind: 'paid', orderId: order.id, paymentId: payment.id, duplicate: true });
      },
    );

    expect((await prisma.orderPayment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('SUCCESSFUL');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('CONFIRMED');
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, toStatus: 'CONFIRMED' } })).toBe(1);
    // L'audit du paiement concurrent est conservé, sans second audit de succès.
    expect(await prisma.auditLog.count({ where: { action: 'payment.stripe_paid', entityId: order.id } })).toBe(1);
  });

  it('ne produit aucun faux succès si le paiement disparaît après l’échec de la réclamation', async () => {
    const { order } = await createOrder('stripe-race-missing');
    const payment = await pendingCardPayment(order);

    await withClaimInterleaving(
      async (tx) => {
        // Interleaving : la ligne est supprimée avant le UPDATE conditionnel.
        await tx.orderPayment.delete({ where: { id: payment.id } });
      },
      async () => {
        const outcome = await handleStripeEvent(
          stripeEvent('checkout.session.completed', stripeSession(order)),
        );
        expect(outcome).toEqual({ kind: 'ignored', reason: 'payment_not_successful' });
      },
    );

    expect(await prisma.orderPayment.findUnique({ where: { id: payment.id } })).toBeNull();
    expect(await prisma.orderPayment.count({ where: { orderId: order.id, status: 'SUCCESSFUL' } })).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PENDING');
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, toStatus: 'CONFIRMED' } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: 'payment.stripe_paid', entityId: order.id } })).toBe(0);
  });

  it('ne rétrograde pas un paiement déjà SUCCESSFUL par un événement d’échec', async () => {
    const { order } = await createOrder('stripe-race-no-downgrade');
    const payment = await pendingCardPayment(order);

    // Le succès est persisté par une transaction concurrente pendant la course.
    await withClaimInterleaving(
      async (tx) => completePaymentConcurrently(tx, order, payment),
      async () => {
        const outcome = await handleStripeEvent(
          stripeEvent('checkout.session.completed', stripeSession(order)),
        );
        expect(outcome).toMatchObject({ kind: 'paid', duplicate: true });
      },
    );

    const failure = await handleStripeEvent(
      stripeEvent(
        'checkout.session.async_payment_failed',
        stripeSession(order, { payment_status: 'unpaid' }),
        'evt_async_failed',
      ),
    );
    expect(failure).toEqual({ kind: 'failed', reference: 'cs_test_gawjaay_0001' });

    expect((await prisma.orderPayment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('SUCCESSFUL');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('CONFIRMED');
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, toStatus: 'CONFIRMED' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'payment.stripe_paid', entityId: order.id } })).toBe(1);
  });
});

describe('webhook Stripe — requêtes non authentifiées', () => {
  it('refuse une signature invalide sans rien écrire', async () => {
    const { order } = await createOrder('stripe-badsig');
    const payment = await pendingCardPayment(order);
    const res = await postWebhook(stripeEvent('checkout.session.completed', stripeSession(order)), { signature: 't=1,v1=deadbeef' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_STRIPE_SIGNATURE');
    expect((await prisma.orderPayment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('PENDING');
  });

  it('refuse un rejeu d’événement hors fenêtre horaire', async () => {
    const { order } = await createOrder('stripe-old');
    await pendingCardPayment(order);
    const raw = JSON.stringify(stripeEvent('checkout.session.completed', stripeSession(order)));
    const stale = buildSignatureHeader(Buffer.from(raw), SECRET, { timestamp: Math.floor(Date.now() / 1000) - 3600 });
    const res = await postWebhook(null, { rawBody: raw, signature: stale });
    expect(res.status).toBe(400);
    expect(await prisma.orderPayment.count({ where: { orderId: order.id, status: 'SUCCESSFUL' } })).toBe(0);
  });

  it('refuse un corps vide', async () => {
    const res = await request(app)
      .post('/api/v1/payments/stripe/webhook')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 't=1,v1=deadbeef')
      .send('');
    expect(res.status).toBe(400);
  });
});
