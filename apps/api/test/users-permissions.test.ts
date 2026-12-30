import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, auth, createOrg, resetDb } from './helpers.js';
import { prisma } from '../src/lib/prisma.js';

/**
 * Permissions (LOT 4) — un seul propriétaire par organisation.
 *
 * Règle produit : le rôle OWNER n'est attribué qu'à la création du compte.
 * `POST /users` l'appliquait déjà ; `PATCH /users/:membershipId` ne le
 * contrôlait pas, ce qui permettait à un ADMIN (qui possède `users:manage`) de
 * s'auto-promouvoir OWNER ou de désactiver l'adhésion du propriétaire.
 */

beforeEach(resetDb);
afterAll(async () => {
  await resetDb();
  await prisma.$disconnect();
});

/** Crée un membre actif de l'organisation avec le rôle donné ; renvoie son adhésion. */
async function addMember(
  org: Awaited<ReturnType<typeof createOrg>>,
  email: string,
  role: 'ADMIN' | 'MANAGER' | 'VENDEUR' | 'STOCK',
): Promise<string> {
  const res = await request(app)
    .post('/api/v1/users')
    .set(auth(org))
    .send({ email, fullName: `Membre ${role}`, password: 'Password123!', role });
  expect(res.status).toBe(201);
  return res.body.membershipId as string;
}

describe('permissions — rôle propriétaire', () => {
  it('refuse de promouvoir un membre au rôle OWNER', async () => {
    const org = await createOrg('perm');
    const membershipId = await addMember(org, 'admin.perm@example.test', 'ADMIN');

    const res = await request(app)
      .patch(`/api/v1/users/${membershipId}`)
      .set(auth(org))
      .send({ role: 'OWNER' });

    expect(res.status).toBe(403);
    expect(res.body.error.message).toMatch(/un seul propriétaire est autorisé/);
    const membership = await prisma.membership.findUnique({ where: { id: membershipId } });
    expect(membership?.role).toBe('ADMIN');
  });

  it('refuse qu’un ADMIN s’auto-promouve OWNER', async () => {
    const org = await createOrg('perm');
    const adminEmail = 'self.perm@example.test';
    const membershipId = await addMember(org, adminEmail, 'ADMIN');

    // L'ADMIN se connecte avec son propre compte.
    const login = await request(app).post('/api/v1/auth/login').send({ email: adminEmail, password: 'Password123!' });
    expect(login.status).toBe(200);
    const adminHeaders = {
      Authorization: `Bearer ${login.body.accessToken}`,
      'x-organization-id': org.organizationId,
    };

    const res = await request(app)
      .patch(`/api/v1/users/${membershipId}`)
      .set(adminHeaders)
      .send({ role: 'OWNER' });

    expect(res.status).toBe(403);
    const membership = await prisma.membership.findUnique({ where: { id: membershipId } });
    expect(membership?.role).toBe('ADMIN');
  });

  it('refuse de désactiver l’adhésion du propriétaire', async () => {
    const org = await createOrg('perm');
    const owner = await prisma.membership.findFirst({
      where: { organizationId: org.organizationId, userId: org.userId },
    });
    expect(owner?.role).toBe('OWNER');

    const res = await request(app)
      .patch(`/api/v1/users/${owner!.id}`)
      .set(auth(org))
      .send({ isActive: false });

    expect(res.status).toBe(403);
    expect(res.body.error.message).toMatch(/propriétaire ne peut pas être désactivé/);
    const after = await prisma.membership.findUnique({ where: { id: owner!.id } });
    expect(after?.isActive).toBe(true);
  });

  it('autorise la modification des autres rôles et la réactivation', async () => {
    const org = await createOrg('perm');
    const membershipId = await addMember(org, 'vendeur.perm@example.test', 'VENDEUR');

    const promote = await request(app)
      .patch(`/api/v1/users/${membershipId}`)
      .set(auth(org))
      .send({ role: 'MANAGER' });
    expect(promote.status).toBe(200);

    const disable = await request(app)
      .patch(`/api/v1/users/${membershipId}`)
      .set(auth(org))
      .send({ isActive: false });
    expect(disable.status).toBe(200);

    const enable = await request(app)
      .patch(`/api/v1/users/${membershipId}`)
      .set(auth(org))
      .send({ isActive: true });
    expect(enable.status).toBe(200);
  });
});
