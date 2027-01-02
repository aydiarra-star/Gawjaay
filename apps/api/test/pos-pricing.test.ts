import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, auth, createOrg, createProduct, resetDb, setStock } from './helpers.js';
import { prisma } from '../src/lib/prisma.js';

/**
 * Prix de caisse (LOT 2 / LOT 6).
 *
 * Incident couvert : `createSale` facture le prix effectif résolu par le
 * serveur (Offre Flash incluse), alors que le POS affichait le prix catalogue.
 * La caisse envoyait donc un règlement supérieur au total recalculé et le
 * serveur refusait la vente (« Le montant payé dépasse le total »).
 *
 * Correctif : `GET /inventory` expose le prix réellement facturé par boutique
 * (`price`), le prix catalogue (`normalPrice`) et l'éventuel prix Flash, et le
 * POS encaisse au prix effectif. Ces tests figent ce contrat.
 */

beforeEach(resetDb);
afterAll(async () => {
  await resetDb();
  await prisma.$disconnect();
});

describe('prix de caisse et Offres Flash', () => {
  it('expose le prix effectif facturé par le serveur dans /inventory', async () => {
    const org = await createOrg('pos');
    const { variantId } = await createProduct(org, { price: 2000 });
    await setStock(org, variantId, 10);

    const offer = await request(app)
      .post('/api/v1/flash-offers')
      .set(auth(org))
      .send({ storeId: org.storeId, variantId, flashPrice: 1500, quantityLimit: 5 });
    expect(offer.status).toBe(201);

    const inventory = await request(app).get(`/api/v1/inventory?storeId=${org.storeId}`).set(auth(org));
    expect(inventory.status).toBe(200);
    const item = inventory.body.items.find((i: { variantId: string }) => i.variantId === variantId);
    expect(item.normalPrice).toBe(2000);
    expect(item.price).toBe(1500);
    expect(item.flashPrice).toBe(1500);
  });

  it('sans Offre Flash, le prix effectif est le prix catalogue', async () => {
    const org = await createOrg('pos');
    const { variantId } = await createProduct(org, { price: 2000 });
    await setStock(org, variantId, 3);

    const inventory = await request(app).get(`/api/v1/inventory?storeId=${org.storeId}`).set(auth(org));
    const item = inventory.body.items.find((i: { variantId: string }) => i.variantId === variantId);
    expect(item.price).toBe(2000);
    expect(item.flashPrice).toBeNull();
  });

  it('encaisse au prix effectif mais refuse un règlement supérieur au total recalculé', async () => {
    const org = await createOrg('pos');
    const { variantId } = await createProduct(org, { price: 2000 });
    await setStock(org, variantId, 10);
    await request(app)
      .post('/api/v1/flash-offers')
      .set(auth(org))
      .send({ storeId: org.storeId, variantId, flashPrice: 1500, quantityLimit: 5 })
      .expect(201);

    const payload = (amount: number, clientRequestId: string) => ({
      storeId: org.storeId,
      items: [{ variantId, quantity: 1 }],
      payments: [{ method: 'CASH', amount }],
      clientRequestId,
    });

    // Ancien comportement du POS (prix catalogue) : le serveur refuse, car le
    // total réel est 1500. Aucun encaissement excédentaire n'est jamais accepté.
    const overpaid = await request(app).post('/api/v1/sales').set(auth(org)).send(payload(2000, 'pos-over-1'));
    expect(overpaid.status).toBe(400);
    expect(overpaid.body.error.message).toMatch(/dépasse le total/);

    // Nouveau comportement : la caisse encaisse le prix effectif affiché.
    const sale = await request(app).post('/api/v1/sales').set(auth(org)).send(payload(1500, 'pos-exact-1'));
    expect(sale.status).toBe(201);
    expect(sale.body.total).toBe(1500);
    expect(sale.body.remaining).toBe(0);

    const inv = await prisma.inventory.findFirst({ where: { variantId, storeId: org.storeId } });
    expect(inv?.quantity).toBe(9);
  });

  it('ne facture pas un prix Flash épuisé', async () => {
    const org = await createOrg('pos');
    const { variantId } = await createProduct(org, { price: 2000 });
    await setStock(org, variantId, 10);
    await request(app)
      .post('/api/v1/flash-offers')
      .set(auth(org))
      .send({ storeId: org.storeId, variantId, flashPrice: 1500, quantityLimit: 2 })
      .expect(201);

    // Les 2 unités en promo sont vendues au prix Flash.
    const first = await request(app)
      .post('/api/v1/sales')
      .set(auth(org))
      .send({
        storeId: org.storeId,
        items: [{ variantId, quantity: 2 }],
        payments: [{ method: 'CASH', amount: 3000 }],
        clientRequestId: 'pos-flash-2',
      });
    expect(first.status).toBe(201);
    expect(first.body.total).toBe(3000);

    // Offre épuisée : le serveur revient au prix normal, et la caisse l'affiche.
    const inventory = await request(app).get(`/api/v1/inventory?storeId=${org.storeId}`).set(auth(org));
    const item = inventory.body.items.find((i: { variantId: string }) => i.variantId === variantId);
    expect(item.price).toBe(2000);
    expect(item.flashPrice).toBeNull();

    const inventoryAfter = await prisma.inventory.findFirst({ where: { variantId, storeId: org.storeId } });
    expect(inventoryAfter?.quantity).toBe(8);
  });
});

describe('liste des Offres Flash (lecture groupée)', () => {
  it('expose la disponibilité réelle et marque les offres expirées', async () => {
    const org = await createOrg('pos');
    const active = await createProduct(org, { price: 2000 });
    const expired = await createProduct(org, { price: 4000 });
    await setStock(org, active.variantId, 3);
    await setStock(org, expired.variantId, 7);

    await request(app)
      .post('/api/v1/flash-offers')
      .set(auth(org))
      .send({ storeId: org.storeId, variantId: active.variantId, flashPrice: 1500, quantityLimit: 5 })
      .expect(201);

    // Offre dont la date de fin est dépassée (créée directement : l'API refuse
    // une date passée, ce qui est le comportement attendu à la saisie).
    await prisma.flashOffer.create({
      data: {
        organizationId: org.organizationId,
        storeId: org.storeId,
        variantId: expired.variantId,
        flashPrice: 3000,
        quantityLimit: 2,
        endsAt: new Date(Date.now() - 60_000),
        status: 'ACTIVE',
      },
    });

    const list = await request(app).get('/api/v1/flash-offers').set(auth(org));
    expect(list.status).toBe(200);
    expect(list.body.offers.length).toBe(2);

    const activeOffer = list.body.offers.find((o: { variantId: string }) => o.variantId === active.variantId);
    // Stock réel (3) plus petit que le quota restant (5).
    expect(activeOffer.available).toBe(3);
    expect(activeOffer.flashPrice).toBe(1500);

    const expiredOffer = list.body.offers.find((o: { variantId: string }) => o.variantId === expired.variantId);
    expect(expiredOffer.available).toBe(0);

    const stored = await prisma.flashOffer.findFirst({ where: { variantId: expired.variantId } });
    expect(stored?.status).toBe('EXPIRED');
  });
});
