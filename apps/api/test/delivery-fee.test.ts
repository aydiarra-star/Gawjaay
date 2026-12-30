import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, createOrg, createProduct, resetDb, setStock } from './helpers.js';
import { prisma } from '../src/lib/prisma.js';

/**
 * Frais de livraison — l'acheteur ne fixe pas le prix.
 *
 * Le sous-total est recalculé serveur (prix réels, Offres Flash incluses). Les
 * frais de livraison ne peuvent pas être fournis par l'acheteur : aucun tarif
 * n'est encore paramétré par boutique, donc le serveur facture 0 et refuse une
 * valeur non nulle. Une fois la règle commerciale arrêtée (tarif boutique,
 * grille par région ou frais fixés par le marchand), la valeur devra être
 * calculée côté serveur — voir docs/finalisation-audit-2026-12-30.md.
 */

beforeEach(resetDb);
afterAll(async () => {
  await resetDb();
  await prisma.$disconnect();
});

async function setup(prefix: string) {
  const org = await createOrg(prefix);
  const { variantId } = await createProduct(org, { price: 5000, marketplaceVisible: true });
  await setStock(org, variantId, 5);
  const email = `${prefix}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}@example.test`;
  const reg = await request(app).post('/api/v1/auth/register').send({
    email,
    password: 'Password123!',
    fullName: 'Acheteur Livraison',
    accountType: 'CUSTOMER',
  });
  expect(reg.status).toBe(201);
  return { org, variantId, token: reg.body.accessToken as string };
}

function body(org: Awaited<ReturnType<typeof setup>>, extra: Record<string, unknown> = {}) {
  return {
    storeId: org.org.storeId,
    customerName: 'Client Livraison',
    customerPhone: '+221770000000',
    items: [{ variantId: org.variantId, quantity: 1 }],
    ...extra,
  };
}

describe('frais de livraison fixés par le serveur', () => {
  it('crée une commande sans frais de livraison : total = sous-total serveur', async () => {
    const ctx = await setup('fee-none');
    const res = await request(app).post('/api/v1/me/orders').set({ Authorization: `Bearer ${ctx.token}` }).send(body(ctx));
    expect(res.status).toBe(201);
    expect(res.body.subtotal).toBe(5000);
    expect(res.body.deliveryFee).toBe(0);
    expect(res.body.total).toBe(5000);

    const order = await prisma.order.findUniqueOrThrow({ where: { id: res.body.orderId as string } });
    expect(order.deliveryFee).toBe(0);
    expect(order.total).toBe(order.subtotal);
  });

  it('accepte une valeur nulle explicite (clients existants)', async () => {
    const ctx = await setup('fee-zero');
    const res = await request(app)
      .post('/api/v1/me/orders')
      .set({ Authorization: `Bearer ${ctx.token}` })
      .send(body(ctx, { deliveryFee: 0 }));
    expect(res.status).toBe(201);
    expect(res.body.deliveryFee).toBe(0);
  });

  it.each([1, 1500, 999999])('refuse des frais de livraison imposés par l’acheteur (%i F)', async (fee) => {
    const ctx = await setup(`fee-${fee}`);
    const res = await request(app)
      .post('/api/v1/me/orders')
      .set({ Authorization: `Bearer ${ctx.token}` })
      .send(body(ctx, { deliveryFee: fee }));
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toMatch(/frais de livraison/i);
    // Aucune commande n'est créée : le refus est total, pas silencieux.
    expect(await prisma.order.count()).toBe(0);
  });

  it('refuse des frais négatifs ou non entiers', async () => {
    const ctx = await setup('fee-invalid');
    for (const fee of [-100, 12.5]) {
      const res = await request(app)
        .post('/api/v1/me/orders')
        .set({ Authorization: `Bearer ${ctx.token}` })
        .send(body(ctx, { deliveryFee: fee }));
      expect(res.status).toBe(400);
    }
    expect(await prisma.order.count()).toBe(0);
  });

  it('rejoue une commande idempotente avec des frais serveur à 0', async () => {
    const ctx = await setup('fee-idempotent');
    const key = `req-${Date.now()}`;
    const first = await request(app)
      .post('/api/v1/me/orders')
      .set({ Authorization: `Bearer ${ctx.token}` })
      .send(body(ctx, { clientRequestId: key }));
    expect(first.status).toBe(201);

    const replay = await request(app)
      .post('/api/v1/me/orders')
      .set({ Authorization: `Bearer ${ctx.token}` })
      .send(body(ctx, { clientRequestId: key }));
    expect(replay.status).toBe(200);
    expect(replay.body.deliveryFee).toBe(0);
    expect(replay.body.total).toBe(first.body.total);
    expect(await prisma.order.count()).toBe(1);
  });
});
