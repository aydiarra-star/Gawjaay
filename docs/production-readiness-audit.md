# Audit de préparation à la mise en service — GawJaay

Date : 30 décembre 2026 (Europe/Paris)  
Branche audit : `main`  
Commit de référence : `7020cdbf4d79b53d4c2116998f9a12bb0353ee73`

## Verdict exécutif

**Le socle applicatif et la base Neon sont présents, mais GawJaay n'est pas encore validé pour un lancement commercial réel.** Le point le plus urgent est de rétablir une preuve de déploiement et de santé applicative récente : le service Render répond encore aux sondes de liveness, mais son dernier déploiement visible date du 30 novembre 2026.

Cet audit est une vérification documentaire et technique non destructive. Aucun paiement, compte, produit, commande ou donnée commerciale n'a été créé. Aucune variable secrète n'a été lue ni modifiée.

## Architecture constatée

| Composant | État vérifié au 30/12/2026 |
| --- | --- |
| Dépôt | `aydiarra-star/Gawjaay`, branche par défaut `main`. |
| Frontend | GitHub Pages : `https://aydiarra-star.github.io/Gawjaay/`. Le workflow de smoke test vérifie le bundle publié et sa configuration API. |
| API | Service Render `gawjaay-api`, Oregon, plan Free, branche `main`, non suspendu. URL : `https://gawjaay-api.onrender.com`. |
| Dernier déploiement Render | Déploiement `dep-dc6gsa0473hc73boqlqg`, commit `7020cdb`, statut `live`, terminé le 30/11/2026 à 05:49 UTC. Aucun déploiement plus récent n'apparaît dans les dix derniers déploiements consultés. |
| Logs Render | Des appels `GET /api/v1/health/live` répondent 200 le 29/12/2026, mais quatre erreurs Prisma `Error in PostgreSQL connection: Error { kind: Closed }` sont également enregistrées le 29/12/2026 à 07:46 UTC. La liveness ne contacte pas PostgreSQL ; l'état actuel de la connexion métier doit être vérifié. |
| Base active | Projet Neon `winter-frog-10213499`, branche primaire `main`, PostgreSQL 16, état `ready`. |
| Ancienne base Render | Le Blueprint contient encore une définition de base Render Free historique avec expiration documentée au 29/12/2026. Ne pas la considérer comme base active ni comme sauvegarde vérifiée. |
| Migrations Prisma | 7 migrations réussies constatées dans `_prisma_migrations`. |
| Schéma | 33 tables applicatives ; 61 clés étrangères contrôlées et validées. |
| Sauvegardes Neon | Bucket privé `gawjaay-backups`, 14 objets de sauvegarde listés lors du précédent contrôle de cette session, dernière sauvegarde datée du 30/12/2026. Cela reste une sauvegarde dans le même fournisseur que la base. |

## Base de données — contrôles non destructifs

Branche Neon contrôlée : branche primaire `main` (`br-polished-smoke-bhbnjgei`).

| Contrôle | Résultat |
| --- | ---: |
| Tables applicatives | 33 |
| Migrations Prisma réussies | 7 |
| Clés étrangères | 61 |
| Clés étrangères non validées | 0 |
| Utilisateurs | 1 |
| Organisations | 1 |
| Boutiques | 1 |
| Produits | 0 |
| Ventes | 0 |
| Commandes | 0 |
| Clients | 0 |
| Fournisseurs | 0 |

La base est structurée, mais les tables métier sont pratiquement vides. Les tests fonctionnels doivent donc être exécutés sur une base de test isolée ; il ne faut pas injecter de fausses données dans la production.

La branche Neon primaire est actuellement signalée comme non protégée (`protected=false`). Activer une protection et définir une procédure de migration/restauration sont des tâches de durcissement à effectuer sans interrompre le service.

## Configuration Render — variables et limites de vérification

La liste de noms de variables accessible dans les métadonnées Render contient notamment :

- `DATABASE_URL` et `DATABASE_URL_UNPOOLED`
- `DATABASE_PROVIDER`
- `MIGRATIONS_STRICT`
- `DB_PUSH_FALLBACK`
- `JWT_ACCESS_SECRET` et `JWT_REFRESH_SECRET`
- `APP_PUBLIC_URL`
- `PAYMENTS_MODE`
- `BACKUP_RSA_PRIVATE_KEY`

La liste ne contient pas `RESEND_API_KEY`, `EMAIL_FROM`, `STRIPE_SECRET_KEY` ni `STRIPE_WEBHOOK_SECRET`.

Les valeurs secrètes n'ont pas été consultées. Il reste donc à confirmer dans le tableau de bord Render que les paramètres effectifs sont bien `MIGRATIONS_STRICT=true`, `DB_PUSH_FALLBACK=false` et que les secrets JWT respectent la politique de production.

### Récupération du mot de passe

Le code API et les pages frontend de récupération sont présents. L'envoi réel dépend de Resend. En l'absence des variables `RESEND_API_KEY` et `EMAIL_FROM`, le parcours ne peut pas être considéré comme opérationnel en production. Il faut vérifier un domaine expéditeur, configurer ces deux variables et tester un vrai email avant le pilote.

### Paiement

Le code de paiement Stripe existe dans `apps/api/src/routes/payments.routes.ts` : création de Checkout, vérification de signature du webhook et confirmation de commande après paiement validé. Le mode de paiement est désactivé dans le Blueprint par défaut. Les variables Stripe ne figurent pas dans la liste actuelle des variables Render ; aucun paiement réel n'est donc déclaré opérationnel par cet audit.

Les paiements manuels (espèces, Wave, Orange Money, Free Money, Wizall et crédit) doivent rester explicitement distingués d'un encaissement automatique. Ne jamais marquer une commande payée sans confirmation vérifiée du prestataire ou enregistrement manuel légitime.

## CI, déploiement et PR en attente

Le workflow CI du commit de référence vérifie typecheck, tests API, build, bundle et tests E2E desktop/mobile. Le workflow `Production smoke` associé à ce commit est réussi. Il contrôle le bundle GitHub Pages, l'URL API publiée, puis `/api/v1/health` et les indicateurs `database.connected`, `database.schema` et `database.mode`.

Cette réussite est associée au commit du 30/11/2026 ; elle ne remplace pas un nouveau contrôle public effectué le 30/12/2026.

Trois PR fonctionnelles préexistantes restent ouvertes (auxquelles s'ajoute la présente PR d'audit #89) :

- **PR #84** — infrastructure OVHcloud et sauvegarde indépendante chiffrée. CI réussie, mais l'environnement externe réel n'est pas confirmé comme provisionné.
- **PR #85** — feuille de route des applications iOS/Android ; documentation uniquement.
- **PR #86** — intégration PayTech. Elle ne doit pas être fusionnée telle quelle sans arbitrage : `main` contient déjà une intégration Stripe, avec routes et variables différentes. PR #84 et PR #86 modifient en outre plusieurs des mêmes fichiers PayTech ; elles se chevauchent. Éviter deux systèmes de paiement concurrents et réconcilier les tests, les webhooks et la configuration avant de retenir une seule implémentation.

## Blocages de lancement

- [ ] Vérifier immédiatement `/api/v1/health` sur l'API publique et résoudre les quatre erreurs Prisma `Closed` observées dans les logs du 29/12.
- [ ] Déployer et vérifier une version récente de l'API Render depuis un commit validé de `main`.
- [ ] Exécuter un nouveau smoke test public couvrant GitHub Pages, API, connexion PostgreSQL et état des migrations.
- [ ] Vérifier les valeurs effectives des paramètres Render sans exposer les secrets.
- [ ] Configurer Resend et tester réellement la récupération de compte.
- [ ] Mettre en place une copie de sauvegarde chiffrée indépendante de Neon, puis effectuer une restauration isolée et comparer les données.
- [ ] Protéger la branche Neon primaire et formaliser la procédure de changement de schéma.
- [ ] Décider du fournisseur de paiement pour le pilote : Stripe existant ou autre prestataire après onboarding marchand ; ne pas fusionner PayTech en parallèle.
- [ ] Compléter politique de confidentialité, conditions d'utilisation, conservation/suppression des données et contact de support.
- [ ] Refaire les tests métier et E2E sur une base isolée avec des scénarios réalistes.
- [ ] Tester sur iPhone et connexion mobile lente, notamment les interruptions réseau pendant la caisse et les commandes.

## Ordre de finalisation recommandé

1. **Production / déploiement** : vérifier le commit servi, l'API complète et PostgreSQL aujourd'hui.
2. **Sauvegardes / reprise** : rendre la copie externe réellement disponible et restaurer sur une base isolée.
3. **Comptes** : activer Resend, tester le parcours de récupération et vérifier les messages anti-énumération.
4. **Commerce** : rejouer les parcours produits, stock, caisse, clients, achats, commandes et rapports en environnement de test.
5. **Paiement** : choisir un seul prestataire pour le pilote, tester signatures, idempotence, statuts et erreurs.
6. **Mobile / conformité** : recette iPhone, réseau lent, confidentialité et support.
7. **Livraison** : PR revue, CI verte, smoke test public récent, déploiement contrôlé et rapport de recette.

## Règles de sécurité pour la suite

- Ne jamais modifier directement `main` ; travailler par branches et PR.
- Ne jamais exécuter `db push --accept-data-loss` sur la production.
- Ne jamais supprimer ou réinitialiser des données de production pour faciliter les tests.
- Ne jamais publier de secrets, tokens, URL contenant un mot de passe ou données personnelles.
- Ne jamais déclencher de paiement réel, d'abonnement payant ou de changement de plan sans validation explicite.
- Toute restauration doit viser une base isolée et vide, après vérification du schéma et de l'historique des migrations.
- Toute modification doit rester additive, testée et sans régression.

## Limites de cet audit

- Les métadonnées GitHub, les PR, les fichiers de configuration, les statuts CI, les métadonnées Render, les logs Render, les métadonnées Neon et des requêtes SQL en lecture seule ont été consultés.
- Les valeurs des secrets Render n'ont pas été lues.
- La liveness Render du 29/12 ne prouve pas l'état de PostgreSQL ; quatre erreurs de connexion Prisma `Closed` ont été observées à 07:46 UTC le même jour. Leur cause et la reconnexion effective restent à établir.
- Le test HTTP direct de l'API et de GitHub Pages n'a pas pu être établi par l'outil web dans cette session.
- Aucun déploiement, changement de configuration Render/Neon, paiement ou écriture en base de production n'a été effectué.
