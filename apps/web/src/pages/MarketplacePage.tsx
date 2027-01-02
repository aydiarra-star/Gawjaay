import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { api } from '../lib/api';
import { useApi } from '../lib/useApi';
import { formatXOF } from '../lib/format';
import { DISCOVERY_RADII_KM, LISTING_CONDITION_LABELS, FULFILLMENT_LABELS } from '@gawjaay/shared';
import { Alert, CategoryBar, Chips, EmptyState, SearchField, SkeletonGrid } from '../components/ui';
import {
  IconArrowRight,
  IconBasket,
  IconBuilding,
  IconChevronDown,
  IconChevronRight,
  IconHeart,
  IconMapPin,
  IconMarket,
  IconSearch,
  IconStar,
  IconStore,
  IconTag,
} from '../components/icons';
import { PublicProductImage } from '../components/product';
import { ProductDownloadButton } from '../components/premium';
import { BuyerHeader } from '../components/BuyerHeader';
import { SignupSuccess } from '../components/SignupSuccess';
import { BuyerBottomNav } from '../components/BuyerBottomNav';
import { useCart } from '../context/CartContext';
import { storeWhatsappLink } from '../lib/whatsapp';
import './MarketplacePage.css';

interface Offer {
  storeId: string;
  storeName: string;
  storeSlug: string;
  city: string | null;
  region: string | null;
  storePhone?: string | null;
  storeWhatsapp?: string | null;
  variantId: string;
  variantName: string;
  variantPrice?: number | null;
  available: number;
  distanceKm: number | null;
  price?: number;
  isFlash?: boolean;
  flashEndsAt?: string | null;
}
interface MarketplaceItem {
  id: string;
  name: string;
  description: string | null;
  imageUrl: string | null;
  hasImage?: boolean;
  category: { id: string; name: string } | null;
  price: number;
  originalPrice: number | null;
  available: number;
  offers: Offer[];
  minDistanceKm: number | null;
}
interface MarketplaceResponse {
  items: MarketplaceItem[];
  total: number;
  page: number;
  pageSize: number;
  categories: Array<{ id: string; name: string; slug: string }>;
  regions: string[];
  cities: string[];
  proximityApplied: boolean;
}
interface PublicListing {
  id: string;
  title: string;
  description: string | null;
  condition: string | null;
  fulfillment: string;
  city: string | null;
  region: string | null;
  price: number | null;
  available: number | null;
  seller: { id: string; displayName: string; sellerType: string; city: string | null; region: string | null };
  product: { id: string; name: string } | null;
  store: { id: string; name: string; slug: string } | null;
  distanceKm: number | null;
}
interface ListingsResponse {
  items: PublicListing[];
  total: number;
  page: number;
  pageSize: number;
}

const FAV_KEY = 'gawjaay.favorites';
const PAGE_SIZE = 20;

/** Filtres partagés par les onglets produits et annonces. */
interface Filters {
  search: string;
  categoryId: string;
  region: string;
  city: string;
  priceMin: string;
  priceMax: string;
  sellerType: string;
  fulfillment: string;
  radiusKm: string;
}

const EMPTY_FILTERS: Filters = {
  search: '',
  categoryId: '',
  region: '',
  city: '',
  priceMin: '',
  priceMax: '',
  sellerType: '',
  fulfillment: '',
  radiusKm: '',
};

export function MarketplacePage() {
  const [tab, setTab] = useState<'products' | 'listings'>('products');
  // Panneau de filtres secondaires : replié par défaut sur mobile (il est long),
  // toujours visible sur desktop (voir MarketplacePage.css).
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [draft, setDraft] = useState<Filters>(EMPTY_FILTERS);
  const [applied, setApplied] = useState<Filters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [geoNote, setGeoNote] = useState<string | null>(null);
  const [favorites, setFavorites] = useState<string[]>([]);
  const cart = useCart();
  const [cartNotice, setCartNotice] = useState<string | null>(null);
  const location = useLocation();

  useEffect(() => {
    try {
      const raw = localStorage.getItem(FAV_KEY);
      if (raw) setFavorites(JSON.parse(raw) as string[]);
    } catch {
      /* préférence locale uniquement */
    }
  }, []);

  /** Ancres de la maquette (#produits, #filtres) : défilement vers la section. */
  useEffect(() => {
    if (location.hash === '#produits' || location.hash === '#filtres') {
      scrollToId(location.hash.slice(1));
    }
  }, [location.hash]);

  /** Ouvre le panneau de filtres puis y amène l'utilisateur (mobile). */
  function openFilters(id = 'filtres') {
    setFiltersOpen(true);
    scrollToId(id);
  }

  function scrollToId(id: string) {
    const el = document.getElementById(id);
    if (!el) return;
    const reduce = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  }

  function toggleFav(id: string) {
    setFavorites((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      try {
        localStorage.setItem(FAV_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }

  function apply() {
    setApplied({ ...draft });
    setPage(1);
  }

  function reset() {
    setDraft(EMPTY_FILTERS);
    setApplied(EMPTY_FILTERS);
    setPage(1);
  }

  /** Recherche de la barre supérieure (maquette) : applique puis défile vers les résultats. */
  function submitHeroSearch() {
    setApplied({ ...draft });
    setPage(1);
    scrollToId('produits');
  }

  /** Carte « Boutiques locales » : tous les vendeurs, puis résultats. */
  function showAllSellers() {
    setDraft((d) => ({ ...d, sellerType: '' }));
    setApplied((a) => ({ ...a, sellerType: '' }));
    setPage(1);
    scrollToId('produits');
  }

  /** Carte « Entreprises » : filtre réel par type de vendeur. */
  function showBusinesses() {
    setDraft((d) => ({ ...d, sellerType: 'BUSINESS' }));
    setApplied((a) => ({ ...a, sellerType: 'BUSINESS' }));
    setPage(1);
    scrollToId('produits');
  }

  /** Carte catégorie : filtre réel (bascule), puis résultats. */
  function selectCategory(categoryId: string) {
    setDraft((d) => ({ ...d, categoryId }));
    setApplied((a) => ({ ...a, categoryId }));
    setPage(1);
    scrollToId('produits');
  }

  /** Proximité : la position est utilisée localement pour la requête, jamais stockée. */
  function locate() {
    if (!navigator.geolocation) {
      setGeoNote("La géolocalisation n'est pas disponible sur cet appareil.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        setGeoNote('Position utilisée uniquement pour trier par distance. Elle n’est ni enregistrée ni affichée.');
        setPage(1);
      },
      () => setGeoNote('Position refusée. Vous pouvez chercher par région et ville.'),
      { enableHighAccuracy: false, timeout: 8000 },
    );
  }

  function clearLocation() {
    setCoords(null);
    setGeoNote(null);
    setPage(1);
  }

  const params = useMemo(() => {
    const p = new URLSearchParams();
    const src = applied;
    if (src.search) p.set('search', src.search);
    if (src.categoryId) p.set('categoryId', src.categoryId);
    if (src.region) p.set('region', src.region);
    if (src.city) p.set('city', src.city);
    if (src.priceMin) p.set('priceMin', src.priceMin);
    if (src.priceMax) p.set('priceMax', src.priceMax);
    if (src.sellerType) p.set('sellerType', src.sellerType);
    if (src.fulfillment) p.set('fulfillment', src.fulfillment);
    if (coords && src.radiusKm) {
      p.set('lat', String(coords.lat));
      p.set('lng', String(coords.lng));
      p.set('radiusKm', src.radiusKm);
    }
    p.set('page', String(page));
    p.set('pageSize', String(PAGE_SIZE));
    return p.toString();
  }, [applied, coords, page]);

  const { data, loading, error, reload } = useApi<MarketplaceResponse>(
    () => api.get<MarketplaceResponse>(`/public/marketplace?${params}`, { publicRoute: true }),
    [params],
  );

  const { data: listingsData, loading: listingsLoading, error: listingsError } = useApi<ListingsResponse>(
    () =>
      api.get<ListingsResponse>(
        `/public/listings?${(() => {
          const p = new URLSearchParams();
          if (applied.search) p.set('search', applied.search);
          if (applied.region) p.set('region', applied.region);
          if (applied.city) p.set('city', applied.city);
          if (applied.priceMin) p.set('priceMin', applied.priceMin);
          if (applied.priceMax) p.set('priceMax', applied.priceMax);
          if (applied.sellerType) p.set('sellerType', applied.sellerType);
          if (applied.fulfillment) p.set('fulfillment', applied.fulfillment);
          if (coords && applied.radiusKm) {
            p.set('lat', String(coords.lat));
            p.set('lng', String(coords.lng));
            p.set('radiusKm', applied.radiusKm);
          }
          p.set('page', String(page));
          p.set('pageSize', String(PAGE_SIZE));
          return p.toString();
        })()}`,
        { publicRoute: true },
      ),
    [applied, coords, page],
  );

  const categories = data?.categories ?? [];
  const regions = data?.regions ?? [];
  const cities = data?.cities ?? [];
  const total = tab === 'products' ? data?.total ?? 0 : listingsData?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const hasFilters = Object.values(applied).some(Boolean) || Boolean(coords);
  /** Offres flash réelles dans les résultats affichés (jamais de promotion inventée). */
  const flashCount = (data?.items ?? []).filter((i) => i.offers.some((o) => o.isFlash)).length;

  return (
    <div className="app-shell mkt-home">
      <BuyerHeader />

      <main className="main">
        <div className="main-inner">
          <SignupSuccess />
          {/* Localisation + recherche (maquette) */}
          <div className="mkt-top">
            <label className="mkt-location">
              <IconMapPin size={17} />
              <select
                aria-label="Localisation"
                value={draft.region}
                onChange={(e) => {
                  const region = e.target.value;
                  setDraft({ ...draft, region });
                  setApplied((a) => ({ ...a, region }));
                  setPage(1);
                }}
              >
                <option value="">Sénégal</option>
                {regions.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              <IconChevronDown size={16} />
            </label>
            <form
              className="mkt-search"
              role="search"
              onSubmit={(e) => {
                e.preventDefault();
                submitHeroSearch();
              }}
            >
              <IconSearch size={18} />
              <input
                aria-label="Produit ou boutique"
                value={draft.search}
                onChange={(e) => setDraft({ ...draft, search: e.target.value })}
                placeholder="Rechercher un produit, une boutique..."
                type="search"
              />
            </form>
          </div>

          {/* Bannière héros (maquette) */}
          <section className="mkt-hero">
            <div className="mkt-hero-text">
              <h1 className="mkt-hero-title">
                <span className="sr-only">Marketplace — </span>
                Découvrez les <span className="mkt-hero-accent">boutiques du Sénégal&nbsp;!</span>
              </h1>
              <p className="mkt-hero-sub">Achetez local, soutenez nos commerçants.</p>
              <button type="button" className="mkt-hero-cta" onClick={() => scrollToId('produits')}>
                Explorer les boutiques <IconArrowRight size={17} />
              </button>
            </div>
            <div className="mkt-hero-art" aria-hidden="true">
              <span className="mkt-hero-circle mkt-hero-circle-a" />
              <span className="mkt-hero-circle mkt-hero-circle-b" />
              <IconBasket size={120} className="mkt-hero-basket" />
              <IconStore size={56} className="mkt-hero-store" />
            </div>
            <span className="mkt-flag" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          </section>

          {/* Catégories réelles (maquette) — masquées si aucune catégorie n'existe */}
          {categories.length > 0 && (
            <section className="mkt-section" aria-label="Catégories">
              <div className="mkt-section-head">
                <h2 className="mkt-section-title">
                  <span className="mkt-bar" aria-hidden="true" />
                  Nos catégories
                </h2>
                <button type="button" className="mkt-see-all" onClick={() => openFilters('filtres')}>
                  Voir tout <IconChevronRight size={15} />
                </button>
              </div>
              <div className="mkt-cat-grid">
                {categories.slice(0, 4).map((c) => {
                  const active = applied.categoryId === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      className={`mkt-cat-card${active ? ' active' : ''}`}
                      aria-pressed={active}
                      onClick={() => selectCategory(active ? '' : c.id)}
                    >
                      <span className="mkt-cat-media">
                        <span className="mkt-cat-icon">
                          <IconTag size={26} />
                        </span>
                      </span>
                      <span className="mkt-cat-name">{c.name}</span>
                      <span className="mkt-cat-sub">Filtrer les produits</span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Produits / annonces */}
          <section className="mkt-section" id="produits">
            <div className="mkt-section-head">
              <div>
                <h2 className="mkt-section-title">
                  <span className="mkt-bar" aria-hidden="true" />
                  {tab === 'products' ? 'Produits disponibles' : 'Annonces disponibles'}
                </h2>
                <p className="mkt-section-sub">
                  {total} {tab === 'products' ? `produit${total > 1 ? 's' : ''}` : `annonce${total > 1 ? 's' : ''}`} ·{' '}
                  {hasFilters ? 'Résultats filtrés' : tab === 'products' ? 'Disponibles maintenant' : 'Publiées maintenant'}
                </p>
              </div>
              <button type="button" className="mkt-see-all" onClick={reset}>
                Voir tout <IconChevronRight size={15} />
              </button>
            </div>

            {cartNotice && (
              <div style={{ marginBottom: 14 }}>
                <Alert kind="info">{cartNotice}</Alert>
              </div>
            )}
            {(loading || listingsLoading) && <SkeletonGrid count={8} />}
            {error && tab === 'products' && (
              <div className="card">
                <Alert kind="error">{error}</Alert>
                <button type="button" className="btn btn-secondary btn-sm" style={{ marginTop: 12 }} onClick={reload}>
                  Réessayer
                </button>
              </div>
            )}
            {listingsError && tab === 'listings' && (
              <div className="card">
                <Alert kind="error">{listingsError}</Alert>
              </div>
            )}

            {!loading && !error && tab === 'products' && (data?.items.length ?? 0) === 0 && (
              <div className="card">
                <EmptyState
                  title="Aucun produit disponible"
                  hint={
                    hasFilters
                      ? 'Aucun produit réel ne correspond à votre recherche. Élargissez la zone, changez de catégorie ou réinitialisez les filtres.'
                      : "Aucune boutique n'a encore publié de produit visible. Cette liste se remplira dès qu'un commerçant publiera un produit en stock."
                  }
                  icon={<IconMarket size={22} />}
                  action={
                    hasFilters ? (
                      <button type="button" className="btn btn-secondary btn-sm" onClick={reset}>
                        Réinitialiser les filtres
                      </button>
                    ) : undefined
                  }
                />
              </div>
            )}

            {!listingsLoading && !listingsError && tab === 'listings' && (listingsData?.items.length ?? 0) === 0 && (
              <div className="card">
                <EmptyState
                  title="Aucune annonce disponible"
                  hint={
                    hasFilters
                      ? 'Aucune annonce active ne correspond à votre recherche. Réinitialisez les filtres pour voir toutes les annonces.'
                      : "Aucune annonce active pour le moment. Les annonces publiées par les commerçants apparaîtront ici."
                  }
                  icon={<IconTag size={22} />}
                  action={
                    hasFilters ? (
                      <button type="button" className="btn btn-secondary btn-sm" onClick={reset}>
                        Réinitialiser les filtres
                      </button>
                    ) : undefined
                  }
                />
              </div>
            )}

            {!loading && !error && tab === 'products' && (data?.items.length ?? 0) > 0 && (
              <div className="product-grid">
                {data!.items.map((item) => {
                  const isFav = favorites.includes(item.id);
                  const offer = item.offers[0];
                  return (
                    <article className="product-card" key={item.id}>
                      <div className="product-media">
                        <Link to={`/product/${item.id}`} aria-label={`Voir ${item.name}`}>
                          <PublicProductImage productId={item.id} name={item.name} hasImage={item.hasImage} imageUrl={item.imageUrl} />
                        </Link>
                        {item.offers.some((o) => o.isFlash) ? (
                          <span className="product-promo product-promo-flash">Offre Flash</span>
                        ) : item.originalPrice ? (
                          <span className="product-promo">Promo</span>
                        ) : null}
                        <button
                          type="button"
                          className={`product-fav${isFav ? ' on' : ''}`}
                          aria-label={isFav ? `Retirer ${item.name} des favoris` : `Ajouter ${item.name} aux favoris`}
                          aria-pressed={isFav}
                          onClick={() => toggleFav(item.id)}
                        >
                          <IconHeart size={17} style={isFav ? { fill: 'currentColor' } : undefined} />
                        </button>
                      </div>
                      <div className="product-body">
                        {item.category && <span className="badge">{item.category.name}</span>}
                        <Link to={`/product/${item.id}`} className="product-name product-link">
                          {item.name}
                        </Link>
                        <div className="product-price">
                          {formatXOF(item.price)}
                          {item.originalPrice && <span className="was">{formatXOF(item.originalPrice)}</span>}
                          {offer?.isFlash && <span className="badge badge-success">Flash</span>}
                        </div>
                        {offer && (
                          <div className="product-meta">
                            <IconStore size={14} />
                            <Link to={`/shop/${offer.storeSlug}`}>{offer.storeName}</Link>
                            {offer.city && (
                              <>
                                <span aria-hidden="true">·</span>
                                <IconMapPin size={13} />
                                {offer.city}
                              </>
                            )}
                          </div>
                        )}
                        <div className="product-meta">
                          {item.available == null ? (
                            <span className="badge badge-info">Disponibilité à confirmer</span>
                          ) : item.available > 0 ? (
                            <span className="badge badge-success">{item.available} en stock</span>
                          ) : (
                            <span className="badge badge-danger">Rupture</span>
                          )}
                          {item.offers.length > 1 && <span className="badge">{item.offers.length} boutiques</span>}
                          {item.minDistanceKm != null && (
                            <span className="badge badge-info">
                              <IconMapPin size={12} /> {item.minDistanceKm} km
                            </span>
                          )}
                        </div>
                        <div className="row" style={{ gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                          {item.available !== 0 ? (
                            <button
                              type="button"
                              className="btn btn-lg product-cta-primary"
                              onClick={() => {
                                setCartNotice(null);
                                const result = cart.add({
                                  productId: item.id,
                                  variantId: offer.variantId,
                                  name: item.name,
                                  variantName: offer.variantName,
                                  hasImage: Boolean(item.hasImage),
                                  imageUrl: item.imageUrl,
                                  unitPrice: offer.price ?? item.price,
                                  storeId: offer.storeId,
                                  storeName: offer.storeName,
                                  storeSlug: offer.storeSlug,
                                  city: offer.city,
                                  region: offer.region,
                                  quantity: 1,
                                  available: offer.available,
                                });
                                setCartNotice(
                                  result.ok
                                    ? 'Ajouté au panier.'
                                    : `Ce produit vient d'une autre boutique (${result.currentStoreName}). Ouvrez la fiche produit pour remplacer le panier.`,
                                );
                              }}
                            >
                              Ajouter au panier
                            </button>
                          ) : (
                            <button type="button" className="btn btn-lg" disabled>
                              Indisponible
                            </button>
                          )}
                          <Link to={`/product/${item.id}`} className="btn btn-secondary btn-sm">
                            Voir la fiche
                          </Link>
                          {(() => {
                            const wa = storeWhatsappLink({
                              storeWhatsapp: offer.storeWhatsapp,
                              storePhone: offer.storePhone,
                              storeName: offer.storeName,
                              productName: item.name,
                              variantName: offer.variantName,
                            });
                            if (!wa) return null;
                            return (
                              <a className="btn btn-ghost btn-sm" href={wa} target="_blank" rel="noopener noreferrer">
                                WhatsApp
                              </a>
                            );
                          })()}
                        </div>
                        <ProductDownloadButton
                          product={{
                            name: item.name,
                            description: item.description,
                            category: item.category?.name ?? null,
                            price: item.price,
                            originalPrice: item.originalPrice,
                            shopName: offer?.storeName ?? null,
                            shopCity: offer?.city ?? null,
                            shopRegion: offer?.region ?? null,
                            available: item.available,
                          }}
                        />
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {!listingsLoading && !listingsError && tab === 'listings' && (listingsData?.items.length ?? 0) > 0 && (
              <div className="product-grid">
                {listingsData!.items.map((l) => (
                  <article className="product-card" key={l.id}>
                    <div className="product-body">
                      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                        {l.condition && <span className="badge">{LISTING_CONDITION_LABELS[l.condition as keyof typeof LISTING_CONDITION_LABELS] ?? l.condition}</span>}
                        <span className="badge badge-info">{FULFILLMENT_LABELS[l.fulfillment as keyof typeof FULFILLMENT_LABELS] ?? l.fulfillment}</span>
                      </div>
                      <div className="product-name">{l.title}</div>
                      {l.price != null && <div className="product-price">{formatXOF(l.price)}</div>}
                      {l.description && <p className="small muted">{l.description}</p>}
                      <div className="product-meta">
                        <IconStore size={14} />
                        <Link to={`/seller/${l.seller.id}`}>{l.seller.displayName}</Link>
                        {l.city && (
                          <>
                            <span aria-hidden="true">·</span>
                            <IconMapPin size={13} />
                            {l.city}
                          </>
                        )}
                      </div>
                      <div className="product-meta">
                        {l.available != null && l.available > 0 ? (
                          <span className="badge badge-success">{l.available} disponible{l.available > 1 ? 's' : ''}</span>
                        ) : (
                          <span className="badge">Sur demande</span>
                        )}
                        {l.distanceKm != null && (
                          <span className="badge badge-info">
                            <IconMapPin size={12} /> {l.distanceKm} km
                          </span>
                        )}
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}

            {total > PAGE_SIZE && (
              <div className="row" style={{ justifyContent: 'center', gap: 12, marginTop: 24 }}>
                <button type="button" className="btn btn-secondary btn-sm" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                  Précédent
                </button>
                <span className="small muted" style={{ alignSelf: 'center' }}>
                  Page {page} / {pageCount}
                </span>
                <button type="button" className="btn btn-secondary btn-sm" disabled={page >= pageCount} onClick={() => setPage((p) => p + 1)}>
                  Suivant
                </button>
              </div>
            )}
          </section>

          {/* Cartes Boutiques / Entreprises — après les produits : l'accueil montre
              d'abord ce qui est réellement disponible. */}
          <div className="mkt-duo">
            <button type="button" className="mkt-duo-card" onClick={showAllSellers}>
              <span className="mkt-duo-icon">
                <IconStore size={26} />
              </span>
              <span className="mkt-duo-text">
                <strong>Boutiques locales</strong>
                <small>Découvrez vos commerçants près de chez vous</small>
              </span>
              <IconChevronRight size={18} className="mkt-duo-chevron" />
            </button>
            <button type="button" className="mkt-duo-card" onClick={showBusinesses}>
              <span className="mkt-duo-icon">
                <IconBuilding size={26} />
              </span>
              <span className="mkt-duo-text">
                <strong>Entreprises</strong>
                <small>Présentez vos produits et services</small>
              </span>
              <IconChevronRight size={18} className="mkt-duo-chevron" />
            </button>
          </div>


          {/* Bannière offres flash — uniquement si de vraies offres flash existent */}
          {flashCount > 0 && (
            <section className="mkt-promo">
              <div className="mkt-promo-text">
                <span className="mkt-promo-pill">
                  <IconStar size={13} /> Offres Flash
                </span>
                <h2 className="mkt-promo-title">
                  <span className="mkt-promo-green">GawJaay</span> <span className="mkt-promo-orange">Flash</span>
                </h2>
                <p className="mkt-promo-sub">Des produits en promotion chez les boutiques GawJaay, au plus près de chez vous.</p>
                <button type="button" className="mkt-promo-cta" onClick={() => scrollToId('produits')}>
                  Voir les offres <IconArrowRight size={16} />
                </button>
              </div>
              <div className="mkt-promo-art" aria-hidden="true">
                <span className="mkt-promo-badge">
                  {flashCount} offre{flashCount > 1 ? 's' : ''}
                </span>
                <IconBasket size={110} className="mkt-promo-basket" />
              </div>
            </section>
          )}

          {/* Filtres secondaires : repliés sur mobile, toujours ouverts sur desktop */}
          <section className="mkt-section" id="filtres">
            <div className="mkt-section-head">
              <h2 className="mkt-section-title">
                <span className="mkt-bar" aria-hidden="true" />
                Affiner la recherche
              </h2>
              <button
                type="button"
                className="mkt-filters-toggle"
                aria-expanded={filtersOpen}
                aria-controls="mkt-filters-panel"
                onClick={() => setFiltersOpen((open) => !open)}
              >
                {filtersOpen ? 'Masquer' : 'Filtres'}
                <IconChevronDown size={16} className={filtersOpen ? 'mkt-filters-chevron open' : 'mkt-filters-chevron'} />
              </button>
            </div>
            <div id="mkt-filters-panel" className={`card mkt-filters${filtersOpen ? ' open' : ''}`} style={{ padding: '18px 20px' }}>
              <SearchField
                value={draft.search}
                onChange={(search) => setDraft({ ...draft, search })}
                placeholder="Rechercher un produit, un vendeur…"
                label="Rechercher"
                onSubmit={apply}
              />

              <div style={{ marginTop: 12 }}>
                <Chips
                  allLabel="Tous"
                  value={tab}
                  onChange={(v) => {
                    setTab((v || 'products') as 'products' | 'listings');
                    setPage(1);
                  }}
                  options={[
                    { value: 'products' as const, label: 'Produits' },
                    { value: 'listings' as const, label: 'Annonces' },
                  ]}
                />
              </div>

              <div className="form-row" style={{ marginTop: 16 }}>
                <div className="field">
                  <label htmlFor="m-region">Région</label>
                  <select id="m-region" value={draft.region} onChange={(e) => setDraft({ ...draft, region: e.target.value })}>
                    <option value="">Toutes les régions</option>
                    {regions.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="m-city">Ville</label>
                  <select id="m-city" value={draft.city} onChange={(e) => setDraft({ ...draft, city: e.target.value })}>
                    <option value="">Toutes les villes</option>
                    {cities.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="form-row">
                <div className="field">
                  <label htmlFor="m-min">Prix minimum (FCFA)</label>
                  <input id="m-min" type="number" min={0} inputMode="numeric" value={draft.priceMin} onChange={(e) => setDraft({ ...draft, priceMin: e.target.value })} />
                </div>
                <div className="field">
                  <label htmlFor="m-max">Prix maximum (FCFA)</label>
                  <input id="m-max" type="number" min={0} inputMode="numeric" value={draft.priceMax} onChange={(e) => setDraft({ ...draft, priceMax: e.target.value })} />
                </div>
              </div>

              <div className="form-row">
                <div className="field">
                  <label htmlFor="m-seller">Type de vendeur</label>
                  <select id="m-seller" value={draft.sellerType} onChange={(e) => setDraft({ ...draft, sellerType: e.target.value })}>
                    <option value="">Tous les vendeurs</option>
                    <option value="MERCHANT">Commerçant</option>
                    <option value="BUSINESS">Entreprise</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="m-radius">Rayon de proximité</label>
                  <select id="m-radius" value={draft.radiusKm} onChange={(e) => setDraft({ ...draft, radiusKm: e.target.value })} disabled={!coords}>
                    <option value="">Aucun rayon</option>
                    {DISCOVERY_RADII_KM.map((r) => (
                      <option key={r} value={String(r)}>
                        {r} km
                      </option>
                    ))}
                  </select>
                  <p className="field-hint">
                    {coords ? 'Rayon appliqué autour de votre position.' : 'Activez « Autour de moi » pour utiliser un rayon.'}
                  </p>
                </div>
              </div>

              {tab === 'products' && (
                <div style={{ marginTop: 12 }}>
                  <CategoryBar
                    categories={categories}
                    value={applied.categoryId}
                    onChange={(categoryId) => {
                      setDraft((d) => ({ ...d, categoryId }));
                      setApplied((a) => ({ ...a, categoryId }));
                      setPage(1);
                    }}
                  />
                </div>
              )}

              <div className="row" style={{ gap: 10, marginTop: 16, flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-sm" onClick={apply}>
                  Appliquer les filtres
                </button>
                {coords ? (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={clearLocation}>
                    <IconMapPin size={14} /> Position activée — désactiver
                  </button>
                ) : (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={locate}>
                    <IconMapPin size={14} /> Autour de moi
                  </button>
                )}
                {hasFilters && (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={reset}>
                    Réinitialiser
                  </button>
                )}
              </div>
              {geoNote && (
                <p className="field-hint" style={{ marginTop: 10 }}>
                  {geoNote}
                </p>
              )}
            </div>
          </section>
        </div>
      </main>

      <BuyerBottomNav />
    </div>
  );
}
