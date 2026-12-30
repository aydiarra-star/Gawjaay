import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, auth, createOrg, createProduct, resetDb, setStock, type TestOrg } from './helpers.js';
import { prisma } from '../src/lib/prisma.js';

/**
 * Concurrence — caisse (POS), marketplace et Offres Flash (LOT 2 / LOT 6).
 *
 * Les tests existants couvrent la survente entre deux COMMANDES marketplace et
 * le rejeu idempotent du POS. Ces tests couvrent ce qui manquait :
 *  - une vente en caisse et la confirmation d'une commande marketplace qui se
 *    disputent le même dernier article ;
 *  - plusieurs ventes simultanées sur une Offre Flash à quota limité ;
 *  - une offre désactivée par le marchand ne doit pas être « ressuscitée » par
 *    le nettoyage automatique.
 */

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

function orderBody(org: TestOrg, variantId: string, quantity = 1) {
  return {
    storeId: org.storeId,
    customerName: 'Client Course',
    customerPhone: '+221770000000',
    items: [{ variantId, quantity }],
  };
}

function posBody(org: TestOrg, variantId: string, quantity: number, amount: number, key: string) {
  return {
    storeId: org.storeId,
    items: [{ variantId, quantity }],
    payments: [{ method: 'CASH', amount }],
    clientRequestId: key,
  };
}

describe('concurrence — caisse POS contre commande marketplace', () => {
  it('stock = 1 : une seule des deux opérations réussit, le stock ne passe jamais sous zéro', async () => {
    const org = await createOrg('race');
    const buyer = await createBuyer('race-buyer');
    const { variantId } = await createProduct(org, { price: 4000, marketplaceVisible: true });
    await setStock(org, variantId, 1);

    // L'acheteur commande le dernier article (stock vérifié à la création).
    const order = await request(app)
      .post('/api/v1/me/orders')
      .set({ Authorization: `Bearer ${buyer.token}` })
      .send(orderBody(org, variantId, 1));
    expect(order.status).toBe(201);

    // Course réelle : la caisse vend l'article au comptoir au moment où le
    // marchand confirme la commande en ligne.
    const [pos, confirm] = await Promise.all([
      request(app).post('/api/v1/sales').set(auth(org)).send(posBody(org, variantId, 1, 4000, 'race-pos-1')),
      request(app).post(`/api/v1/orders/${order.body.orderId}/transition`).set(auth(org)).send({ to: 'CONFIRMED' }),
    ]);

    // Une seule des deux opérations peut consommer le dernier article. Selon
    // l'ordre d'arrivée, c'est la caisse (201) ou la confirmation de commande
    // (200) qui gagne ; l'autre est refusée en 409. Les deux issues sont
    // correctes : on n'impose pas de gagnant, on vérifie l'invariante
    // « exactement une réussite, exactement un conflit ».
    const results = [pos, confirm];
    expect(results.filter((r) => r.status < 300)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(1);

    const inventory = await prisma.inventory.findFirst({ where: { variantId, storeId: org.storeId } });
    expect(inventory?.quantity).toBe(0); // jamais -1

    // Une seule trace de sortie de stock : pas de double décrément.
    const movements = await prisma.inventoryMovement.count({
      where: { variantId, storeId: org.storeId, type: { in: ['SALE', 'ONLINE_ORDER'] } },
    });
    expect(movements).toBe(1);
  });

  it('stock = 2 : vente en caisse et commande confirmée coexistent, stock cohérent', async () => {
    const org = await createOrg('race2');
    const buyer = await createBuyer('race2-buyer');
    const { variantId } = await createProduct(org, { price: 2000, marketplaceVisible: true });
    await setStock(org, variantId, 2);

    const order = await request(app)
      .post('/api/v1/me/orders')
      .set({ Authorization: `Bearer ${buyer.token}` })
      .send(orderBody(org, variantId, 1));
    expect(order.status).toBe(201);

    const [pos, confirm] = await Promise.all([
      request(app).post('/api/v1/sales').set(auth(org)).send(posBody(org, variantId, 1, 2000, 'race2-pos-1')),
      request(app).post(`/api/v1/orders/${order.body.orderId}/transition`).set(auth(org)).send({ to: 'CONFIRMED' }),
    ]);
    expect(pos.status).toBe(201);
    expect(confirm.status).toBe(200);

    const inventory = await prisma.inventory.findFirst({ where: { variantId, storeId: org.storeId } });
    expect(inventory?.quantity).toBe(0);
  });

  it('deux ventes caisse simultanées sur le dernier article : une seule passe', async () => {
    const org = await createOrg('race3');
    const { variantId } = await createProduct(org, { price: 1500 });
    await setStock(org, variantId, 1);

    const [first, second] = await Promise.all([
      request(app).post('/api/v1/sales').set(auth(org)).send(posBody(org, variantId, 1, 1500, 'race3-pos-a')),
      request(app).post('/api/v1/sales').set(auth(org)).send(posBody(org, variantId, 1, 1500, 'race3-pos-b')),
    ]);

    expect([first.status, second.status].sort()).toEqual([201, 409]);
    const inventory = await prisma.inventory.findFirst({ where: { variantId, storeId: org.storeId } });
    expect(inventory?.quantity).toBe(0);
  });
});

describe('concurrence — Offres Flash', () => {
  it('quota = 1 : deux ventes simultanées ne vendent pas deux fois l’unité Flash', async () => {
    const org = await createOrg('flash');
    const { variantId } = await createProduct(org, { price: 2000 });
    await setStock(org, variantId, 5);
    const offer = await request(app)
      .post('/api/v1/flash-offers')
      .set(auth(org))
      .send({ storeId: org.storeId, variantId, flashPrice: 1500, quantityLimit: 1 });
    expect(offer.status).toBe(201);

    const [first, second] = await Promise.all([
      request(app).post('/api/v1/sales').set(auth(org)).send(posBody(org, variantId, 1, 1500, 'flash-race-a')),
      request(app).post('/api/v1/sales').set(auth(org)).send(posBody(org, variantId, 1, 1500, 'flash-race-b')),
    ]);

    // Une seule vente passe. La perdante est refusée en 409 (quota) ou 400 avec
    // un message explicite si l'offre a expiré entre l'affichage et l'encaissement
    // (prix recalculé au tarif normal, montant encaissé insuffisant).
    const statuses = [first.status, second.status].sort();
    expect(statuses[0]).toBe(201);
    expect([400, 409]).toContain(statuses[1]);
    const rejected = first.status === 201 ? second : first;
    expect(String(rejected.body.error?.message ?? '')).toMatch(/Flash|montant encaissé/i);

    const stored = await prisma.flashOffer.findFirst({ where: { variantId } });
    expect(stored?.quantitySold).toBe(1);
    expect(stored?.quantitySold ?? 0).toBeLessThanOrEqual(stored?.quantityLimit ?? 0);

    // Le stock n'a été décrémenté que d'une unité (transaction annulée côté perdant).
    const inventory = await prisma.inventory.findFirst({ where: { variantId, storeId: org.storeId } });
    expect(inventory?.quantity).toBe(4);
  });

  it('une offre désactivée n’est jamais réactivée par le nettoyage automatique', async () => {
    const org = await createOrg('flash2');
    const { variantId } = await createProduct(org, { price: 3000 });
    await setStock(org, variantId, 5);

    // Offre déjà expirée à la création (créée directement : l'API refuse une date passée).
    const offer = await prisma.flashOffer.create({
      data: {
        organizationId: org.organizationId,
        storeId: org.storeId,
        variantId,
        flashPrice: 2500,
        quantityLimit: 2,
        endsAt: new Date(Date.now() - 60_000),
        status: 'ACTIVE',
      },
    });

    // Le marchand la désactive explicitement.
    const disabled = await request(app).patch(`/api/v1/flash-offers/${offer.id}/disable`).set(auth(org));
    expect(disabled.status).toBe(200);
    expect(disabled.body.offer.status).toBe('DISABLED');

    // Le nettoyage (liste) et la résolution de prix (vente) passent après coup.
    await request(app).get('/api/v1/flash-offers').set(auth(org));
    const sale = await request(app).post('/api/v1/sales').set(auth(org)).send(posBody(org, variantId, 1, 3000, 'flash-disabled-1'));
    expect(sale.status).toBe(201);
    // Prix normal facturé : l'offre désactivée n'a pas été ressuscitée.
    expect(sale.body.total).toBe(3000);

    const stored = await prisma.flashOffer.findUnique({ where: { id: offer.id } });
    expect(stored?.status).toBe('DISABLED');
  });
});
