import { AppError } from '../lib/errors.js';
import { prisma } from '../lib/prisma.js';
import { hashPassword, verifyPassword } from '../lib/password.js';
import { randomId, sha256, signAccessToken, signRefreshToken } from '../lib/tokens.js';
import { env } from '../config/env.js';
import { audit } from '../lib/audit.js';

export interface RegisterInput {
  email: string;
  password: string;
  fullName: string;
  phone?: string;
  accountType: 'BUSINESS' | 'CUSTOMER';
  organizationName?: string;
  storeName?: string;
  region?: string;
  city?: string;
}

function slugify(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'boutique';
}

async function uniqueSlug(base: string, exists: (slug: string) => Promise<boolean>): Promise<string> {
  let slug = base;
  let i = 1;
  while (await exists(slug)) {
    slug = `${base}-${i++}`;
  }
  return slug;
}

/**
 * Inscription complète (cahier §11) : compte → entreprise → première boutique → dashboard.
 * Transactionnel : si une étape échoue, rien n'est créé.
 */
export async function register(input: RegisterInput) {
  const email = input.email.trim().toLowerCase();
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) throw AppError.conflict('Un compte existe déjà avec cet email');

  const passwordHash = await hashPassword(input.password);

  const result = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: { email, passwordHash, fullName: input.fullName.trim(), phone: input.phone ?? null },
    });

    if (input.accountType === 'CUSTOMER') {
      return { user, organization: null, store: null, seller: null };
    }

    if (!input.organizationName || !input.storeName) {
      throw AppError.badRequest('Le nom de l’entreprise et de la boutique sont requis pour un compte boutique.');
    }

    const orgSlug = await uniqueSlug(slugify(input.organizationName), async (s) =>
      Boolean(await tx.organization.findUnique({ where: { slug: s } })),
    );
    const organization = await tx.organization.create({
      data: {
        name: input.organizationName.trim(),
        slug: orgSlug,
        city: input.city ?? null,
        region: input.region ?? null,
      },
    });

    const storeSlug = await uniqueSlug(slugify(input.storeName), async (s) =>
      Boolean(await tx.store.findUnique({ where: { slug: s } })),
    );
    const store = await tx.store.create({
      data: {
        organizationId: organization.id,
        name: input.storeName.trim(),
        slug: storeSlug,
        city: input.city ?? null,
        region: input.region ?? null,
        isPublic: true,
      },
    });

    await tx.membership.create({
      data: { organizationId: organization.id, userId: user.id, role: 'OWNER' },
    });
    await tx.subscription.create({
      data: { organizationId: organization.id, plan: 'FREE', status: 'ACTIVE' },
    });
    await tx.sellerProfile.create({
      data: {
        userId: user.id,
        sellerType: 'MERCHANT',
        status: 'ACTIVE',
        displayName: organization.name,
        phone: input.phone ?? null,
        organizationId: organization.id,
        city: input.city ?? null,
        region: input.region ?? null,
      },
    });

    return { user, organization, store, seller: null };
  });

  const tokens = await issueTokens(result.user.id, result.user.email, result.user.platformAdmin);
  await audit({ organizationId: result.organization?.id ?? null, userId: result.user.id, action: 'auth.register', entity: 'user', entityId: result.user.id });

  return {
    user: publicUser(result.user),
    organization: result.organization ? { id: result.organization.id, name: result.organization.name, slug: result.organization.slug } : null,
    store: result.store ? { id: result.store.id, name: result.store.name, slug: result.store.slug } : null,
    seller: null,
    ...tokens,
  };
}

export async function login(email: string, password: string) {
  const user = await prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
  // Message identique que l'email existe ou non (anti-énumération).
  if (!user || !user.isActive) throw AppError.unauthorized('Identifiants invalides');
  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) throw AppError.unauthorized('Identifiants invalides');

  // Charger les organisations dans la même requête de connexion évite un second
  // aller-retour HTTP côté navigateur (qui pouvait laisser le bouton bloqué sur
  // « Connexion… » si /organizations était lent ou indisponible).
  const memberships = await prisma.membership.findMany({
    where: { userId: user.id, isActive: true },
    include: {
      organization: {
        include: {
          stores: { select: { id: true, name: true, slug: true } },
          subscription: true,
        },
      },
    },
  });
  const organizations = memberships.map((membership) => ({
    id: membership.organization.id,
    name: membership.organization.name,
    slug: membership.organization.slug,
    role: membership.role,
    plan: membership.organization.subscription?.plan ?? 'FREE',
    stores: membership.organization.stores,
  }));

  const tokens = await issueTokens(user.id, user.email, user.platformAdmin);
  await audit({ userId: user.id, action: 'auth.login', entity: 'user', entityId: user.id });
  return { user: publicUser(user), organizations, ...tokens };
}

async function issueTokens(userId: string, email: string, platformAdmin: boolean) {
  const accessToken = signAccessToken({ sub: userId, email, platformAdmin });
  const jti = randomId();
  const refreshToken = signRefreshToken({ sub: userId, jti });
  const expiresAt = new Date(Date.now() + parseDurationMs(env.JWT_REFRESH_EXPIRES));
  await prisma.refreshToken.create({ data: { userId, tokenHash: sha256(refreshToken), expiresAt } });
  return { accessToken, refreshToken };
}

/** Rotation du refresh token : révoque l'ancien et en émet un nouveau. */
export async function refresh(oldToken: string) {
  const { verifyRefreshToken } = await import('../lib/tokens.js');
  let payload: { sub: string; jti: string };
  try {
    payload = verifyRefreshToken(oldToken);
  } catch {
    throw AppError.unauthorized('Refresh token invalide ou expiré');
  }
  const stored = await prisma.refreshToken.findUnique({ where: { tokenHash: sha256(oldToken) } });
  if (!stored || stored.userId !== payload.sub || stored.revokedAt || stored.expiresAt <= new Date()) {
    throw AppError.unauthorized('Session expirée, reconnectez-vous');
  }
  const user = await prisma.user.findUnique({ where: { id: payload.sub } });
  if (!user || !user.isActive) throw AppError.unauthorized('Compte indisponible');

  // Consommation atomique : une seule requête concurrente peut révoquer
  // ce jeton et obtenir le droit d'émettre la session suivante.
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const claimed = await tx.refreshToken.updateMany({
      where: { id: stored.id, userId: user.id, revokedAt: null, expiresAt: { gt: now } },
      data: { revokedAt: now },
    });
    if (claimed.count !== 1) {
      throw AppError.unauthorized('Session expirée, reconnectez-vous');
    }

    const accessToken = signAccessToken({ sub: user.id, email: user.email, platformAdmin: user.platformAdmin });
    const refreshToken = signRefreshToken({ sub: user.id, jti: randomId() });
    const expiresAt = new Date(now.getTime() + parseDurationMs(env.JWT_REFRESH_EXPIRES));
    await tx.refreshToken.create({ data: { userId: user.id, tokenHash: sha256(refreshToken), expiresAt } });
    return { accessToken, refreshToken };
  });
}

export async function logout(refreshToken: string) {
  await prisma.refreshToken.updateMany({
    where: { tokenHash: sha256(refreshToken), revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export async function changePassword(userId: string, current: string, next: string) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw AppError.notFound('Utilisateur introuvable');
  const ok = await verifyPassword(current, user.passwordHash);
  if (!ok) throw AppError.badRequest('Mot de passe actuel incorrect');
  const passwordHash = await hashPassword(next);
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { passwordHash } }),
    prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } }),
  ]);
  await audit({ userId, action: 'auth.change_password', entity: 'user', entityId: userId });
}

/**
 * Envoie un lien à usage unique via Resend. Le jeton brut ne quitte jamais le
 * serveur autrement que dans l'email (en test/dev uniquement, il est retourné
 * pour tester le parcours sans fournisseur externe).
 */
async function sendPasswordResetEmail(to: string, fullName: string, token: string): Promise<void> {
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM || !env.APP_PUBLIC_URL) {
    throw AppError.unavailable('La récupération du mot de passe par email n’est pas encore configurée.');
  }

  const resetUrl = new URL(`${env.APP_PUBLIC_URL.replace(/\/$/, '')}/reset-password`);
  resetUrl.searchParams.set('token', token);
  const htmlEscapes: Record<string, string> = {
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  };
  const safeName = fullName.replace(/[&<>"']/g, (char) => htmlEscapes[char] ?? char);

  let response: Response;
  try {
    response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM,
        to: [to],
        subject: 'Réinitialisation de votre mot de passe GawJaay',
        html: `<p>Bonjour ${safeName},</p><p>Vous avez demandé à réinitialiser votre mot de passe GawJaay.</p><p><a href="${resetUrl.toString()}">Choisir un nouveau mot de passe</a></p><p>Ce lien expire dans une heure et ne peut être utilisé qu’une seule fois. Si vous n’êtes pas à l’origine de cette demande, ignorez cet email.</p>`,
        text: `Bonjour ${fullName},\n\nPour choisir un nouveau mot de passe GawJaay, ouvrez ce lien : ${resetUrl.toString()}\n\nCe lien expire dans une heure et ne peut être utilisé qu’une seule fois. Si vous n’êtes pas à l’origine de cette demande, ignorez cet email.`,
      }),
    });
  } catch {
    throw AppError.unavailable('Impossible d’envoyer le message de récupération. Réessayez plus tard.');
  }
  if (!response.ok) {
    throw AppError.unavailable('Impossible d’envoyer le message de récupération. Réessayez plus tard.');
  }
}

/**
 * Anti-énumération : sans prestataire email configuré, la route échoue avant
 * toute recherche de compte (même réponse pour une adresse existante ou non).
 * En test/développement, le jeton reste disponible pour valider le flux local.
 */
export async function requestPasswordReset(email: string): Promise<{ token?: string }> {
  const emailReady = Boolean(env.RESEND_API_KEY && env.EMAIL_FROM && env.APP_PUBLIC_URL);
  if (env.NODE_ENV === 'production' && !emailReady) {
    throw AppError.unavailable('La récupération du mot de passe par email n’est pas encore configurée.');
  }

  const user = await prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
  if (!user) return {};

  // Une seule demande active par compte : l'ancien lien devient inutilisable.
  await prisma.passwordReset.updateMany({
    where: { userId: user.id, usedAt: null },
    data: { usedAt: new Date() },
  });

  const token = randomId() + randomId();
  const reset = await prisma.passwordReset.create({
    data: { userId: user.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 60 * 60 * 1000) },
  });

  if (emailReady) {
    try {
      await sendPasswordResetEmail(user.email, user.fullName, token);
    } catch {
      // Ne pas révéler l'existence d'un compte via une panne du fournisseur.
      // Le lien non livré est invalidé ; la réponse publique reste générique.
      await prisma.passwordReset.update({ where: { id: reset.id }, data: { usedAt: new Date() } });
    }
  } else if (env.NODE_ENV === 'production') {
    await prisma.passwordReset.update({ where: { id: reset.id }, data: { usedAt: new Date() } });
    throw AppError.unavailable('La récupération du mot de passe par email n’est pas encore configurée.');
  }

  await audit({ userId: user.id, action: 'auth.request_password_reset', entity: 'user', entityId: user.id });
  return env.NODE_ENV === 'production' ? {} : { token };
}

export async function resetPassword(token: string, newPassword: string) {
  const record = await prisma.passwordReset.findUnique({ where: { tokenHash: sha256(token) } });
  if (!record || record.usedAt || record.expiresAt < new Date()) {
    throw AppError.badRequest('Lien de réinitialisation invalide ou expiré');
  }
  const passwordHash = await hashPassword(newPassword);
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    // Le lien n'est marqué consommé que si son état est encore valide au
    // moment de l'écriture. Deux demandes simultanées ne peuvent réussir.
    const claimed = await tx.passwordReset.updateMany({
      where: { id: record.id, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (claimed.count !== 1) {
      throw AppError.badRequest('Lien de réinitialisation invalide ou expiré');
    }

    await tx.user.update({ where: { id: record.userId }, data: { passwordHash } });
    await tx.refreshToken.updateMany({
      where: { userId: record.userId, revokedAt: null },
      data: { revokedAt: now },
    });
  });
  await audit({ userId: record.userId, action: 'auth.reset_password', entity: 'user', entityId: record.userId });
}

function publicUser(user: { id: string; email: string; fullName: string; phone: string | null; platformAdmin: boolean }) {
  return { id: user.id, email: user.email, fullName: user.fullName, phone: user.phone, platformAdmin: user.platformAdmin };
}

/** Convertit "15m"/"7d"/"3600" en millisecondes. */
function parseDurationMs(value: string): number {
  const match = /^(\d+)([smhd])?$/.exec(value.trim());
  if (!match) return 7 * 24 * 60 * 60 * 1000;
  const n = Number(match[1]);
  switch (match[2]) {
    case 's':
      return n * 1000;
    case 'm':
      return n * 60 * 1000;
    case 'h':
      return n * 60 * 60 * 1000;
    case 'd':
      return n * 24 * 60 * 60 * 1000;
    default:
      return n * 1000;
  }
}
