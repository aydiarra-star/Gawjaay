import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, auth, createOrg, createProduct, resetDb, setStock } from './helpers.js';
import { prisma } from '../src/lib/prisma.js';

/**
 * Isolation des RÉFÉRENCES inter-tables (LOT 1).
 *
 * Une clé étrangère Prisma garantit que la ligne visée existe, pas qu'elle
 * appartient à la même organisation. Ces tests figent les contrôles ajoutés :
 *  - un produit ne peut référencer qu'une catégorie / un fournisseur de son
 *    organisation ;
 *  - un achat ne peut référencer qu'un fournisseur de son organisation ;
 *  - une catégorie ne peut être rattachée qu'à une catégorie parente de son
 *    organisation, et jamais à elle-même ;
 *  - la fiche fournisseur ne renvoie jamais les données d'une autre organisation
 *    (défense en profondeur, même si une référence incohérente existait déjà).
 */

beforeEach(resetDb);
afterAll(async () => {
  await resetDb();
  await prisma.$disconnect();
});

async function createCategory(org: Awaited<ReturnType<typeof createOrg>>, name: string): Promise<string> {
  const res = await request(app).post('/api/v1/categories').set(auth(org)).send({ name });
  expect(res.status).toBe(201);
  return res.body.category.id as string;
}

async function createSupplier(org: Awaited<ReturnType<typeof createOrg>>, name: string): Promise<string> {
  const res = await request(app).post('/api/v1/suppliers').set(auth(org)).send({ name });
  expect(res.status).toBe(201);
  return res.body.supplier.id as string;
}

function productPayload(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Sac de riz',
    sku: `SKU-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    purchasePrice: 1000,
    price: 1500,
    variants: [{ name: 'Standard', sku: `V-${Date.now()}-${Math.random().toString(36).slice(2, 7)}` }],
    ...overrides,
  };
}

describe('isolation des références — produits', () => {
  it('refuse une catégorie appartenant à une autre organisation', async () => {
    const a = await createOrg('refs-a');
    const b = await createOrg('refs-b');
    const foreignCategory = await createCategory(b, 'Céréales B');

    const res = await request(app)
      .post('/api/v1/products')
      .set(auth(a))
      .send(productPayload({ categoryId: foreignCategory }));

    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/Catégorie introuvable dans cette organisation/);
    expect(await prisma.product.count({ where: { organizationId: a.organizationId } })).toBe(0);
  });

  it('refuse un fournisseur appartenant à une autre organisation', async () => {
    const a = await createOrg('refs-a');
    const b = await createOrg('refs-b');
    const foreignSupplier = await createSupplier(b, 'Grossiste B');

    const res = await request(app)
      .post('/api/v1/products')
      .set(auth(a))
      .send(productPayload({ supplierId: foreignSupplier }));

    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/Fournisseur introuvable dans cette organisation/);
    expect(await prisma.product.count({ where: { organizationId: a.organizationId } })).toBe(0);
  });

  it('refuse une référence inter-tenant lors de la mise à jour d’un produit', async () => {
    const a = await createOrg('refs-a');
    const b = await createOrg('refs-b');
    const foreignSupplier = await createSupplier(b, 'Grossiste B');
    const { productId } = await createProduct(a);

    const res = await request(app)
      .patch(`/api/v1/products/${productId}`)
      .set(auth(a))
      .send({ supplierId: foreignSupplier });

    expect(res.status).toBe(400);
    const product = await prisma.product.findUnique({ where: { id: productId } });
    expect(product?.supplierId).toBeNull();
  });

  it('accepte une catégorie et un fournisseur de son organisation', async () => {
    const a = await createOrg('refs-a');
    const categoryId = await createCategory(a, 'Céréales A');
    const supplierId = await createSupplier(a, 'Grossiste A');

    const res = await request(app)
      .post('/api/v1/products')
      .set(auth(a))
      .send(productPayload({ categoryId, supplierId }));

    expect(res.status).toBe(201);
    expect(res.body.product.categoryId).toBe(categoryId);
    expect(res.body.product.supplierId).toBe(supplierId);
  });
});

describe('isolation des références — achats et catégories', () => {
  it('refuse un achat rattaché au fournisseur d’une autre organisation', async () => {
    const a = await createOrg('refs-a');
    const b = await createOrg('refs-b');
    const foreignSupplier = await createSupplier(b, 'Grossiste B');
    const { variantId } = await createProduct(a);

    const res = await request(app)
      .post('/api/v1/purchases')
      .set(auth(a))
      .send({
        supplierId: foreignSupplier,
        storeId: a.storeId,
        items: [{ variantId, quantity: 5, unitCost: 900 }],
      });

    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/Fournisseur introuvable dans cette organisation/);
    expect(await prisma.purchase.count({ where: { organizationId: a.organizationId } })).toBe(0);
  });

  it('refuse une catégorie parente d’une autre organisation et l’auto-référence', async () => {
    const a = await createOrg('refs-a');
    const b = await createOrg('refs-b');
    const foreignParent = await createCategory(b, 'Parent B');

    const crossTenant = await request(app)
      .post('/api/v1/categories')
      .set(auth(a))
      .send({ name: 'Enfant A', parentId: foreignParent });
    expect(crossTenant.status).toBe(400);

    const own = await createCategory(a, 'Parent A');
    const selfParent = await request(app)
      .patch(`/api/v1/categories/${own}`)
      .set(auth(a))
      .send({ parentId: own });
    expect(selfParent.status).toBe(400);
    expect(selfParent.body.error.message).toMatch(/sa propre catégorie parente/);
  });
});

describe('isolation des références — fiche fournisseur', () => {
  it('ne renvoie jamais les produits et achats d’une autre organisation', async () => {
    const a = await createOrg('refs-a');
    const b = await createOrg('refs-b');

    // Données réelles de B : un produit et un achat rattachés à SON fournisseur.
    const supplierB = await createSupplier(b, 'Grossiste B');
    const bProduct = await createProduct(b, { price: 3000 });
    await prisma.product.update({
      where: { id: bProduct.productId },
      data: { supplierId: supplierB, name: 'Produit confidentiel B' },
    });
    await request(app)
      .post('/api/v1/purchases')
      .set(auth(b))
      .send({ supplierId: supplierB, storeId: b.storeId, items: [{ variantId: bProduct.variantId, quantity: 3, unitCost: 2500 }] })
      .expect(201);

    // B consulte sa fiche : ses propres données sont bien là.
    const own = await request(app).get(`/api/v1/suppliers/${supplierB}`).set(auth(b));
    expect(own.status).toBe(200);
    expect(own.body.supplier.purchases.length).toBe(1);

    // A ne peut pas atteindre cette fiche du tout (404, pas de divulgation).
    const other = await request(app).get(`/api/v1/suppliers/${supplierB}`).set(auth(a));
    expect(other.status).toBe(404);
    expect(other.body.supplier).toBeUndefined();
  });
});

describe('isolation des références — transfert de stock', () => {
  it('refuse de transférer la variante d’une autre organisation', async () => {
    const a = await createOrg('refs-a');
    const b = await createOrg('refs-b');
    const foreign = await createProduct(b, { price: 2500 });
    const own = await createProduct(a, { price: 1500 });

    // Deux boutiques de A, pour que le transfert soit structurellement valide.
    // (Créée hors API : le plan FREE limite à une boutique, ce n'est pas le sujet ici.)
    const secondStore = await prisma.store.create({
      data: { organizationId: a.organizationId, name: 'Boutique secondaire', slug: `secondaire-${Date.now()}` },
    });

    const res = await request(app)
      .post('/api/v1/inventory/transfer')
      .set(auth(a))
      .send({ fromStoreId: a.storeId, toStoreId: secondStore.id, variantId: foreign.variantId, quantity: 1 });

    expect(res.status).toBe(404);
    expect(res.body.error.message).toMatch(/Variante introuvable/);
    // Aucune ligne de stock n'a été créée pour la variante d'une autre organisation.
    expect(await prisma.inventory.count({ where: { variantId: foreign.variantId } })).toBe(0);

    // Le transfert d'une variante légitime reste possible.
    await setStock(a, own.variantId, 5);
    const ok = await request(app)
      .post('/api/v1/inventory/transfer')
      .set(auth(a))
      .send({ fromStoreId: a.storeId, toStoreId: secondStore.id, variantId: own.variantId, quantity: 2 });
    expect(ok.status).toBe(200);
  });
});
