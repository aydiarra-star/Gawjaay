import crypto from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app, createOrg, createProduct, resetDb, setStock } from './helpers.js';
import { prisma } from '../src/lib/prisma.js';
import { env } from '../src/config/env.js';

const original = {
  NODE_ENV: env.NODE_ENV,
  PAYTECH_MODE: env.PAYTECH_MODE,
  PAYTECH_API_KEY: env.PAYTECH_API_KEY,
  PAYTECH_API_SECRET: env.PAYTECH_API_SECRET,
  PAYTECH_API_URL: env.PAYTECH_API_URL,
  API_PUBLIC_URL: env.API_PUBLIC_URL,
  APP_PUBLIC_URL: env.APP_PUBLIC_URL,
};

function configurePayTech() {
  env.PAYTECH_MODE = 'test';
  env.PAYTECH_API_KEY = 'test-api-key';
  env.PAYTECH_API_SECRET = 'test-api-secret';
  env.PAYTECH_API_URL = 'https://paytech.sn/api';
  env.API_PUBLIC_URL = 'https://gawjaay-api.example.test';
  env.APP_PUBLIC_URL = 'https://gawjaay.example.test';
}

async function createPendingOrder() {
  const org = await createOrg('paytech-buyer');
  const product = await createProduct(org, { price: 3000 });
  await setStock(org, product.variantId, 5);
  const created = await request(app).post('/api/v1/me/orders')
    .set({ Authorization: `Bearer ${org.token}` })
    .send({
      storeId: org.storeId,
      customerName: 'Client Test',
      customerPhone: '+221770000000',
      clientRequestId: `paytech-${Date.now()}-${Math.random()}`,
      items: [{ variantId: product.variantId, quantity: 2 }],
    });
  expect(created.status).toBe(201);
  return { org, product, orderId: created.body.orderId as string };
}

function signedNotification(reference: string, amount: number) {
  const apiKey = env.PAYTECH_API_KEY!;
  const apiSecret = env.PAYTECH_API_SECRET!;
  const message = `${amount}|${reference}|${apiKey}`;
  return {
    type_event: 'sale_complete',
    ref_command: reference,
    item_price: amount,
    final_item_price: amount,
    currency: 'XOF',
    env: 'test',
    payment_method: 'Wave',
    hmac_compute: crypto.createHmac('sha256', apiSecret).update(message).digest('hex'),
  };
}

beforeEach(async () => {
  await resetDb();
  configurePayTech();
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await resetDb();
  await prisma.$disconnect();
  Object.assign(env, original);
});

describe('PayTech checkout et IPN', () => {
  it('expose PayTech seulement quand les identifiants et les URL serveur sont configurés', async () => {
    const enabled = await request(app).get('/api/v1/payments/capabilities');
    expect(enabled.status).toBe(200);
    expect(enabled.body.payTechEnabled).toBe(true);
    expect(enabled.body.methods).toContainEqual(expect.objectContaining({
      method: 'PAYTECH',
      available: true,
      provider: 'paytech',
    }));

    env.PAYTECH_MODE = 'disabled';
    const disabled = await request(app).get('/api/v1/payments/capabilities');
    expect(disabled.body.payTechEnabled).toBe(false);
  });

  it('crée une session hébergée PayTech sans exposer les clés au navigateur', async () => {
    const { org, orderId } = await createPendingOrder();
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: 1,
      token: 'provider-token',
      redirect_url: 'https://paytech.sn/payment/checkout/provider-token',
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await request(app).post('/api/v1/payments/paytech/checkout')
      .set({ Authorization: `Bearer ${org.token}` })
      .send({ orderId });

    expect(result.status).toBe(201);
    expect(result.body.checkoutUrl).toBe('https://paytech.sn/payment/checkout/provider-token');
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, options] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://paytech.sn/api/payment/request-payment');
    expect((options.headers as Record<string, string>).API_KEY).toBe('test-api-key');
    expect(JSON.stringify(result.body)).not.toContain('test-api-secret');

    const payment = await prisma.orderPayment.findFirst({ where: { orderId, method: 'PAYTECH' } });
    expect(payment).toMatchObject({ status: 'PENDING', amount: 6000 });
    const body = JSON.parse(String(options.body));
    expect(body).toMatchObject({
      item_price: 6000,
      currency: 'XOF',
      env: 'test',
      target_payment: 'Orange Money, Wave, Free Money, Wizall, Carte Bancaire',
      ipn_url: 'https://gawjaay-api.example.test/api/v1/payments/paytech/ipn',
    });
  });

  it('refuse un lien de redirection qui ne vient pas du checkout officiel PayTech', async () => {
    const { org, orderId } = await createPendingOrder();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: 1, token: 'x', redirect_url: 'https://evil.example/steal',
    }), { status: 200, headers: { 'content-type': 'application/json' } })));

    const result = await request(app).post('/api/v1/payments/paytech/checkout')
      .set({ Authorization: `Bearer ${org.token}` }).send({ orderId });
    expect(result.status).toBe(503);
    expect(await prisma.orderPayment.count({ where: { orderId, status: 'PENDING' } })).toBe(1);
  });

  it('refuse toute URL publique HTTP et tout hôte API autre que PayTech avant appel réseau', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const first = await createPendingOrder();
    env.API_PUBLIC_URL = 'http://gawjaay-api.example.test';
    const insecure = await request(app).post('/api/v1/payments/paytech/checkout')
      .set({ Authorization: `Bearer ${first.org.token}` }).send({ orderId: first.orderId });
    expect(insecure.status).toBe(503);
    expect(await prisma.orderPayment.count({ where: { orderId: first.orderId, method: 'PAYTECH' } })).toBe(0);

    const second = await createPendingOrder();
    env.API_PUBLIC_URL = 'https://gawjaay-api.example.test';
    env.PAYTECH_API_URL = 'https://evil.example/api';
    const untrustedHost = await request(app).post('/api/v1/payments/paytech/checkout')
      .set({ Authorization: `Bearer ${second.org.token}` }).send({ orderId: second.orderId });
    expect(untrustedHost.status).toBe(503);
    expect(await prisma.orderPayment.count({ where: { orderId: second.orderId, method: 'PAYTECH' } })).toBe(0);

    const third = await createPendingOrder();
    env.PAYTECH_API_URL = 'https://paytech.sn/api';
    env.NODE_ENV = 'production';
    const sandboxOnProduction = await request(app).post('/api/v1/payments/paytech/checkout')
      .set({ Authorization: `Bearer ${third.org.token}` }).send({ orderId: third.orderId });
    expect(sandboxOnProduction.status).toBe(503);
    expect(await prisma.orderPayment.count({ where: { orderId: third.orderId, method: 'PAYTECH' } })).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    env.NODE_ENV = 'test';
  });

  it('confirme le paiement une seule fois après IPN HMAC valide et décrémente le stock une seule fois', async () => {
    const { org, product, orderId } = await createPendingOrder();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: 1, token: 'provider-token',
      redirect_url: 'https://paytech.sn/payment/checkout/provider-token',
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    const checkout = await request(app).post('/api/v1/payments/paytech/checkout')
      .set({ Authorization: `Bearer ${org.token}` }).send({ orderId });
    expect(checkout.status).toBe(201);

    const reference = checkout.body.reference as string;
    const notification = signedNotification(reference, 6000);
    const first = await request(app).post('/api/v1/payments/paytech/ipn').send(notification);
    const second = await request(app).post('/api/v1/payments/paytech/ipn').send(notification);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);

    expect((await prisma.order.findUnique({ where: { id: orderId } }))?.status).toBe('CONFIRMED');
    expect((await prisma.orderPayment.findFirst({ where: { reference } }))?.status).toBe('SUCCESSFUL');
    expect((await prisma.inventory.findFirst({ where: { variantId: product.variantId } }))?.quantity).toBe(3);
  });

  it('rejette une IPN sans signature valide et une IPN dont le montant diffère', async () => {
    const { org, orderId } = await createPendingOrder();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: 1, token: 'provider-token',
      redirect_url: 'https://paytech.sn/payment/checkout/provider-token',
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    const checkout = await request(app).post('/api/v1/payments/paytech/checkout')
      .set({ Authorization: `Bearer ${org.token}` }).send({ orderId });
    expect(checkout.status).toBe(201);
    const reference = checkout.body.reference as string;

    const invalid = await request(app).post('/api/v1/payments/paytech/ipn')
      .send({ ...signedNotification(reference, 6000), hmac_compute: '0'.repeat(64) });
    expect(invalid.status).toBe(403);

    const mismatch = await request(app).post('/api/v1/payments/paytech/ipn')
      .send(signedNotification(reference, 5900));
    expect(mismatch.status).toBe(409);
    expect((await prisma.order.findUnique({ where: { id: orderId } }))?.status).toBe('PENDING');
  });

  it('rejette une tentative de paiement pour une commande appartenant à un autre client', async () => {
    const { orderId } = await createPendingOrder();
    const stranger = await createOrg('paytech-stranger');
    const result = await request(app).post('/api/v1/payments/paytech/checkout')
      .set({ Authorization: `Bearer ${stranger.token}` }).send({ orderId });
    expect(result.status).toBe(404);
  });
});
