import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, auth, createOrg, resetDb } from './helpers.js';
import { prisma } from '../src/lib/prisma.js';

/**
 * Recherche du catalogue marchand (LOT 3 — comportement PostgreSQL).
 *
 * Sur SQLite (dev/test), `contains` est insensible à la casse par défaut ; sur
 * PostgreSQL (production), `LIKE` est SENSIBLE à la casse. La recherche du
 * catalogue se comportait donc différemment entre les deux environnements.
 *
 * Correctif : la recherche utilise `Product.searchName` (nom + description +
 * format normalisés en minuscules sans accents, même fonction que la
 * marketplace) avec un repli pour les produits antérieurs au backfill.
 */

beforeEach(resetDb);
afterAll(async () => {
  await resetDb();
  await prisma.$disconnect();
});

async function createNamedProduct(
  org: Awaited<ReturnType<typeof createOrg>>,
  body: { name: string; sku: string; price?: number },
): Promise<string> {
  const res = await request(app)
    .post('/api/v1/products')
    .set(auth(org))
    .send({
      name: body.name,
      sku: body.sku,
      price: body.price ?? 1000,
      purchasePrice: 500,
      variants: [{ name: 'Standard', sku: `${body.sku}-V1` }],
    });
  expect(res.status).toBe(201);
  return res.body.product.id as string;
}

async function search(org: Awaited<ReturnType<typeof createOrg>>, term: string) {
  const res = await request(app).get(`/api/v1/products?search=${encodeURIComponent(term)}`).set(auth(org));
  expect(res.status).toBe(200);
  return res.body.items as Array<{ id: string; name: string }>;
}

describe('recherche du catalogue — insensible à la casse et aux accents', () => {
  it('trouve un produit quelle que soit la casse du terme', async () => {
    const org = await createOrg('search');
    const id = await createNamedProduct(org, { name: 'Mangue Kent', sku: 'MAN-KENT-1' });

    expect((await search(org, 'mangue')).map((p) => p.id)).toContain(id);
    expect((await search(org, 'MANGUE')).map((p) => p.id)).toContain(id);
    expect((await search(org, 'Mangue')).map((p) => p.id)).toContain(id);
  });

  it('trouve un produit accentué à partir d’un terme sans accent (et inversement)', async () => {
    const org = await createOrg('search');
    const id = await createNamedProduct(org, { name: 'Élégant sac de café', sku: 'ELE-CAFE-1' });

    expect((await search(org, 'elegant')).map((p) => p.id)).toContain(id);
    expect((await search(org, 'ÉLÉGANT')).map((p) => p.id)).toContain(id);
  });

  it('trouve un SKU saisi en minuscules', async () => {
    const org = await createOrg('search');
    const id = await createNamedProduct(org, { name: 'Sac de riz parfumé', sku: 'RIZ-PARF-1' });

    expect((await search(org, 'riz-parf-1')).map((p) => p.id)).toContain(id);
  });

  it('ne renvoie jamais les produits d’une autre organisation', async () => {
    const a = await createOrg('search-a');
    const b = await createOrg('search-b');
    await createNamedProduct(b, { name: 'Mangue confidentielle', sku: 'SEC-MAN-1' });

    expect(await search(a, 'mangue')).toEqual([]);
    expect((await search(b, 'mangue')).length).toBe(1);
  });
});

describe('recherche — produits historiques (searchName NULL)', () => {
  it('reste trouvable en minuscules même avant le backfill (correspondance normalisée)', async () => {
    const org = await createOrg('search-legacy');
    const id = await createNamedProduct(org, { name: 'Mangue Kent', sku: 'LEG-MAN-1' });

    // Simule un produit créé avant l'ajout de `searchName` (colonne encore NULL).
    await prisma.product.update({ where: { id }, data: { searchName: null } });

    // Sur PostgreSQL, `contains` est sensible à la casse : sans variantes de
    // casse, « mangue » ne retrouverait pas « Mangue Kent ».
    expect((await search(org, 'mangue')).map((p) => p.id)).toContain(id);
    expect((await search(org, 'Mangue Kent')).map((p) => p.id)).toContain(id);

    // Le backfill (migration 20261230_backfill_product_search_name) est couvert
    // par `test/search-backfill.test.ts`.
  });
});
