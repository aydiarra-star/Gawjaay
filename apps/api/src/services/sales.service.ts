import { AppError } from '../lib/errors.js';
import type { Tx } from '../lib/prisma.js';
import { applyStockChange } from './inventory.service.js';
import { effectiveUnitPrice, consumeFlashOffer } from './flash-offers.service.js';

export interface SaleLineInput {
  variantId: string;
  quantity: number;
}

export interface CreateSaleInput {
  storeId: string;
  userId: string;
  customerId?: string | null;
  items: SaleLineInput[];
  /** Remise globale en FCFA. */
  discount?: number;
  /** Paiements encaissés (méthode + montant). Un crédit laisse un reste dû. */
  payments: Array<{ method: string; amount: number }>;
  /** Clé d'idempotence générée par le client (POS). */
  clientRequestId?: string | null;
}

interface SaleSummary {
  saleId: string;
  subtotal: number;
  discount: number;
  total: number;
  paid: number;
  remaining: number;
  replayed?: boolean;
}

function summarizeSale(sale: {
  id: string;
  subtotal: number;
  discount: number;
  total: number;
  status: string;
  payments: Array<{ amount: number; status: string; method: string }>;
}): SaleSummary {
  const paid = sale.payments
    .filter((p) => p.status === 'SUCCESSFUL')
    .reduce((sum, p) => sum + p.amount, 0);
  return {
    saleId: sale.id,
    subtotal: sale.subtotal,
    discount: sale.discount,
    total: sale.total,
    paid,
    remaining: Math.max(0, sale.total - paid),
    replayed: true,
  };
}

export async function createSale(tx: Tx, orgId: string, input: CreateSaleInput) {
  if (input.items.length === 0) throw AppError.badRequest('La vente doit contenir au moins un article');

  const clientRequestId = input.clientRequestId?.trim() || null;
  if (clientRequestId) {
    const existing = await tx.sale.findFirst({
      where: { storeId: input.storeId, clientRequestId },
      include: { payments: true, items: true },
    });
    if (existing) {
      const sameItems = (a: Array<{ variantId: string; quantity: number }>, b: Array<{ variantId: string; quantity: number }>) => {
        const normalize = (items: Array<{ variantId: string; quantity: number }>) =>
          items.map((item) => ({ variantId: item.variantId, quantity: item.quantity }))
            .sort((x, y) => x.variantId.localeCompare(y.variantId) || x.quantity - y.quantity);
        return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
      };
      const samePayments = (a: Array<{ method: string; amount: number }>, b: Array<{ method: string; amount: number }>) => {
        const normalize = (payments: Array<{ method: string; amount: number }>) =>
          payments.filter((p) => Math.round(p.amount) > 0)
            .map((p) => ({ method: p.method, amount: Math.round(p.amount) }))
            .sort((x, y) => x.method.localeCompare(y.method) || x.amount - y.amount);
        return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
      };
      const existingPayments = existing.payments
        .filter((p) => p.status === 'SUCCESSFUL')
        .map((p) => ({ method: p.method, amount: p.amount }));
      if (
        existing.customerId !== (input.customerId ?? null) ||
        existing.discount !== Math.max(0, Math.round(input.discount ?? 0)) ||
        !sameItems(existing.items, input.items) ||
        !samePayments(existingPayments, input.payments)
      ) {
        throw AppError.conflict('Cette clé de requête POS est déjà utilisée pour une vente différente', {
          clientRequestId,
          saleId: existing.id,
        });
      }
      return summarizeSale(existing);
    }
  }

  const variantIds = input.items.map((i) => i.variantId);
  if (input.customerId) {
    const customer = await tx.customer.findFirst({ where: { id: input.customerId, organizationId: orgId } });
    if (!customer) throw AppError.badRequest('Client introuvable dans cette organisation');
  }

  if (input.payments.some((p) => p.method === 'CREDIT')) {
    throw AppError.badRequest('Le crédit est créé automatiquement pour le reste dû ; utilisez un règlement réel pour les paiements encaissés.');
  }

  const variants = await tx.productVariant.findMany({
    where: { id: { in: variantIds }, product: { organizationId: orgId } },
    include: { product: true },
  });
  const byId = new Map(variants.map((v) => [v.id, v]));

  let subtotal = 0;
  const lines = [] as Array<{
    variantId: string;
    name: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
    unitCost: number;
    packaging: string;
    format: string | null;
    flashOfferId: string | null;
  }>;

  for (const item of input.items) {
    const variant = byId.get(item.variantId);
    if (!variant) throw AppError.badRequest(`Variante inconnue: ${item.variantId}`);
    const quantity = Math.round(item.quantity);
    if (quantity <= 0) throw AppError.badRequest('Quantité invalide');

    const resolved = await effectiveUnitPrice(tx, input.storeId, variant);
    const unitPrice = resolved.price;
    const lineTotal = unitPrice * quantity;
    subtotal += lineTotal;

    lines.push({
      variantId: variant.id,
      name: variant.name,
      quantity,
      unitPrice,
      lineTotal,
      unitCost: variant.product.purchasePrice ?? 0,
      packaging: variant.product.packaging,
      format: variant.product.format,
      flashOfferId: resolved.flash?.id ?? null,
    });
  }

  const discount = Math.max(0, Math.round(input.discount ?? 0));
  if (discount > subtotal) throw AppError.badRequest('La remise dépasse le sous-total');
  const total = subtotal - discount;

  const paid = input.payments.reduce((sum, p) => sum + Math.max(0, Math.round(p.amount)), 0);
  if (paid > total) throw AppError.badRequest('Le montant payé dépasse le total');

  // Flash Offer et stock sont consommés dans la même transaction : toute erreur
  // ultérieure annule les deux, sans vente partiellement enregistrée.
  for (const line of lines) {
    if (line.flashOfferId) await consumeFlashOffer(tx, line.flashOfferId, line.quantity);
  }

  const sale = await tx.sale.create({
    data: {
      storeId: input.storeId,
      userId: input.userId,
      customerId: input.customerId ?? null,
      subtotal,
      discount,
      total,
      status: 'COMPLETED',
      clientRequestId,
    },
  });

  for (const line of lines) {
    const { packaging, format, ...saleItem } = line;
    void packaging;
    void format;
    await tx.saleItem.create({ data: { saleId: sale.id, ...saleItem } });
    await applyStockChange(tx, {
      storeId: input.storeId,
      variantId: line.variantId,
      quantity: line.quantity,
      type: 'SALE',
      userId: input.userId,
      reference: sale.id,
    });
  }

  for (const payment of input.payments) {
    const amount = Math.max(0, Math.round(payment.amount));
    if (amount <= 0) continue;
    await tx.salePayment.create({
      data: { saleId: sale.id, amount, method: payment.method, status: 'SUCCESSFUL' },
    });
  }

  const remaining = total - paid;
  if (remaining > 0) {
    if (!input.customerId) {
      // Message explicite : le cas le plus fréquent n'est pas une vente à crédit
      // volontaire mais un écart entre le prix affiché en caisse et le prix
      // recalculé par le serveur (Offre Flash terminée entre-temps, prix changé).
      throw AppError.badRequest(
        `Le montant encaissé (${paid} F) ne couvre pas le total recalculé (${total} F). `
        + 'Actualisez les prix de la caisse, ou sélectionnez un client pour vendre à crédit.',
        { paid, total, remaining },
      );
    }
    await tx.salePayment.create({
      data: { saleId: sale.id, amount: remaining, method: 'CREDIT', status: 'PENDING' },
    });
  }

  return { saleId: sale.id, subtotal, discount, total, paid, remaining, lines, replayed: false };
}

export async function saleOutstanding(tx: Tx, saleId: string): Promise<number> {
  const sale = await tx.sale.findUnique({ where: { id: saleId }, include: { payments: true } });
  if (!sale) throw AppError.notFound('Vente introuvable');
  const paid = sale.payments
    .filter((p) => p.status === 'SUCCESSFUL')
    .reduce((sum, p) => sum + p.amount, 0);
  return Math.max(0, sale.total - paid);
}

export async function collectSalePayment(
  tx: Tx,
  orgId: string,
  saleId: string,
  payment: { method: string; amount: number },
) {
  const sale = await tx.sale.findFirst({
    where: { id: saleId, store: { organizationId: orgId } },
    include: { payments: true },
  });
  if (!sale) throw AppError.notFound('Vente introuvable');

  const outstanding = await saleOutstanding(tx, saleId);
  if (payment.method === 'CREDIT') throw AppError.badRequest('Un règlement de crédit ne peut pas être enregistré comme encaissement.');
  const amount = Math.round(payment.amount);
  if (amount <= 0) throw AppError.badRequest('Montant invalide');
  if (amount > outstanding) throw AppError.badRequest('Le montant dépasse le reste dû');

  await tx.salePayment.create({
    data: { saleId, amount, method: payment.method, status: 'SUCCESSFUL' },
  });
  return { outstanding: outstanding - amount };
}

export async function refundSale(
  tx: Tx,
  orgId: string,
  saleId: string,
  userId: string | null,
  note?: string,
) {
  const sale = await tx.sale.findFirst({
    where: { id: saleId, store: { organizationId: orgId } },
    include: { items: true },
  });
  if (!sale) throw AppError.notFound('Vente introuvable');
  if (sale.status === 'REFUNDED') throw AppError.conflict('Cette vente a déjà été remboursée');

  for (const item of sale.items) {
    await applyStockChange(tx, {
      storeId: sale.storeId,
      variantId: item.variantId,
      quantity: item.quantity,
      type: 'RETURN',
      userId,
      reference: sale.id,
      note: note ?? 'Remboursement vente',
    });
  }

  // Reverse the financial state as well as the stock state. A refunded sale
  // must never keep successful payments looking collectible, and an outstanding
  // CREDIT must not survive after the underlying sale has been reversed.
  await tx.salePayment.updateMany({
    where: { saleId: sale.id, status: 'SUCCESSFUL' },
    data: { status: 'REFUNDED' },
  });
  await tx.salePayment.updateMany({
    where: { saleId: sale.id, method: 'CREDIT', status: 'PENDING' },
    data: { status: 'CANCELLED' },
  });

  await tx.sale.update({
    where: { id: sale.id },
    data: { status: 'REFUNDED', refundedAt: new Date() },
  });

  return { saleId: sale.id, status: 'REFUNDED', restockedItems: sale.items.length };
}
