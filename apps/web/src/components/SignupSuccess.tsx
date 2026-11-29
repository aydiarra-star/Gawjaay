import { useLocation } from 'react-router-dom';
import { Alert } from './ui';

interface SignupState {
  accountCreated?: boolean;
  accountType?: 'BUSINESS' | 'CUSTOMER';
}

/**
 * Confirmation affichée juste après une inscription réussie.
 *
 * L'état vient de la navigation déclenchée par `RegisterPage` : il n'est affiché
 * que si le serveur a réellement créé le compte (aucun message de réussite
 * inventé). Le parcours boutique crée une organisation ; le parcours acheteur
 * crée uniquement un compte client, sans organisation ni profil vendeur.
 */
export function SignupSuccess() {
  const location = useLocation();
  const state = (location.state ?? null) as SignupState | null;
  if (!state?.accountCreated) return null;

  return (
    <Alert kind="success">
      {state.accountType === 'CUSTOMER'
        ? 'Votre compte acheteur est créé. Découvrez les boutiques et passez vos commandes sur la marketplace.'
        : 'Votre compte est créé : votre boutique est prête. Ajoutez vos produits pour commencer à vendre.'}
    </Alert>
  );
}
