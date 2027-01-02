import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useCart } from '../context/CartContext';
import { IconCart, IconHome, IconPlus, IconStore, IconUser } from './icons';
import './BuyerNav.css';

/**
 * Barre de navigation inférieure acheteur (mobile) — maquette GawJaay :
 * Accueil · Boutiques · Publier (central) · Panier · Compte.
 * Compteurs réels uniquement (panier) ; aucune donnée fictive.
 * Visible uniquement sur mobile (voir BuyerNav.css) ; sur desktop, l'en-tête suffit.
 */
export function BuyerBottomNav() {
  const { user, organizations } = useAuth();
  const { count } = useCart();
  const location = useLocation();

  // « Publier » mène à la création de compte, puis à la fiche produit du marchand.
  // Un acheteur connecté sans boutique reste sur la marketplace (aucune redirection
  // en boucle vers /app qui le renverrait ici).
  const publishTo = !user ? '/register' : organizations.length > 0 ? '/app/products' : '/marketplace';
  const accountTo = user ? '/orders' : '/login';
  const onMarketplace = location.pathname === '/marketplace';
  const onCart = location.pathname === '/cart';
  const onAccount = location.pathname === '/orders' || location.pathname === '/login';

  return (
    <nav className="buyer-bottom-nav" aria-label="Navigation rapide">
      <Link
        to="/marketplace"
        className={`buyer-bottom-link${onMarketplace ? ' active' : ''}`}
        aria-current={onMarketplace ? 'page' : undefined}
      >
        <IconHome size={22} />
        Accueil
      </Link>
      <Link to="/marketplace#produits" className="buyer-bottom-link">
        <IconStore size={22} />
        Boutiques
      </Link>
      <Link to={publishTo} className="buyer-bottom-link buyer-bottom-center" aria-label="Publier">
        <span className="buyer-bottom-fab">
          <IconPlus size={26} />
        </span>
        Publier
      </Link>
      <Link
        to="/cart"
        className={`buyer-bottom-link${onCart ? ' active' : ''}`}
        aria-current={onCart ? 'page' : undefined}
      >
        <span className="buyer-bottom-iconwrap">
          <IconCart size={22} />
          {count > 0 && <span className="buyer-bottom-badge">{count}</span>}
        </span>
        Panier
      </Link>
      <Link
        to={accountTo}
        className={`buyer-bottom-link${onAccount ? ' active' : ''}`}
        aria-current={onAccount ? 'page' : undefined}
      >
        <IconUser size={22} />
        Compte
      </Link>
    </nav>
  );
}
