import { AppError } from '../lib/errors.js';
import type { Tx } from '../lib/prisma.js';
import { resolveUnitPrice } from '@gawjaay/shared';

/**
 * Offres Flash — prix promotionnel borné par une durée ou une quantité.
 *
 * Règle de concurrence : le statut d'une offre n'est modifié QUE par une mise à
 * jour conditionnelle (`updateMany … WHERE status = 'ACTIVE'`). Une lecture ne
 * doit jamais écraser un `DISABLED` posé par un marchand, ni un `EXHAUSTED` posé
 * par une vente concurrente : sinon une offre désactivée « ressuscite » pendant
 * la résolution d'un prix, ou un quota épuisé est remis en vente.
 */

/** Stock réellement disponible pour une offre (quota restant ∩ stock boutique). */
export function flashRemaining(offer: { quantityLimit: number | null; quantitySold: number }, stock: number | null) {
  const limited = offer.quantityLimit == null ? null : Math.max(0, offer.quantityLimit - offer.quantitySold);
  if (stock == null) return limited;
  return limited == null ? Math.max(0, stock) : Math.min(Math.max(0, stock), limited);
}

function statusForExpiry(offer: { quantityLimit: number | null; quantitySold: number }): 'EXHAUSTED' | 'EXPIRED' {
  return offer.quantityLimit != null && offer.quantitySold >= offer.quantityLimit ? 'EXHAUSTED' : 'EXPIRED';
}

/**
 * Marque une offre comme terminée, sans jamais toucher une offre qui n'est plus
 * ACTIVE (désactivée entre-temps par le marchand, ou déjà marquée par une autre
 * transaction). Retourne `true` si cette transaction a effectivement tranché.
 */
export async function closeFlashOffer(tx: Tx, offer: { id: string; quantityLimit: number | null; quantitySold: number }): Promise<boolean> {
  const result = await tx.flashOffer.updateMany({
    where: { id: offer.id, status: 'ACTIVE' },
    data: { status: statusForExpiry(offer) },
  });
  return result.count === 1;
}

/** Offre Flash active pour une variante dans une boutique (ou null). */
export async function getActiveFlashOffer(tx: Tx, storeId: string, variantId: string, now = new Date()) {
  const offers = await tx.flashOffer.findMany({ where: { storeId, variantId, status: 'ACTIVE' }, orderBy: { createdAt: 'desc' }, take: 5 });
  for (const offer of offers) {
    const running = (!offer.endsAt || offer.endsAt > now)
      && (offer.quantityLimit == null || offer.quantitySold < offer.quantityLimit);
    if (running) return offer;
    // Nettoyage opportuniste, conditionné à `status = 'ACTIVE'` : aucune autre
    // transaction ne peut voir son statut écrasé par cette lecture.
    await closeFlashOffer(tx, offer);
  }
  return null;
}

/** Prix effectif : le prix Flash s'il est actif ET strictement inférieur au prix normal. */
export async function effectiveUnitPrice(
  tx: Tx,
  storeId: string,
  variant: { id: string; price: number | null; product: { price: number; promoPrice: number | null } },
  now = new Date(),
) {
  const normal = resolveUnitPrice({
    variantPrice: variant.price,
    productPrice: variant.product.price,
    productPromoPrice: variant.product.promoPrice,
  }).effectivePrice;
  const flash = await getActiveFlashOffer(tx, storeId, variant.id, now);
  return flash && flash.flashPrice < normal ? { price: flash.flashPrice, flash } : { price: normal, flash: null };
}

/**
 * Consomme `quantity` unités d'une offre Flash.
 *
 * Le quota est décrémenté par une écriture conditionnelle optimiste
 * (`quantitySold` attendu), donc deux ventes simultanées ne peuvent pas vendre
 * la même dernière unité : la perdante réessaie, puis échoue explicitement.
 */
export async function consumeFlashOffer(tx: Tx, offerId: string, quantity: number) {
  if (quantity <= 0) throw AppError.badRequest('Quantité Flash invalide');
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const offer = await tx.flashOffer.findUnique({ where: { id: offerId } });
    if (!offer || offer.status !== 'ACTIVE' || (offer.endsAt && offer.endsAt <= new Date())) {
      throw AppError.conflict('Offre Flash indisponible. Actualisez.');
    }
    if (offer.quantityLimit != null && offer.quantitySold + quantity > offer.quantityLimit) {
      throw AppError.conflict('Quantité Flash restante insuffisante.');
    }
    const updated = await tx.flashOffer.updateMany({
      where: {
        id: offerId,
        status: 'ACTIVE',
        // Verrou optimiste : seul le premier écrivain avec cette valeur gagne.
        quantitySold: offer.quantitySold,
        ...(offer.endsAt ? { endsAt: { gt: new Date() } } : {}),
      },
      data: { quantitySold: { increment: quantity } },
    });
    if (updated.count === 1) {
      // Épuisement constaté après incrément : marquage conditionnel (ne touche
      // pas une offre désactivée entre-temps).
      if (offer.quantityLimit != null && offer.quantitySold + quantity >= offer.quantityLimit) {
        await closeFlashOffer(tx, { id: offer.id, quantityLimit: offer.quantityLimit, quantitySold: offer.quantitySold + quantity });
      }
      return;
    }
  }
  throw AppError.conflict('Offre Flash momentanément indisponible. Réessayez.');
}

/** Crée une Offre Flash valide (prix strictement inférieur, fin ou quota obligatoire). */
export async function createFlashOffer(
  tx: Tx,
  orgId: string,
  input: { storeId: string; variantId: string; flashPrice: number; quantityLimit?: number | null; endsAt?: Date | null },
) {
  if (input.flashPrice <= 0) throw AppError.badRequest('Le prix Flash doit être supérieur à zéro.');
  if (input.quantityLimit == null && !input.endsAt) throw AppError.badRequest('Une Offre Flash doit avoir une date de fin ou une quantité limitée.');
  if (input.quantityLimit != null && input.quantityLimit <= 0) throw AppError.badRequest('La quantité Flash doit être supérieure à zéro.');
  if (input.endsAt && input.endsAt <= new Date()) throw AppError.badRequest('La date de fin doit être dans le futur.');

  const variant = await tx.productVariant.findFirst({
    where: { id: input.variantId, isActive: true, product: { organizationId: orgId, isActive: true } },
    include: { product: true, inventories: { where: { storeId: input.storeId } } },
  });
  if (!variant) throw AppError.notFound('Variante introuvable.');
  if (!variant.inventories[0]) throw AppError.badRequest('Aucun stock réel associé à cette boutique.');

  const normal = resolveUnitPrice({
    variantPrice: variant.price,
    productPrice: variant.product.price,
    productPromoPrice: variant.product.promoPrice,
  }).effectivePrice;
  if (input.flashPrice >= normal) throw AppError.badRequest('Le prix Flash doit être strictement inférieur au prix de vente réel.');
  if (await getActiveFlashOffer(tx, input.storeId, input.variantId)) {
    throw AppError.conflict('Une Offre Flash est déjà active pour cette variante dans cette boutique.');
  }

  return tx.flashOffer.create({
    data: {
      organizationId: orgId,
      storeId: input.storeId,
      variantId: input.variantId,
      flashPrice: input.flashPrice,
      quantityLimit: input.quantityLimit ?? null,
      endsAt: input.endsAt ?? null,
      status: 'ACTIVE',
    },
  });
}
