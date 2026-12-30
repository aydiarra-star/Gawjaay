import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, auth, createOrg, createProduct, resetDb, setStock } from './helpers.js';
import { prisma } from '../src/lib/prisma.js';
import { isSafeProofUrl, PROOF_URL_MAX_LENGTH } from '../src/lib/safe-url.js';

/**
 * Preuve de livraison (`proofUrl`) — seules les adresses HTTPS publiques sont
 * acceptées. On refuse les schémas exécutables (XSS au clic) et les hôtes
 * internes (SSRF : loopback, réseaux privés, métadonnées cloud).
 */

beforeEach(resetDb);
afterAll(async () => {
  await resetDb();
  await prisma.$disconnect();
});

const SAFE = [
  'https://cdn.gawjaay.sn/preuves/commande-123.jpg',
  'https://storage.exemple.com/deliveries/photo.png?signature=abc&expires=1800000000',
  'https://s3.eu-west-1.amazonaws.com/bucket/proof.jpg',
  'https://photos.boutique.sn/livraison-.jpg',
];

const UNSAFE = [
  // Schémas dangereux ou non chiffrés
  'javascript:alert(1)',
  'JavaScript:alert(1)',
  'data:image/png;base64,iVBORw0KGgo=',
  'file:///etc/passwd',
  'ftp://exemple.com/preuve.jpg',
  'http://cdn.gawjaay.sn/preuve.jpg',
  // Hôtes internes / loopback / métadonnées
  'https://localhost/preuve.jpg',
  'https://LOCALHOST:8443/preuve.jpg',
  'https://127.0.0.1/preuve.jpg',
  'https://127.0.0.1:4000/api/v1/health',
  'https://0.0.0.0/preuve.jpg',
  'https://10.0.0.5/preuve.jpg',
  'https://192.168.1.20/preuve.jpg',
  'https://169.254.169.254/latest/meta-data/',
  'https://[::1]/preuve.jpg',
  'https://[fd00::1]/preuve.jpg',
  'https://imprimante.local/preuve.jpg',
  'https://api.internal/preuve.jpg',
  'https://intranet/preuve.jpg',
  // Identifiants dans l'URL / formes invalides
  'https://user:secret@cdn.gawjaay.sn/preuve.jpg',
  'pas une url',
  '',
  'https://cdn.gawjaay.sn/' + 'a'.repeat(PROOF_URL_MAX_LENGTH),
];

describe('isSafeProofUrl', () => {
  it.each(SAFE)('accepte %s', (url) => {
    expect(isSafeProofUrl(url)).toBe(true);
  });

  it.each(UNSAFE)('refuse %s', (url) => {
    expect(isSafeProofUrl(url)).toBe(false);
  });

  it('accepte la forme normalisée `https:///hôte` (l’URL standard la réécrit)', () => {
    // `new URL('https:///preuve.jpg')` donne `https://preuve.jpg/` : hôte public.
    expect(isSafeProofUrl('https:///preuve.jpg')).toBe(true);
  });

  it('refuse les caractères de contrôle (injection d’en-tête / nouvelle ligne)', () => {
    expect(isSafeProofUrl('https://cdn.gawjaay.sn/preuve.jpg\r\nHost: evil')).toBe(false);
    expect(isSafeProofUrl('https://cdn.gawjaay.sn/preuve.jpg\n')).toBe(false);
  });
});

describe('PATCH /deliveries/:id — preuve de livraison', () => {
  async function setupDelivery() {
    const org = await createOrg('proof');
    const { variantId } = await createProduct(org, { price: 3000, marketplaceVisible: true });
    await setStock(org, variantId, 2);
    const email = `proof.buyer.${Date.now()}@example.test`;
    const reg = await request(app).post('/api/v1/auth/register').send({
      email,
      password: 'Password123!',
      fullName: 'Acheteur Preuve',
      accountType: 'CUSTOMER',
    });
    expect(reg.status).toBe(201);
    const orderRes = await request(app)
      .post('/api/v1/me/orders')
      .set({ Authorization: `Bearer ${reg.body.accessToken as string}` })
      .send({
        storeId: org.storeId,
        customerName: 'Client Preuve',
        customerPhone: '+221770000000',
        items: [{ variantId, quantity: 1 }],
      });
    expect(orderRes.status).toBe(201);
    const delivery = await prisma.delivery.create({ data: { orderId: orderRes.body.orderId as string, status: 'PENDING' } });
    return { org, delivery };
  }

  it('enregistre une preuve HTTPS publique', async () => {
    const { org, delivery } = await setupDelivery();
    const res = await request(app)
      .patch(`/api/v1/deliveries/${delivery.id}`)
      .set(auth(org))
      .send({ status: 'DELIVERED', proofUrl: SAFE[0] });
    expect(res.status).toBe(200);
    expect(res.body.delivery.proofUrl).toBe(SAFE[0]);
    const stored = await prisma.delivery.findUniqueOrThrow({ where: { id: delivery.id } });
    expect(stored.proofUrl).toBe(SAFE[0]);
    expect(stored.deliveredAt).not.toBeNull();
  });

  it.each([
    'http://cdn.gawjaay.sn/preuve.jpg',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'https://127.0.0.1/preuve.jpg',
    'https://169.254.169.254/latest/meta-data/',
    'https://imprimante.local/preuve.jpg',
  ])('refuse %s sans rien stocker', async (proofUrl) => {
    const { org, delivery } = await setupDelivery();
    const res = await request(app).patch(`/api/v1/deliveries/${delivery.id}`).set(auth(org)).send({ proofUrl });
    expect(res.status).toBe(400);
    const stored = await prisma.delivery.findUniqueOrThrow({ where: { id: delivery.id } });
    expect(stored.proofUrl).toBeNull();
  });

  it('refuse une URL démesurément longue', async () => {
    const { org, delivery } = await setupDelivery();
    const res = await request(app)
      .patch(`/api/v1/deliveries/${delivery.id}`)
      .set(auth(org))
      .send({ proofUrl: `https://cdn.gawjaay.sn/${'a'.repeat(PROOF_URL_MAX_LENGTH)}` });
    expect(res.status).toBe(400);
  });
});
