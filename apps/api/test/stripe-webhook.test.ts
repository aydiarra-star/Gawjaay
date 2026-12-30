import crypto from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, auth, createOrg, createProduct, resetDb, setStock } from './helpers.js';
import { prisma } from '../src/lib/prisma.js';
import { env } from '../src/config/env.js';
import { buildSignatureHeader, verifyStripeSignature } from '../src/services/stripe-webhook.service.js';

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
