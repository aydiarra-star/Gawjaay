import { AppError } from './errors.js';
import { prisma } from './prisma.js';

/**
 * Références inter-tables et isolation multi-tenant.
 *
 * Une clé étrangère Prisma garantit que la ligne référencée EXISTE, pas qu'elle
 * appartient à la même organisation. Sans contrôle explicite, un marchand peut
 * donc rattacher son produit à la catégorie ou au fournisseur d'une autre
 * organisation. Conséquence réelle constatée : la fiche fournisseur
 * (`GET /suppliers/:id`) charge les achats/produits par `supplierId` ; une
 * référence inter-tenant y faisait apparaître des données d'une autre boutique.
 *
 * Ces helpers refusent ces références avant toute écriture. Message 400 (et non
 * 404) : l'appelant fournit lui-même la référence, il n'y a donc rien à dissimuler
 * — mais aucune donnée de l'autre organisation n'est renvoyée.
 */

type RefKind = 'category' | 'supplier';

const LABELS: Record<RefKind, string> = {
  category: 'Catégorie',
  supplier: 'Fournisseur',
};

/**
 * Vérifie que `id` désigne une catégorie / un fournisseur de l'organisation.
 * `null` et `undefined` sont acceptés (référence absente ou retirée).
 */
export async function assertOrganizationReference(
  kind: RefKind,
  id: string | null | undefined,
  organizationId: string,
): Promise<void> {
  if (id === null || id === undefined) return;

  const exists =
    kind === 'category'
      ? Boolean(await prisma.category.findFirst({ where: { id, organizationId }, select: { id: true } }))
      : Boolean(await prisma.supplier.findFirst({ where: { id, organizationId }, select: { id: true } }));

  if (!exists) {
    throw AppError.badRequest(`${LABELS[kind]} introuvable dans cette organisation`);
  }
}

/** Valide les références optionnelles d'un produit (catégorie, fournisseur). */
export async function assertProductReferences(
  organizationId: string,
  refs: { categoryId?: string | null; supplierId?: string | null },
): Promise<void> {
  await assertOrganizationReference('category', refs.categoryId, organizationId);
  await assertOrganizationReference('supplier', refs.supplierId, organizationId);
}
