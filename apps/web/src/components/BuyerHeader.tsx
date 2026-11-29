import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useCart } from '../context/CartContext';
import { IconCart } from './icons';
import { BuyerBottomNav } from './BuyerBottomNav';
import './BuyerNav.css';

/**
 * En-tête commun des pages acheteur (Marketplace, produit, panier, commandes).
 * Affiche le panier courant et l'accès compte, sans dupliquer la navigation marchande.
 * Identité maquette : logo vert/orange + baseline ; navigation au pouce sur mobile.
 */
export function BuyerHeader({ showCart = true }: { showCart?: boolean }) {
  const { user } = useAuth();
  const { count } = useCart();
  return (
    <header className="topbar buyer-topbar">
      <Link to="/" className="buyer-brand-link" style={{ textDecoration: 'none' }}>
        <span className="brand buyer-brand">
          <span className="brand-mark buyer-brand-mark">G</span>
          <span className="buyer-brand-text">
            Gaw<span className="buyer-brand-jaay">Jaay</span>
          </span>
        </span>
        <span className="buyer-tagline">La marketplace qui connecte le commerce sénégalais.</span>
      </Link>
      <div className="topbar-spacer" />
      <nav className="buyer-nav" aria-label="Navigation principale">
        <Link to="/marketplace" className="btn btn-sm marketplace-nav-primary">Marketplace</Link>
        <Link to="/register" className="btn btn-sm marketplace-nav-primary">Vendre</Link>
        {showCart && (
          <Link to="/cart" className="btn btn-sm marketplace-nav-primary" aria-label="Panier">
            <IconCart size={16} /> Panier{count > 0 ? ` (${count})` : ''}
          </Link>
        )}
        {user ? (
          <Link to="/orders" className="btn btn-sm">
            Mes commandes
          </Link>
        ) : (
          <Link to="/login" className="btn btn-sm">
            Connexion
          </Link>
        )}
      </nav>
    </header>
  );
}

export function BuyerShell({ children }: { children: ReactNode }) {
  return (
    <div className="app-shell buyer-shell">
      <BuyerHeader />
      <main className="main">
        <div className="main-inner">{children}</div>
      </main>
      <BuyerBottomNav />
    </div>
  );
}
