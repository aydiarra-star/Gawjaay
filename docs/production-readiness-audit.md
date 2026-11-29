# Audit de préparation à la mise en service — GawJaay

Date : 29 novembre 2026 (Europe/Paris)  
Dépôt : [aydiarra-star/Gawjaay](https://github.com/aydiarra-star/Gawjaay)  
Commit de référence : `44525c45fe001e2f3bb9bb24cddf268bfd877ee3`

## Verdict

**Le socle technique est maintenant déployé et répond, mais GawJaay n'est pas encore prêt pour une ouverture commerciale générale ni pour recevoir des données réelles de commerçants.**

Les éléments confirmés : API Render en ligne, PostgreSQL connecté, migrations strictes appliquées, frontend GitHub Pages publié et configuré vers la bonne API, parcours bana-bana renommé, changement de mot de passe protégé, publication Pages limitée à `main`.

Les blocages restants sont principalement la durée de vie de la base gratuite, l'absence de sauvegarde/restauration vérifiée, la récupération de compte par email, le SMS, les paiements en ligne, le portail fournisseur autonome si celui-ci est requis, et les tests directs depuis un réseau public.

## État réellement observé

| Élément | État vérifié |
| --- | --- |
| API Render | Service `gawjaay-api`, URL `https://gawjaay-api.onrender.com`, plan Free, région Oregon, auto-déploiement actif. |
| PostgreSQL | `gawjaay-db`, PostgreSQL 16, statut `available`, plan Free, région Oregon. Expiration affichée : **29/12/2026**. |
| Démarrage strict | Journaux Render : `strict=true`, `dbPushFallback=false`, PostgreSQL joignable dès la première tentative. |
| Migrations | 7 migrations détectées, aucune en attente ; `prisma migrate deploy` terminé sans erreur. |
| Initialisation | Client Prisma vérifié ; backfill recherche exécuté sur une base neuve (0 produit sur 0) ; API démarrée en environnement production. |
| Santé | Les sondes Render `GET /api/v1/health` répondent HTTP 200 de façon répétée. Le corps JSON n'a pas été récupéré directement depuis cet environnement. |
| Frontend | Branche `gh-pages` publiée, URL canonique `https://aydiarra-star.github.io/Gawjaay/`, base `/Gawjaay/`, configuration runtime pointant vers l'API Render. |
| SPA | `404.html` restaure les routes profondes (`/marketplace`, `/app`, etc.) avant le chargement de l'application. |
| Publication | Le workflow Pages ne publie désormais que depuis `main`, même avec `workflow_dispatch`. |
| Blueprint | `autoSync=false`, statut `paused` ; le dernier plan a retourné `no_changes`. Les changements d'infrastructure nécessitent une approbation explicite. |

Le déploiement Render du commit `3940db17325150be0cd990e2e9197d75c76a6202` est confirmé `live`. Le déploiement de contrôle du commit `44525c45fe001e2f3bb9bb24cddf268bfd877ee3` a également été confirmé `live`.

## Corrections fusionnées et publiées

| PR | Correction | État |
| --- | --- | --- |
| #64 | Sens de lecture du bandeau et slogan officiel | Fusionnée |
| #65 | Migrations de production strictes, repli destructif désactivé | Fusionnée |
| #67 | Documentation alignée sur les garde-fous Render | Fusionnée ; 3 validations réussies |
| #68 | Authentification obligatoire sur le changement de mot de passe ; révocation des refresh tokens | Fusionnée ; 3 validations réussies |
| #69 | Parcours vendeur sans boutique fixe présenté comme « Bana-bana / ambulant » | Fusionnée ; 3 validations réussies |
| #70 | Publication Pages réservée à `main`, test de non-régression et exemple d'environnement corrigé | Fusionnée ; 3 validations réussies |

Le bundle Pages actuellement publié contient le libellé « Bana-bana / ambulant » et le message de confirmation correspondant. Le schéma interne `INDIVIDUAL` est conservé sans migration ; le statut bana-bana est déclaratif et non certifié.

## Blocages P0 — avant données réelles

- [ ] **Base durable.** La base PostgreSQL Free expire le 29 décembre 2026. Ne pas y engager les données réelles des commerçants. Une solution persistante doit être choisie avant cette échéance. Aucun passage à une offre payante ni migration régionale sans accord explicite.
- [ ] **Sauvegarde et restauration.** Aucun backup réel ni exercice de restauration n'a été vérifié. Définir la rétention, les accès et le chiffrement ; réussir une restauration sur un environnement séparé.
- [ ] **Test public de bout en bout.** La configuration GitHub Pages et les logs Render sont vérifiés, mais l'environnement d'exécution de cet audit ne résout pas les domaines publics par DNS. Cela ne prouve pas une panne du site ; il reste à tester depuis un réseau externe : chargement, CORS, inscription, connexion, création boutique, produit, vente/commande et consultation des données.
- [ ] **Récupération de compte.** Aucun fournisseur d'email transactionnel n'est connecté ; le parcours « mot de passe oublié » ne peut pas envoyer de lien réel.
- [ ] **Protection du compte par SMS.** Aucun fournisseur SMS n'est connecté ; la livraison du code n'est pas opérationnelle.

## P1 — à cadrer avant l'ouverture générale

- [ ] **Portail fournisseur.** Les fournisseurs sont actuellement des fiches rattachées à l'organisation d'une boutique, avec achats et dettes. Ils ne disposent pas encore d'un compte autonome pour gérer leur catalogue, leurs offres ou leurs commandes. Si les fournisseurs doivent être des utilisateurs directs de GawJaay, construire et tester ce parcours.
- [ ] **Paiement en ligne et abonnements.** `PAYMENTS_MODE=disabled` ; les abonnements payants ne sont pas activables. Les paiements manuels enregistrés dans l'application ne prouvent pas qu'un paiement Wave/Orange Money/carte a été encaissé par une passerelle.
- [ ] **Surveillance et alertes.** Mettre en place des alertes sur disponibilité, base, erreurs API, échecs de déploiement et migrations. Contrôler dans la réponse de santé `database.connected`, `database.schema` et `database.mode`, pas seulement HTTP 200.
- [ ] **Région d'hébergement.** L'API et la base sont en Oregon, loin du marché sénégalais visé. Mesurer la latence réelle avant le pilote ; toute migration vers une autre région doit inclure une procédure de transfert de base et une validation préalable.
- [ ] **Vérification des vendeurs.** Les types `Bana-bana / ambulant`, `Commerçant` et `Entreprise` sont déclaratifs ; ne pas afficher « vérifié » ou « certifié » sans un vrai processus de contrôle.
- [ ] **Conformité.** Finaliser les conditions d'utilisation, la confidentialité, la conservation/suppression des données et les procédures de support et de signalement.

## P2 — préparation opérationnelle

- [ ] Guide de démarrage des boutiques de quartier et vendeurs ambulants.
- [ ] Tests sur téléphones réels, petits écrans et connexions lentes.
- [ ] Procédure de retour arrière après un déploiement et exercice d'incident.
- [ ] Vérifier les liens et routes profondes depuis plusieurs appareils et réseaux.

## Ce qui ne doit pas être annoncé comme disponible

- Paiement par carte ou paiement mobile encaissé automatiquement par GawJaay.
- Abonnement payant et facturation récurrente.
- Vérification officielle d'identité ou certification des vendeurs.
- Portail autonome des fournisseurs.
- Récupération de mot de passe par email ou vérification SMS tant que les prestataires ne sont pas configurés.

## Règles de lancement

1. Ne pas créer de produits, stocks, boutiques, commandes ou chiffres fictifs pour embellir la démonstration.
2. Ne pas inviter de commerçants à saisir des données réelles dans la base gratuite expirant le 29/12/2026.
3. Ne pas acheter d'offre, changer de région ou créer un service payant sans accord explicite.
4. Ne considérer GawJaay prêt pour un pilote qu'après base durable, sauvegarde restaurée, test public de bout en bout et parcours de récupération de compte défini.
5. Ne considérer l'ouverture générale qu'après les points P0/P1 adaptés au périmètre commercial choisi.

## Limites de cet audit

- Les statuts Render, journaux de démarrage, configuration GitHub Pages et validations GitHub ont été contrôlés via les intégrations connectées.
- Les ouvertures HTTP directes depuis l'environnement de travail ont échoué sur la résolution DNS/sortie réseau. Cela **ne prouve pas** que le site ou l'API soit indisponible.
- Aucun compte commerçant réel ni aucune donnée métier réelle n'ont été créés pendant cet audit.
- Aucun changement payant, aucune migration de région et aucune modification de plan n'ont été effectués.
