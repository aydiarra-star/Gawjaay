import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { MANUAL_SETTLEMENT_METHODS, PAYMENT_METHOD_LABELS, formatPackaging, isPaymentMethod, type PackagingType, type PaymentMethod } from '@gawjaay/shared';
import { api, ApiError } from '../lib/api';
import { useApi } from '../lib/useApi';
import { formatXOF, packagingLine } from '../lib/format';
import { useStore } from '../context/StoreContext';
import { useAuth } from '../context/AuthContext';
import { getUser } from '../lib/session';
import { deletePosCartDraft, loadPosCartDraft, savePosCartDraft } from '../lib/posDraftStorage';
import { Alert, Card, EmptyState, PageHead, Spinner } from '../components/ui';
import { ProductThumb } from '../components/product';

interface StockItem {
  storeId: string;
  storeName: string;
  variantId: string;
  sku: string;
  productId: string;
  productName: string;
  variantName: string;
  packaging: PackagingType;
  format: string | null;
  hasImage: boolean;
  quantity: number;
  threshold: number;
  low: boolean;
  out: boolean;
  /** Prix réellement facturé par le serveur (Offre Flash incluse). */
  price: number;
  normalPrice: number;
  flashPrice: number | null;
}

interface Product {
  id: string;
  name: string;
  price: number;
  packaging: PackagingType;
  format: string | null;
  hasImage: boolean;
  imageUrl: string | null;
  variants: Array<{ id: string; name: string; sku: string }>;
}

/** Identifiant unique de tentative d'encaissement (idempotence POS). */
function newCheckoutId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random()}`;
}

export function PosPage() {
  const { storeId } = useStore();
  const { user, organizationId } = useAuth();
  const draftUserId = user?.id ?? getUser()?.id ?? null;
  const draftScopeKey = draftUserId && organizationId && storeId
    ? JSON.stringify([draftUserId, organizationId, storeId])
    : null;
  const [hydratedDraftScope, setHydratedDraftScope] = useState<string | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const products = useApi<{ items: Product[] }>(() => api.get('/products?pageSize=100'), []);
  const stock = useApi<{ items: StockItem[] }>(
    () => api.get(`/inventory${storeId ? `?storeId=${storeId}` : ''}`),
    [storeId],
  );

  const [cart, setCart] = useState<Record<string, { productId: string; variantId: string; name: string; price: number; quantity: number; packaging: PackagingType; hasImage: boolean; imageUrl: string | null }>>({});
  const [customerId, setCustomerId] = useState('');
  const [payMethod, setPayMethod] = useState<PaymentMethod>('CASH');
  const [paidAmount, setPaidAmount] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Clé d'idempotence du panier courant. Créée via une ref pour être lisible
  // de façon synchrone dans `checkout` (un `useState` ne serait pas encore à
  // jour juste après `setCheckoutId` lors d'un double clic / retry réseau).
  // Elle n'est renouvelée qu'APRÈS un succès confirmé : un retry suite à un
  // timeout réseau rejoue donc la même clé (pas de double vente).
  const checkoutIdRef = useRef<string | null>(null);
  const skipNextDraftSaveRef = useRef(false);
  if (checkoutIdRef.current === null) {
    checkoutIdRef.current = newCheckoutId();
  }


  // Restaure uniquement le brouillon du compte, de l'organisation et de la boutique actifs.
  useEffect(() => {
    let active = true;
    setHydratedDraftScope(null);
    if (!draftScopeKey || !draftUserId || !organizationId || !storeId) {
      setCart({});
      setCustomerId('');
      setPaidAmount('');
      setPayMethod('CASH');
      return () => { active = false; };
    }

    const scope = { userId: draftUserId, organizationId, storeId };
    void loadPosCartDraft(scope).then((draft) => {
      if (!active) return;
      setCart(draft?.cart ?? {});
      setCustomerId(draft?.customerId ?? '');
      setPayMethod(isPaymentMethod(draft?.payMethod) ? draft.payMethod : 'CASH');
      setPaidAmount(draft?.paidAmount ?? '');
      setHydratedDraftScope(draftScopeKey);
    }).catch((err: unknown) => {
      if (!active) return;
      setError(err instanceof Error ? err.message : 'Impossible de restaurer le brouillon de caisse.');
      // Ne pas bloquer toute la caisse si IndexedDB est indisponible : démarrer
      // avec un panier vide et laisser l'utilisateur continuer sans persistance.
      setCart({});
      setCustomerId('');
      setPayMethod('CASH');
      setPaidAmount('');
      setHydratedDraftScope(draftScopeKey);
    });

    return () => { active = false; };
  }, [draftScopeKey, draftUserId, organizationId, storeId]);

  // La sauvegarde commence seulement après l'hydratation du bon périmètre.
  useEffect(() => {
    if (skipNextDraftSaveRef.current) {
      skipNextDraftSaveRef.current = false;
      return;
    }
    if (!draftScopeKey || hydratedDraftScope !== draftScopeKey || !draftUserId || !organizationId || !storeId) return;
    void savePosCartDraft({
      userId: draftUserId,
      organizationId,
      storeId,
      cart,
      customerId,
      payMethod,
      paidAmount,
    }).catch((err: unknown) => {
      setError(err instanceof Error ? err.message : 'Impossible de sauvegarder le brouillon de caisse.');
    });
  }, [draftScopeKey, hydratedDraftScope, draftUserId, organizationId, storeId, cart, customerId, payMethod, paidAmount]);

  const customers = useApi<{ customers: Array<{ id: string; name: string }> }>(() => api.get('/customers'), []);

  const quantityByVariant = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of stock.data?.items ?? []) map.set(item.variantId, item.quantity);
    return map;
  }, [stock.data]);

  // Prix effectif par variante, calculé PAR LE SERVEUR (Offre Flash incluse).
  // La caisse ne doit jamais facturer un montant différent du total recalculé
  // côté serveur : sinon le règlement dépasse le total et la vente est refusée.
  const priceByVariant = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of stock.data?.items ?? []) map.set(item.variantId, item.price);
    return map;
  }, [stock.data]);

  const priceFor = (variantId: string, fallback: number): number => priceByVariant.get(variantId) ?? fallback;

  // Les prix du panier suivent les prix serveur (rechargement du stock après une
  // vente, une offre Flash terminée ou une erreur 409). Aucun écart silencieux
  // entre ce qui est affiché et ce qui sera encaissé.
  useEffect(() => {
    if (!stock.data) return;
    setCart((current) => {
      let changed = false;
      const next = { ...current };
      for (const line of Object.values(current)) {
        const serverPrice = priceByVariant.get(line.variantId);
        if (serverPrice != null && serverPrice !== line.price) {
          next[line.variantId] = { ...line, price: serverPrice };
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [priceByVariant, stock.data]);

  const lines = Object.values(cart);
  // Toujours le prix SERVEUR : le panier ne doit jamais facturer un montant que
  // le serveur ne reconnaît pas (Offre Flash terminée, prix modifié entre-temps).
  const subtotal = lines.reduce((s, l) => s + priceFor(l.variantId, l.price) * l.quantity, 0);
  const paid = payMethod === 'CREDIT' ? Number(paidAmount || 0) : subtotal;
  const remaining = Math.max(0, subtotal - paid);

  const filtered = (products.data?.items ?? []).filter((p) =>
    search.trim() ? p.name.toLowerCase().includes(search.trim().toLowerCase()) : true,
  );

  // Arrivée depuis une fiche produit (« Vendre ») : on pré-remplit le panier.
  const deepLinkProduct = searchParams.get('product');
  useEffect(() => {
    if (!deepLinkProduct || !products.data) return;
    const product = products.data.items.find((p) => p.id === deepLinkProduct);
    const variant = product?.variants[0];
    if (product && variant) {
      setCart((c) => ({
        ...c,
        [variant.id]: {
          productId: product.id,
          variantId: variant.id,
          name: `${product.name} — ${variant.name}`,
          price: priceFor(variant.id, product.price),
          quantity: c[variant.id]?.quantity ?? 1,
          packaging: product.packaging,
          hasImage: product.hasImage,
          imageUrl: product.imageUrl,
        },
      }));
    }
    setSearchParams((prev) => {
      prev.delete('product');
      return prev;
    }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLinkProduct, products.data]);

  function addToCart(product: Product, variantId: string, variantName: string) {
    const available = quantityByVariant.get(variantId) ?? 0;
    const current = cart[variantId]?.quantity ?? 0;
    if (current + 1 > available) {
      setError(`Stock insuffisant pour « ${product.name} » (${formatPackaging(available, product.packaging)} disponible).`);
      return;
    }
    setError(null);
    setCart((c) => ({
      ...c,
      [variantId]: {
        productId: product.id,
        variantId,
        name: `${product.name} — ${variantName}`,
        price: priceFor(variantId, product.price),
        quantity: current + 1,
        packaging: product.packaging,
        hasImage: product.hasImage,
        imageUrl: product.imageUrl,
      },
    }));
  }

  function removeLine(variantId: string) {
    setCart((c) => {
      const next = { ...c };
      delete next[variantId];
      return next;
    });
  }

  async function checkout() {
    setError(null);
    setSuccess(null);
    if (!storeId) {
      setError('Aucune boutique active.');
      return;
    }
    if (lines.length === 0) {
      setError('Le panier est vide.');
      return;
    }
    if (payMethod === 'CREDIT' && !customerId) {
      setError('Une vente à crédit nécessite un client identifié.');
      return;
    }
    setBusy(true);
    try {
      const payments =
        payMethod === 'CREDIT'
          ? paid > 0
            ? [{ method: 'CASH', amount: paid }]
            : []
          : [{ method: payMethod, amount: subtotal }];
      const res = await api.post<{ total: number; remaining: number }>('/sales', {
        storeId,
        customerId: customerId || undefined,
        items: lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })),
        payments,
        // Identifiant idempotent par tentative d'encaissement : un double clic ou
        // un retry réseau renvoie la même vente au lieu d'en créer une seconde.
        clientRequestId: checkoutIdRef.current,
      });
      setSuccess(`Vente enregistrée : ${formatXOF(res.total)}${res.remaining > 0 ? ` (reste dû ${formatXOF(res.remaining)})` : ''}.`);
      skipNextDraftSaveRef.current = true;
      setCart({});
      setPaidAmount('');
      setCustomerId('');
      if (draftUserId && organizationId && storeId) {
        void deletePosCartDraft({ userId: draftUserId, organizationId, storeId }).catch(() => {
          // La vente est déjà confirmée côté serveur : ne pas la présenter comme échouée si le nettoyage local échoue.
        });
      }
      checkoutIdRef.current = newCheckoutId(); // nouvelle clé pour la vente suivante
      stock.reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Vente impossible');
      // Le serveur est l'autorité : si le prix ou le stock a changé, on recharge
      // pour réafficher immédiatement les valeurs réelles (aucun prix deviné).
      stock.reload();
    } finally {
      setBusy(false);
    }
  }

  // Ne jamais afficher le panier de l'ancienne session pendant le chargement du nouveau périmètre.
  if (draftScopeKey && hydratedDraftScope !== draftScopeKey) {
    return <Spinner label="Restauration du panier de caisse…" />;
  }

  return (
    <>
      <PageHead title="Vente (POS)" subtitle="Encaissez rapidement. Les prix et le stock sont contrôlés par le serveur." />
      {error && <Alert kind="error">{error}</Alert>}
      {success && <Alert kind="success">{success}</Alert>}

      <div className="grid" style={{ gridTemplateColumns: '1fr', gap: 16 }}>
        <Card title="Produits">
          <div className="field">
            <label htmlFor="pos-search">Rechercher un produit</label>
            <input id="pos-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Nom du produit…" />
          </div>
          {products.loading && <Spinner />}
          {products.error && <Alert kind="error">{products.error}</Alert>}
          {products.data && filtered.length === 0 && <EmptyState title="Aucun produit" hint="Ajoutez des produits pour commencer à vendre." />}
          <div className="merchant-grid">
            {filtered.map((p) => (
              <div className="merchant-card" key={p.id}>
                <div className="merchant-media pos-product-media">
                  <ProductThumb productId={p.id} name={p.name} hasImage={p.hasImage} imageUrl={p.imageUrl} />
                </div>
                <div className="merchant-body">
                  <div className="merchant-name">{p.name}</div>
                  <div className="merchant-pack">{packagingLine(p.packaging, p.format)}</div>
                  <div className="merchant-price">
                    {formatXOF(priceFor(p.variants[0]?.id ?? '', p.price))}
                    {priceFor(p.variants[0]?.id ?? '', p.price) < p.price && (
                      <span className="badge badge-success" style={{ marginLeft: 8 }}>
                        Offre Flash
                      </span>
                    )}
                  </div>
                  {p.variants.map((v) => {
                    const available = quantityByVariant.get(v.id) ?? 0;
                    return (
                      <button
                        key={v.id}
                        className="btn btn-secondary btn-sm btn-block"
                        disabled={available <= 0}
                        onClick={() => addToCart(p, v.id, v.name)}
                      >
                        {available > 0 ? `+ ${v.name} (${formatPackaging(available, p.packaging)})` : `${v.name} — rupture`}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </Card>

        <Card title={`Panier (${lines.length})`}>
          {lines.length === 0 ? (
            <EmptyState title="Panier vide" hint="Ajoutez des articles pour encaisser." />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th aria-label="Photo"></th>
                    <th>Article</th>
                    <th className="num">Qté</th>
                    <th className="num">Prix</th>
                    <th className="num">Total</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l) => (
                    <tr key={l.variantId}>
                      <td><ProductThumb productId={l.productId} name={l.name} hasImage={l.hasImage} imageUrl={l.imageUrl} className="pos-cart-thumb" /></td>
                      <td className="pos-cart-name">{l.name}</td>
                      <td className="num">{l.quantity}</td>
                      <td className="num">{formatXOF(l.price)}</td>
                      <td className="num">{formatXOF(l.price * l.quantity)}</td>
                      <td>
                        <button className="btn btn-danger btn-sm" onClick={() => removeLine(l.variantId)} aria-label={`Retirer ${l.name}`}>
                          ✕
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div style={{ marginTop: 16 }} className="stack">
            <div className="row between">
              <strong>Total</strong>
              <strong className="stat-value" style={{ fontSize: '1.3rem' }}>
                {formatXOF(subtotal)}
              </strong>
            </div>

            <div className="form-row">
              <div className="field" style={{ marginBottom: 0 }}>
                <label htmlFor="pos-method">Moyen de paiement</label>
                <select id="pos-method" value={payMethod} onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}>
                  {MANUAL_SETTLEMENT_METHODS.map((method) => (
                    <option key={method} value={method}>
                      {PAYMENT_METHOD_LABELS[method]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field" style={{ marginBottom: 0 }}>
                <label htmlFor="pos-customer">Client {payMethod === 'CREDIT' ? '(requis)' : '(optionnel)'}</label>
                <select id="pos-customer" value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
                  <option value="">— Aucun —</option>
                  {(customers.data?.customers ?? []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {payMethod === 'CREDIT' && (
              <div className="field" style={{ marginBottom: 0 }}>
                <label htmlFor="pos-paid">Montant encaissé maintenant</label>
                <input id="pos-paid" type="number" min="0" value={paidAmount} onChange={(e) => setPaidAmount(e.target.value)} placeholder="0" />
                <p className="small muted" style={{ marginTop: 6 }}>
                  Reste dû : <strong>{formatXOF(remaining)}</strong>
                </p>
              </div>
            )}

            <button className="btn btn-block" onClick={checkout} disabled={busy || lines.length === 0}>
              {busy ? 'Enregistrement…' : 'Encaisser'}
            </button>
          </div>
        </Card>
      </div>
    </>
  );
}
