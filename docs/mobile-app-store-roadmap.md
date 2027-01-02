# GawJaay — préparation des applications iOS et Android

## Objectif

Préparer GawJaay à être distribué sur l'Apple App Store et Google Play, sans créer un deuxième produit ni dupliquer les règles métier. Le site web reste utilisable et constitue la base de l'interface.

## Architecture recommandée

- Conserver `apps/api` comme source de vérité pour les comptes, boutiques, catalogue, stocks, prix, commandes, ventes, livraisons et paiements.
- Réutiliser l'interface React de `apps/web` dans une application native avec Capacitor (iOS et Android), après audit des dépendances navigateur et des parcours mobiles.
- Garder les mêmes contrats HTTP et le même modèle d'authentification ; ne jamais placer de secret serveur ou de clé privée dans l'application.
- Isoler les adaptateurs natifs derrière des services : caméra/galerie pour les photos produits, partage, liens profonds, stockage sécurisé des jetons et notifications push.
- Les données métier restent côté API. Le cache hors ligne doit être limité, chiffré si des données privées sont conservées, expirable et synchronisé avec résolution explicite des conflits ; aucune commande ne doit être confirmée hors ligne sans accusé serveur.
- Les paiements restent désactivés dans l'application tant qu'un fournisseur autorisé, ses contrats, ses clés et les exigences des stores ne sont pas validés. Les paiements mobiles enregistrés manuellement doivent être libellés comme tels.

## Parcours à certifier avant publication

1. Inscription et connexion acheteur ; inscription commerçant avec création de boutique.
2. Session persistante, expiration, déconnexion et réinitialisation de mot de passe.
3. Consultation du catalogue, recherche, fiche produit, disponibilité réelle et photo.
4. Panier, création de commande, confirmation serveur et suivi.
5. Gestion boutique : produits, prix, stock et commandes reçues.
6. Permissions caméra/photothèque demandées au moment utile, refusées sans bloquer le reste de l'application.
7. Liens profonds vers boutique, produit et commande ; reprise après fermeture.
8. Réseau lent, perte de réseau, reprise, double-tap et prévention des commandes dupliquées.
9. Accessibilité, tailles d'écran, clavier, localisation française et prix XOF.
10. Confidentialité, suppression de compte, politique de données et fiches de confidentialité App Store / Google Play.

## Chaîne de livraison

- Android : construire un Android App Bundle (`.aab`), signer avec une clé de release conservée hors du dépôt, puis tester via une piste interne Google Play.
- iOS : construire et signer une archive iOS sur macOS avec l'identité et le profil de provisioning du propriétaire, puis tester via TestFlight.
- Séparer les environnements développement, recette et production ; les builds de recette ne doivent jamais écrire dans la base de production.
- Utiliser des secrets CI dédiés et à privilèges minimaux. Ne jamais commiter certificats, profils, keystores, mots de passe ou clés de signature.
- Conserver les numéros de version, notes de publication, artefacts signés et résultats de tests associés à chaque release.

## Pré-requis qui nécessitent le propriétaire

- Accès au compte Apple Developer de l'organisation/personne éditrice et validation de l'identité légale.
- Accès au compte Google Play Console et validation de l'identité de l'éditeur.
- Nom légal de l'éditeur, coordonnées support, politique de confidentialité publique et URL de suppression de compte.
- Décision sur le domaine officiel et les liens profonds associés.
- Approbation explicite avant tout abonnement développeur, frais de publication ou soumission publique.

## État actuel et critères de sortie

- Le dépôt contient actuellement le frontend React web et l'API ; aucune application Capacitor/Android/iOS n'est encore intégrée.
- Ce document fixe l'architecture cible ; il ne prétend pas qu'un binaire mobile existe ou qu'il a été testé.
- La mise en place native commencera après stabilisation de l'environnement OVH candidat et validation des contrats API/authentification.
- Publication autorisée uniquement après tests automatisés, tests sur appareils réels, revue confidentialité/sécurité et validation des comptes éditeur.
