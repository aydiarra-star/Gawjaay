# Finalisation GawJaay — audit et corrections par lots

Date : 30 décembre 2026
Branche de travail : `arena/fbeab0d8-gawjaay` (branche de session Arena)
Commit de départ : `7a1b2c08b8d5dfc073e270121739422101f8dc9a` (`main`)
Base de production : **non touchée** (aucune lecture ni écriture, aucune migration exécutée)

## Résumé exécutif

Le socle était déjà solide : isolation multi-tenant centralisée, machine à états
des commandes, stock atomique, idempotence POS/marketplace, 196 tests API
existants. Cet audit a trouvé **5 défauts réels** (dont une fuite de données
inter-organisations) et **1 problème de performance**, tous corrigés et couverts
par des tests. Rien n'a été fusionné dans `main`, rien n'a été déployé.

| Lot | Sujet | Défauts trouvés | État |
| --- | --- | --- | --- |
| 1 | Sécurité et isolation des boutiques | 1 (fuite inter-organisations) | Corrigé + testé |
| 2 | Stocks, commandes et ventes | 0 défaut d'intégrité ; 1 incohérence de prix en caisse | Corrigé + testé |
| 3 | PostgreSQL et intégrité des données | 1 (recherche dépendante du moteur) | Corrigé + testé |
| 4 | Authentification et permissions | 2 (escalade OWNER, verrouillage du propriétaire) | Corrigé + testé |
| 5 | Interface marketplace mobile | 1 (clavier téléphonique mobile) | Corrigé |
| 6 | Gestion commerciale et POS | 1 (prix affiché ≠ prix facturé) | Corrigé + testé |
| 7 | Performance et responsive | 1 (N+1 sur les Offres Flash) | Corrigé + testé |
| 8 | Validation globale | — | Typecheck, build, 216 tests |

## Méthode et limites de l'environnement d'exécution

Le bac à sable de cette session **bloque `binaries.prisma.sh`** : les moteurs
natifs Prisma (moteur de requête Rust, moteur de schéma) ne peuvent pas être
téléchargés. Par conséquent :

- `npx prisma db push` (préparation de la base SQLite de test) est impossible ;
- `npm test` tel quel échoue au `globalSetup` **avant** tout test.

Pour obtenir des preuves réelles plutôt que des affirmations, un harnais local
**non commité** a été utilisé pendant la session :

- génération du client Prisma avec le compilateur de requêtes WASM
  (`engineType=client`) et le provider `postgresql` ;
- base de test **PostgreSQL 16 réelle** (PGlite en WebAssembly) exposée par un
  socket TCP, schéma créé en appliquant les **7 migrations du dépôt** ;
- une seule substitution dans le code applicatif pendant l'exécution :
  `src/lib/prisma.ts` instanciait le client avec l'adaptateur `@prisma/adapter-pg`
  au lieu du moteur Rust. Ce fichier a été **restauré à l'identique** avant les
  commits : le code testé est donc le code commité, à cette injection près.

Conséquences à assumer :

- les tests ont tourné sur **PostgreSQL**, pas sur SQLite : c'est plus proche de
  la production, mais le chemin SQLite (dev/CI) n'a pas été rejoué ici ;
- les tests E2E Playwright **n'ont pas été exécutés** (navigateurs non
  téléchargeables dans cet environnement) ;
- aucune vérification Render / Neon / Docker / GitHub Pages n'a été faite : ces
  environnements n'ont pas été contactés.

Commandes réellement exécutées (voir §8 pour les résultats) :

```bash
npm install
npm run typecheck      # shared + api + web
npm run build          # shared + api + web + verify-bundle
npx vitest run --config vitest.pglite.config.ts   # harnais PostgreSQL local
```

---

## LOT 1 — Sécurité et isolation des boutiques

### Défaut n°1 (critique) — références inter-organisations acceptées

**Fichiers** : `apps/api/src/routes/products.routes.ts`,
`apps/api/src/routes/purchases.routes.ts`,
`apps/api/src/routes/categories.routes.ts`,
`apps/api/src/routes/suppliers.routes.ts`.

**Cause** : une clé étrangère Prisma garantit que la ligne référencée **existe**,
pas qu'elle appartient à l'organisation active. Les routes acceptaient
`categoryId`, `supplierId` (produits et achats) et `parentId` (catégories) sans
contrôle de tenant.

**Impact réel démontré** : `GET /suppliers/:id` charge les produits et les achats
par `supplierId`. Un produit de l'organisation A rattaché au fournisseur de
l'organisation B faisait apparaître des données de A dans la fiche fournisseur
consultée par B (nom et identifiant du produit, achats et totaux). C'est une
rupture de l'invariant « chaque table métier porte `organizationId` ».

**Correctif** :

- nouveau module `apps/api/src/lib/organization-refs.ts` :
  `assertOrganizationReference(kind, id, organizationId)` et
  `assertProductReferences(...)` → 400 explicite, aucune écriture ;
- appliqué sur `POST /products`, `PATCH /products/:id`, `POST /products/merchant`,
  `POST /products/:id/stock` (entrée liée à un fournisseur), `POST /purchases` ;
- `POST /categories` et `PATCH /categories/:id` : parent de la même organisation,
  et refus qu'une catégorie soit sa propre parente ;
- défense en profondeur : `GET /suppliers/:id` filtre désormais `products` et
  `purchases` par `organizationId`, ce qui neutralise aussi d'éventuelles
  références historiques incohérentes.

**Tests ajoutés** : `apps/api/test/tenant-references.test.ts` (7 tests) —
catégorie inter-tenant refusée, fournisseur inter-tenant refusé (création et
mise à jour), achat sur fournisseur étranger refusé, auto-référence de catégorie
refusée, acceptation des références légitimes, et non-divulgation de la fiche
fournisseur d'une autre organisation.

**Résultat** : 7/7 tests passés.

---

## LOT 2 — Stocks, commandes et ventes

Audit des invariants : **aucun défaut d'intégrité trouvé**.

Vérifié et confirmé par lecture du code et par les tests existants :

- toute variation de stock passe par `InventoryMovement` (`applyStockChange`) ;
- décrément **atomique conditionnel** (`updateMany … quantity >= qty`) : pas de
  stock négatif sous concurrence, pas de vente du dernier article deux fois ;
- idempotence POS (`Sale.clientRequestId`) et acheteur
  (`Order.clientRequestId`) : un rejeu ne double ni la vente ni le décrément ;
- réception d'achat = seul point d'augmentation du stock fournisseur ;
- remboursement de vente : stock restitué **et** état financier inversé
  (paiements `REFUNDED`, crédit `CANCELLED`) ;
- aucune vente marquée payée sans paiement réellement enregistré.

### Incohérence de prix caisse/serveur (traité au LOT 6)

Le seul écart trouvé sur ce périmètre concerne le **prix affiché en caisse** vs
le prix facturé ; il est corrigé et testé au LOT 6.

**Point signalé, non modifié (décision métier)** : `POST /me/orders` accepte un
`deliveryFee` fourni par l'acheteur (défaut 0). `Store` n'a pas de frais de
livraison configurés, donc rien ne permet aujourd'hui de recalculer ce montant
côté serveur. Tant que la livraison n'est pas paramétrée par boutique, un
acheteur peut donc annoncer 0 F de livraison. À trancher par le propriétaire
(ajouter `Store.deliveryFee` + recalcul serveur, ou retirer le champ).

---

## LOT 3 — PostgreSQL et intégrité des données

### Vérifications réalisées

- `test/migrations.test.ts` (6) : dialecte PostgreSQL des migrations, aucune
  instruction destructrice, garde-fous de l'incident du 2026-10-06 ;
- `test/migrations-postgres.test.ts` (6) : les **7 migrations sont rejouées sur
  un PostgreSQL réel** (PGlite), dans une transaction par migration, et le
  schéma obtenu correspond **exactement** à `schema.prisma` (aucune colonne
  manquante ni orpheline) ;
- `test/verify-prisma-client-regression.test.ts` (3) : cohérence client généré /
  schéma / version CLI.

**Aucune migration n'a été nécessaire** pour les correctifs de cette session :
aucun changement de schéma, donc aucun risque de migration destructive. Aucune
migration n'a été exécutée ailleurs que sur la base isolée du harnais.

### Défaut n°2 — comportement de recherche dépendant du moteur

**Fichier** : `apps/api/src/routes/products.routes.ts`.

**Cause** : `contains` sur `name`/`sku`. Sur SQLite, `LIKE` est insensible à la
casse ; sur PostgreSQL il y est **sensible**. La recherche du catalogue marchand
se comportait donc différemment entre le développement et la production.
(La marketplace avait déjà résolu ce problème via `Product.searchName` ; la
route marchande, elle, était restée sur `name`.)

**Correctif** : recherche sur `Product.searchName` (nom + description + format
normalisés : minuscules, sans accents — même fonction `buildProductSearchText`
que la marketplace), repli sur le nom brut pour les produits antérieurs au
backfill, et test du SKU en majuscules (les SKU générés sont en majuscules).

**Tests ajoutés** : `apps/api/test/catalog-search.test.ts` (4) — insensibilité à
la casse, insensibilité aux accents (les deux sens), SKU saisi en minuscules,
absence de fuite inter-organisation.

**Résultat** : 4/4 tests passés.

### Reste à traiter (documenté, non corrigé)

Recherche insensible à la casse **encore absente** pour `GET /customers?search=`
et pour la recherche d'annonces (`/public/listings?search=`). Le correctif propre
est le même schéma que les produits : colonne normalisée + backfill (migration
additive), donc une migration à préparer et tester sur base isolée. Non faite ici
pour ne pas introduire de migration hors décision explicite.

---

## LOT 4 — Authentification et permissions

Audit : politique de jetons solide — rotation de refresh token **atomique**
(`updateMany` conditionnel), réutilisation détectée, réinitialisation de mot de
passe à usage unique et atomique, messages anti-énumération à la connexion et à
la demande de réinitialisation, secrets JWT distincts, rate limiting global,
cookies httpOnly acceptés.

### Défaut n°3 (élevé) — promotion au rôle OWNER via `PATCH /users/:membershipId`

**Fichier** : `apps/api/src/routes/users.routes.ts`.

**Cause** : `POST /users` refusait de créer un OWNER (« Un seul propriétaire est
autorisé »), mais `PATCH /users/:membershipId` n'appliquait pas la même règle.
`ADMIN` possédant `users:manage`, un administrateur pouvait **s'auto-promouvoir
OWNER** ou promouvoir un autre membre, contournant la règle métier.

**Correctif** : refus (403) d'attribuer le rôle OWNER à une adhésion qui ne l'est
pas encore.

### Défaut n°4 (élevé) — verrouillage du propriétaire

**Cause** : la même route acceptait `isActive: false` sur l'adhésion du
propriétaire. Un ADMIN pouvait donc exclure le propriétaire de sa propre
organisation.

**Correctif** : refus (403) de désactiver une adhésion OWNER — même famille de
règle que « le propriétaire ne peut pas être rétrogradé », déjà présente.

**Tests ajoutés** : `apps/api/test/users-permissions.test.ts` (4) — promotion
refusée, auto-promotion d'un ADMIN refusée, désactivation du propriétaire
refusée, et vérification que les autres rôles restent modifiables (aucune
régression fonctionnelle).

**Résultat** : 4/4 tests passés.

**Point signalé, non modifié** : le rôle `ADMIN` possède toutes les permissions
sauf `subscriptions:manage`, soit presque autant que `OWNER`. Par ailleurs,
`POST /users` accepte une liste `permissions` libre (chaînes non validées contre
le catalogue `ALL_PERMISSIONS`). Aucune de ces deux situations ne permet
d'excéder les droits d'un ADMIN, mais un filtrage sur `isPermission()` serait
plus propre — changement de politique d'administration, donc laissé à l'arbitrage.

---

## LOT 5 — Interface marketplace mobile

Audit de l'expérience acheteur : panier mono-boutique avec confirmation explicite
en cas de changement de boutique, prix jamais calculés côté navigateur,
`PublicProductImage` / `ProductThumb` avec repli, images `loading="lazy"`,
navigation acheteur (`BuyerHeader`, `BuyerBottomNav`), états vides honnêtes,
CTA WhatsApp qui ne crée aucune commande GawJaay.

### Défaut n°5 (moyen) — pas de clavier téléphonique sur mobile

**Fichiers** : `apps/web/src/pages/CheckoutPage.tsx`,
`apps/web/src/pages/RegisterPage.tsx`, `apps/web/src/pages/SettingsPage.tsx`.

**Cause** : champs téléphone en `type="text"` ; sur mobile, l'utilisateur devait
basculer manuellement sur le clavier numérique (saisie `+221…`).

**Correctif** : `type="tel"`, `inputMode="tel"`, `autoComplete="tel"`.

**Nettoyage lié** : `CheckoutPage` envoyait un champ `region` en plus de
`deliveryRegion` (doublon ignoré par le serveur) ; supprimé pour que le contrat
d'appel soit explicite.

**Vérification** : `npm run typecheck` (web) et `npm run build` (bundle vérifié
par `verify-bundle.mjs`). Aucun test E2E Playwright n'a pu être exécuté dans cet
environnement : **la recette visuelle sur iPhone réel reste à faire**.

---

## LOT 6 — Gestion commerciale et POS

Audit : POS avec clé d'idempotence par tentative (jamais réutilisée après succès),
brouillon IndexedDB isolé par `user + organisation + boutique` avec file
d'écritures sérialisées, restauration de brouillon liée au périmètre actif,
paiement partiel + crédit, blocage du crédit sans client identifié.

### Défaut n°6 (élevé, visible en production) — prix affiché ≠ prix facturé

**Fichiers** : `apps/api/src/routes/inventory.routes.ts`,
`apps/web/src/pages/PosPage.tsx`.

**Cause** : `createSale` facture le prix résolu par le serveur
(`effectiveUnitPrice`, Offres Flash incluses), mais `GET /inventory` (source de
la caisse) n'exposait que le prix catalogue. Avec une Offre Flash active, le
règlement envoyé par la caisse (`prix catalogue × quantité`) dépassait le total
recalculé : le serveur refusait la vente (« Le montant payé dépasse le total »)
sans que le caissier puisse comprendre ni corriger.

**Correctif** :

- `GET /inventory` expose pour chaque ligne, **par boutique** : `price` (prix
  réellement facturé, Offre Flash incluse), `normalPrice`, `flashPrice` — résolu
  en une seule requête Flash Offer pour toute la page ;
- la caisse utilise ce prix effectif partout (carte produit, panier, total,
  règlement, lien profond « Vendre » depuis la fiche produit) et signale l'Offre
  Flash appliquée ;
- le serveur continue de **refuser tout encaissement supérieur au total réel**
  (aucun arrondi silencieux, aucun trop-perçu conservé).

**Tests ajoutés** : `apps/api/test/pos-pricing.test.ts` (5) — prix effectif
exposé, prix catalogue sans offre, règlement au prix catalogue refusé (400) vs
vente au prix effectif acceptée (201, stock 10 → 9), retour au prix normal quand
l'Offre Flash est épuisée, disponibilité réelle dans la liste des offres.

**Résultat** : 5/5 tests passés.

---

## LOT 7 — Performance et responsive

### Défaut n°7 — N+1 sur la liste des Offres Flash

**Fichier** : `apps/api/src/routes/flash-offers.routes.ts`.

**Cause** : `GET /flash-offers` exécutait un `findUnique` sur `Inventory` **par
offre** (jusqu'à 100 allers-retours base pour un affichage) et les sérialisait.

**Correctif** : une seule lecture groupée (`OR` sur les couples
`storeId`/`variantId`), puis mapping en mémoire ; le marquage des offres
expirées/épuisées est conservé (aucune suppression, aucun stock modifié).

**Test** : la disponibilité (`available = min(stock, quota restant)`) et le
marquage `EXPIRED` sont couverts dans `pos-pricing.test.ts`.

### Vérifications sans correctif nécessaire

- index `organizationId` présents sur les tables métier (seul
  `Subscription.organizationId` est unique, donc déjà indexé) ;
- pagination bornée sur les listes métier (`/products` page+pageSize,
  `/marketplace` 20–50 par page, `/sales`, `/orders`, `/customers` : `take`) ;
- recherche marketplace déjà normalisée (`Product.searchName`) et facettes
  calculées en une passe ;
- images `loading="lazy"`, bundle production 375 Ko (105 Ko gzip) vérifié sans
  référence locale interdite.

**Points signalés, non modifiés** : `GET /inventory` et
`GET /public/shops/:slug` ne sont pas paginés. Borner ces réponses risquerait de
faire disparaître un produit de la caisse (rupture affichée à tort) : la décision
doit être prise avec une vraie stratégie de pagination côté POS.

---

## LOT 8 — Validation globale

### Résultats réels (harnais PostgreSQL isolé)

| Vérification | Commande | Résultat |
| --- | --- | --- |
| Typecheck shared + api + web | `npm run typecheck` | **OK** (0 erreur) |
| Build complet + vérification de bundle | `npm run build` | **OK** (375 Ko / 105 Ko gzip, aucune référence locale) |
| Tests API (19 fichiers) | `npx vitest run --config vitest.pglite.config.ts` | **215/216 passés** (1 échec = limite du harnais, voir ci-dessous) |
| Dont nouveaux tests | 20 tests ajoutés (7 + 4 + 4 + 5) | **20/20 passés** |
| Migrations sur PostgreSQL réel | `test/migrations-postgres.test.ts` | **6/6 passés** (7 migrations, schéma = `schema.prisma`) |
| `npm test` standard (SQLite) | `npm test` | **Non exécutable ici** — moteur Prisma non téléchargeable (`binaries.prisma.sh` bloqué) ; à exécuter en CI |
| E2E Playwright desktop/mobile | `npm run test:e2e` | **Non exécuté** — navigateurs non installables dans cet environnement |
| Déploiement / Render / Neon / Pages | — | **Non exécuté** (aucune action d'infrastructure autorisée) |

Un seul test échoue dans le harnais :
`merchant.test.ts > conserve produit, stock et vente après reconnexion à la base`
(« Connection terminated unexpectedly »). Il appelle `prisma.$disconnect()` puis
réutilise immédiatement le singleton. Avec le moteur Rust (SQLite en CI,
PostgreSQL en production) la reconnexion est automatique et ce test passe ; avec
un **adaptateur de pilote** (utilisé ici parce que les moteurs natifs ne sont pas
téléchargeables), `$disconnect()` détruit le pool définitivement et la requête
suivante échoue. Ce n'est donc pas un défaut applicatif du code de production.

**Dette technique à retenir** : si GawJaay migre un jour vers Prisma avec
adaptateur de pilote (Prisma 7, Neon serverless), le singleton
`apps/api/src/lib/prisma.ts` ne survivra plus à un `$disconnect()` ; il faudra
recréer le client (ou ne jamais le déconnecter pendant la vie du processus).

### Git

- commits distincts par lot sur la branche de session ;
- `main` n'est **pas** modifiée, aucun push forcé, aucune fusion ;
- aucun secret, aucune variable d'environnement de production touchés ;
- aucun fichier de harnais ni artefact de test commité.

---

## Blocages restants avant un lancement commercial

Ces points ne sont **pas** des correctifs de code ; ils restent bloquants et
proviennent de l'audit de mise en service du 30/12/2026, non rejoué ici :

1. Vérifier le dernier déploiement Render (commit servi, `/api/v1/health`,
   `database.connected`, migrations sans erreur) — le dernier déploiement vérifié
   datait du 30/11/2026.
2. Sauvegarde chiffrée **hors** fournisseur + restauration isolée comparée.
3. Resend / `EMAIL_FROM` : récupération de compte réellement testée.
4. Décision sur le paiement (un seul prestataire pour le pilote).
5. Recette iPhone + réseau lent, notamment les interruptions pendant la caisse.
6. Politique de confidentialité, CGU, conservation/suppression des données.

## Décisions soumises au propriétaire (non prises ici)

- `deliveryFee` fourni par l'acheteur (LOT 2) : recalcul serveur ou suppression ?
- Recherche insensible à la casse pour clients et annonces (LOT 3) : migration
  additive de normalisation à préparer ?
- `ADMIN` quasi équivalent à `OWNER` (LOT 4) : réduire la matrice de permissions ?
- Pagination de `GET /inventory` (LOT 7) : quelle stratégie pour la caisse ?

**Conclusion : GawJaay n'est pas encore déclaré prêt pour un lancement commercial.**
Les correctifs de cette session suppriment une fuite de données inter-boutiques,
une escalade de privilèges et deux incohérences visibles en caisse/recherche, mais
les vérifications de déploiement, de sauvegarde/restauration, d'email et de
recette mobile n'ont pas été réalisées dans cet environnement.

---

# Phase 2 — compléments demandés (même branche, PR #92)

Cette section documente les travaux complémentaires réalisés **sur la même
branche** que l'audit initial, sans reprise à zéro et sans fusion ni déploiement.
Tous les correctifs de la phase 1 (sécurité, isolation des boutiques,
permissions, recherche, caisse) et leurs commits sont conservés.

## 1. Correctifs techniques supplémentaires

### 1.1 Offres Flash — réactivation d'une offre désactivée

- **Problème** : `GET /flash-offers` marquait les offres terminées par un
  `update` par identifiant. Une offre que le marchand venait de passer en
  `DISABLED` pouvait être réécrite en `EXPIRED`, et le statut `EXHAUSTED` posé par
  une vente concurrente pouvait être écrasé : l'offre « ressuscitait ».
- **Fichiers** : `apps/api/src/services/flash-offers.service.ts`,
  `apps/api/src/routes/flash-offers.routes.ts`.
- **Correctif** : la clôture est centralisée dans `closeFlashOffer`, qui n'écrit
  que si `status = 'ACTIVE'` (`updateMany` conditionnel). Le nettoyage déclenché
  par la lecture est exécuté dans une seule transaction, offre par offre.

### 1.2 Transfert de stock inter-organisations

- **Problème** : `POST /inventory/transfer` acceptait une variante appartenant à
  une autre organisation et créait une ligne `Inventory` chez le marchand
  appelant (écriture inter-tenant).
- **Fichier** : `apps/api/src/routes/inventory.routes.ts`.
- **Correctif** : la variante est résolue avec `product.organizationId` de
  l'organisation active ; sinon 404 « Variante introuvable », aucune écriture.

### 1.3 Recherche PostgreSQL des produits historiques (`searchName` NULL)

- **Problème** : la migration M3 a ajouté `Product.searchName` sans backfill ; les
  produits créés avant n'étaient plus trouvables par la recherche normalisée.
- **Fichiers** : `apps/api/prisma/migrations/20261230_backfill_product_search_name/migration.sql`
  (nouvelle migration), `apps/api/src/routes/products.routes.ts`,
  `apps/api/src/services/discovery.service.ts`, `packages/shared/src/discovery.ts`.
- **Correctif** : migration **additive et idempotente** (`UPDATE … WHERE
  "searchName" IS NULL`, `translate` + `regexp_replace`, aucune extension
  `unaccent` requise), plus un repli applicatif borné (résolution en mémoire des
  lignes encore NULL) pour que la recherche fonctionne avant son exécution.
- Aucune destruction de donnée : les `searchName` déjà renseignés ne sont jamais
  modifiés.

### 1.4 Cohérence de prix caisse / serveur

- **Problème** : la caisse pouvait afficher un sous-total construit sur le prix
  local alors que le serveur facturait le prix réel ; un refus serveur laissait le
  panier incohérent.
- **Fichiers** : `apps/api/src/services/sales.service.ts`,
  `apps/web/src/pages/PosPage.tsx`.
- **Correctif** : le sous-total est calculé sur le prix serveur, les lignes du
  panier sont resynchronisées sur les prix serveur, le stock est rechargé après
  un refus. Le refus renvoie désormais un message exploitable (« Le montant
  encaissé (X F) ne couvre pas le total recalculé (Y F)… ») avec le détail
  `paid` / `total` / `remaining`.

### 1.5 Concurrence caisse / commandes marketplace

- **Fichiers** : `apps/api/test/concurrency.test.ts` (nouveau).
- **Couvert** : POS contre commande marketplace sur le dernier article (une seule
  réussite, un seul mouvement de stock, jamais de stock négatif), stock = 2 (les
  deux opérations coexistent), deux ventes caisse simultanées, quota Flash = 1
  (une seule vente au prix Flash), offre désactivée jamais réactivée.

## 2. Correctifs visuels mobile (LOT 5)

Objectif : alléger l'accueil sans reconstruire l'interface, sans toucher au
desktop, sans retirer de fonctionnalité.

- **En-tête mobile** : les quatre boutons d'action dupliqués (Marketplace,
  Vendre, Panier, Compte) sont retirés en mobile ; la navigation inférieure les
  porte déjà. L'en-tête ne garde que l'identité GawJaay (logo vert/orange +
  baseline) et passe de 60 px à 44 px de haut (`components/BuyerNav.css`,
  `components/BuyerHeader.tsx` inchangé dans sa structure).
- **Bannière verte plus basse** : padding, texte et espacements réduits, hauteur
  d'art réduite sur petit écran (`pages/MarketplacePage.css`).
- **Produits plus tôt** : ordre de l'accueil revu — héros → catégories → produits
  réels du backend → cartes Boutiques/Entreprises → bannière Offres Flash
  (affichée uniquement si des offres Flash réelles existent).
- **Catégories mises en évidence** : nom en gras, sous-titre « Filtrer les
  produits », icône plus lisible, ombre douce.
- **Filtres secondaires dans un panneau mobile** : bouton « Filtres »
  (`aria-expanded`, `aria-controls`) ; panneau replié par défaut en mobile,
  toujours ouvert en desktop.
- **États vides corrigés** : message distinct selon la présence de filtres, avec
  action « Réinitialiser les filtres » (produits et annonces).
- **Harmonisation** : suppression des puces orange forcées de la marketplace,
  CTA de la bannière Flash en vert de marque (contraste lisible sur fond ambre).
- **Navigation inférieure** : cinq destinations vérifiées (Accueil, Boutiques,
  Publier, Panier, Compte), FAB central conservé, lien `#produits` honoré ;
  « Publier » ne renvoie plus un acheteur connecté sans boutique vers une page
  qui le ramène aussitôt à la marketplace.
- **Régressions E2E assumées et rejouées** : `buyer-header-mobile.spec.ts` décrit
  le nouveau contrat (identité visible, navigation d'en-tête masquée, hauteur
  ≤ 56 px, barre inférieure présente, desktop inchangé) ; `marketplace.spec.ts`
  et `ui-ux-m4.spec.ts` ouvrent explicitement le panneau de filtres via
  `apps/web/e2e/utils/filters.ts`. Aucune assertion n'a été supprimée ou
  affaiblie : les mêmes contrôles sont exécutés, l'ouverture du panneau est
  ajoutée.

## 3. Tests exécutés (résultats réels)

Environnement : Node 22.22.3, npm 10.9.8, Prisma 6.19.3, PostgreSQL réel isolé
(PGlite en socket local, base créée et détruite par test). Aucune base de
production ni de préproduction n'a été touchée.

| Commande | Résultat |
| --- | --- |
| `npx tsc -p apps/api/tsconfig.json --noEmit` | OK |
| `npm run typecheck` (racine, 3 workspaces) | OK |
| `npm run build` (shared + api + web + `verify:bundle`) | OK — « aucune référence interdite » |
| Suite API complète (PostgreSQL isolé, 21 fichiers) | **227/228**, 1 échec documenté ci-dessous |
| `test/concurrency.test.ts` (isolé) | 5/5 |
| `test/search-backfill.test.ts` (isolé) | 5/5 |
| `test/tenant-references.test.ts` + `test/catalog-search.test.ts` | 13/13 |
| Migrations appliquées par le harnais | 8 (dont la nouvelle migration de backfill) |

### Échec restant — documenté précisément

`apps/api/test/merchant.test.ts:196` — « conserve produit, stock et vente après
reconnexion à la base » :

```
PrismaClientKnownRequestError: Invalid `prisma.product.findUnique()` invocation
  await prisma.$disconnect();
  const product2 = await prisma.product.findUnique(...)
Server has closed the connection.
```

Cause : ce test simule un redémarrage de l'API par `prisma.$disconnect()` puis
réutilise le singleton. Avec l'**adaptateur driver** du harnais isolé, la
déconnexion ferme définitivement le socket PGlite ; sous le moteur Prisma
standard (CI, SQLite/PostgreSQL), la reconnexion est automatique et le test
passe. Le test n'a **pas** été modifié ni affaibli : il reste la référence du
comportement attendu. Il est instable dans le harnais (réussi et échoué selon
l'ordre d'exécution), jamais en CI.

**Conséquence assumée : 227/228 n'est pas une validation complète.** La
validation complète repose sur la CI standard (SQLite + moteur Prisma + E2E
Playwright desktop/mobile) : résultats réels en §7.

## 4. Tests non exécutés dans cet environnement (et pourquoi)

| Test | Raison |
| --- | --- |
| `npm test` standard (SQLite + moteur Prisma) | Téléchargement des moteurs Prisma bloqué dans l'environnement (`binaries.prisma.sh` injoignable) |
| E2E Playwright desktop/mobile locaux | Navigateur Chromium non installable ici (téléchargement externe bloqué) |
| `prisma migrate deploy` sur PostgreSQL réel de production | Interdit : aucune migration exécutée hors environnement isolé |
| Paiement Stripe de bout en bout | `PAYMENTS_MODE=disabled`, aucune clé de test fournie |

Les E2E modifiés sont donc rejoués **par la CI**, qui installe Chromium et
exécute `npm run test:e2e` sur les projets `desktop` et `mobile`.

## 5. Problèmes restants (non corrigés, décision ou environnement requis)

1. **`deliveryFee` fourni par l'acheteur** (`apps/api/src/routes/client.routes.ts`).
   Le sous-total est calculé serveur, mais les frais de livraison restent une
   valeur cliente. Aucun tarif de livraison n'existe dans le modèle `Store` :
   corriger proprement exige une **règle métier** (tarif boutique ou grille
   région) — donc une décision du propriétaire, pas un correctif silencieux.
2. **Webhook Stripe** (`apps/api/src/routes/payments.routes.ts:137-150`) : le
   paiement est marqué `SUCCESSFUL` sur la foi de `session.payment_status` sans
   comparer `session.amount_total` au total de la commande. Recommandation :
   refuser (et alerter) tout écart avant de marquer payé. Non corrigé ici car
   non testable sans clés Stripe de test et touche au règlement financier.
3. **`proofUrl` de livraison** (`apps/api/src/routes/deliveries.routes.ts:49`) :
   `z.string().url()` accepte tout schéma. Aucun écran ne l'affiche aujourd'hui
   (risque latent). À contraindre à `https` lors de l'arrivée de l'UI de preuve.
4. **Recette iPhone + réseau lent** et **recette de restauration de sauvegarde** :
   impossibles ici (matériel et secrets). Ce sont les deux vérifications qui
   bloquent encore un lancement commercial.
5. **`searchName` pour clients et annonces** : le backfill ne couvre que les
   produits ; la même normalisation reste à décider pour `Customer` et `Listing`.

## 6. État Git et PR

- Branche de travail : `arena/fbeab0d8-gawjaay` (aucune autre branche touchée,
  aucun force-push, aucun reset destructif).
- `main` : **aucun commit, aucun merge, aucun push de ma part**. Elle a en
  revanche reçu, pendant la session, la PR **#91** (`4b71297`, « éviter les
  sondes PostgreSQL concurrentes après timeout »), fusionnée hors de mon
  intervention (point de départ de cette branche : `7a1b2c0`). Cette évolution ne
  recouvre aucun fichier de la présente PR (`apps/api/src/lib/db-status.ts`,
  `apps/api/src/lib/single-flight-probe.ts`, son test) : `git merge-tree` ne
  signale aucun conflit et GitHub indique `mergeable_state = clean` sur la
  nouvelle base `4b71297`.
- PR #92 : ouverte, base `main` (`4b71297`), 15 commits, **non fusionnée**.
- Déploiements : les déploiements présents sur le dépôt visent `main` et datent
  d'avant/indépendamment de cette branche (le dernier, `4b71297`, suit la fusion
  de #91). **Aucun déploiement n'a été déclenché par cette branche ou par moi.**
- Commits de cette phase (du plus ancien au plus récent) :
  - `216ad6f` — `fix(core): fiabiliser Offres Flash, stock, recherche et prix caisse/marketplace`
  - `654dcc9` — `feat(web): alléger l'accueil marketplace et l'en-tête mobile`
  - `c031a14` — `docs(audit): consigner les correctifs et la refonte visuelle de la phase 2`
  - `11ada41` — `test(concurrency): vérifier l'invariante de course, pas l'ordre d'arrivée`
  - `48d346e` — `test(e2e): vérifier l'accès au panier et l'identité, pas l'emplacement des widgets`
  - `7c1cd8b` — `test(e2e): ouvrir le panneau de filtres de façon stable + annotations GitHub`
  - ce document (commit de documentation).

## 7. Validation CI — résultats réels (critère de référence)

Les trois workflows du dépôt s'exécutent sur chaque commit poussé. Résultats du
dernier commit de code (`7c1cd8b`), sur la branche
`arena/fbeab0d8-gawjaay` :

| Workflow | Contenu | Résultat |
| --- | --- | --- |
| **GawJaay CI** | installation verrouillée, génération Prisma, `npm run typecheck`, `npm test` (SQLite), `npm run build`, `verify:bundle`, base SQLite isolée, **E2E Playwright desktop + mobile** | ✅ succès (exécution 52694973921) |
| **Commerce validation 2026** | `build:shared`, typecheck API + web, `npm test` (SQLite) | ✅ succès (52694973924) |
| **M5 validation** | `db:push`, typecheck, `npm test`, build, `verify:bundle`, **E2E desktop/mobile** + rapports de diagnostic | ✅ succès (52694973886) |

Points importants :

- Les **228 tests API passent en CI** (moteur Prisma standard, SQLite) : l'échec
  de reconnexion décrit en §3 n'est propre qu'au harnais PGlite local.
- Les **E2E passent sur desktop et mobile**, y compris les deux specs réécrites
  pour le nouveau contrat visuel et l'ouverture explicite du panneau de filtres.
- `main` n'a reçu aucun commit et la PR n'a été ni fusionnée ni déployée.

### Ce que la CI a réellement rattrapé (traçabilité)

Trois défauts ont été trouvés par la CI, corrigés, puis re-validés — la suite
locale ne pouvait pas les voir :

1. `test/concurrency.test.ts` imposait que la **caisse** gagne la course
   POS/commande. Sur SQLite l'ordre d'arrivée donne parfois la victoire à la
   confirmation de commande (200) : le test exige désormais l'invariante
   « exactement une réussite, exactement un conflit » (`11ada41`).
2. `ui-ux-m4.spec.ts` exigeait le lien **Panier dans l'en-tête**. Il vit
   désormais dans la barre inférieure en mobile : le test suit le lien réellement
   visible et vérifie l'arrivée sur `/cart` (`48d346e`).
3. `e2e/utils/filters.ts` ré-interrogeait le bouton « Filtres » après le clic,
   alors que son libellé devient « Masquer » : l'assertion ne résolvait plus rien
   en mobile. Le helper vérifie maintenant la visibilité du panneau
   (`7c1cd8b`), et le rapporteur `github` produit des annotations lisibles.

Aucun test n'a été supprimé, affaibli ou remplacé par une version moins
exigeante : les assertions déplacées vérifient des parcours réels.

---

# Phase 3 — audit final avant fusion

Objectif : PR techniquement sûre, cohérente et prête pour la revue humaine.
Aucune fusion, aucun déploiement. Les correctifs des phases 1 et 2 sont conservés
intacts ; seuls des fichiers nouveaux ou liés au paiement/livraison changent.

## 1. Webhook Stripe (priorité absolue)

### Ce qui a été audité, point par point

| Vérification exigée | État avant | État après |
| --- | --- | --- |
| Signature Stripe | HMAC recalculé, mais comparé en hexadécimal à un digest brut : **tous les webhooks étaient refusés** (400). Une seule signature `v1` prise en compte | Comparaison correcte à temps constant, plusieurs `v1` acceptées (rotation de secret), fenêtre d'horodatage 300 s (rejeu refusé) |
| Montant réellement payé | Ignoré (`order.total` écrit sans contrôle) | `amount_total` entier **strictement égal** au total recalculé serveur, sinon aucun succès |
| Montant attendu | Non comparé | Comparé (total serveur, jamais une valeur cliente) |
| Devise | Non vérifiée | `xof` exigé (devise facturée, sans décimale) |
| Identifiant de session | Non contrôlé | `cs_…` obligatoire ; la ligne de paiement est retrouvée par cette référence |
| Identité de la commande | `metadata.orderId` seul | `orderId` existant **et** `metadata.organizationId` cohérent avec l'organisation de la commande |
| Webhooks répétés | Mise à jour non conditionnelle, risque de double confirmation | Transitions conditionnelles `WHERE status = 'PENDING'`, journal de succès écrit une seule fois, succès jamais rétrogradé |
| Montant/Devise incohérents | Paiement marqué `SUCCESSFUL` | Aucun succès : audit `payment.stripe_mismatch`, paiement laissé `PENDING`, réponse 200 (pas de rejeu infini), rapprochement humain |

Un écart n'écrit **aucun** paiement réussi. Le journal de succès
(`payment.stripe_paid`) est écrit après validation de la transaction.

### Tests (`apps/api/test/stripe-webhook.test.ts` — 22 cas, aucun paiement réel)

Événements construits et signés en local avec un secret de test
(`STRIPE_WEBHOOK_SECRET` de `vitest.config.ts`) : aucun appel réseau, aucune carte.
Couverts : signature absente/malformée/autre secret/corps modifié/rejouée hors
fenêtre/rotation de secret, montant inférieur, supérieur, absent, non entier,
devise `eur`, commande inconnue, organisation incohérente, absence de metadata,
`payment_status` non payé, événement répété (un seul paiement, une seule
confirmation), non-rétrogradation après échec, échec idempotent, corps vide.

## 2. Frais de livraison (`deliveryFee`)

### Règles existantes identifiées

- `Order.deliveryFee` était fixé à la création de la commande à partir du corps de
  la requête de l'acheteur (`POST /me/orders`).
- `Delivery.fee` existe côté marchand (PATCH `/deliveries/:id`), indépendant de la
  commande.
- **Aucun tarif dans `Store`** (ni par région, ni seuil de gratuité).
- L'interface web n'envoie jamais `deliveryFee` : en pratique, toutes les
  commandes réelles ont des frais à 0.

### Solution serveur retenue (sans inventer de tarif)

1. `createOrder` **ignore** toute valeur cliente : `deliveryFee = 0`, total =
   sous-total recalculé serveur (prix réels, Offres Flash incluses).
2. La route publique **refuse** explicitement une valeur non nulle (400,
   message « Les frais de livraison sont fixés par la boutique, pas par
   l'acheteur. ») au lieu de la corriger en silence : l'acheteur ne peut pas
   modifier le prix, et un client mal configuré le voit immédiatement.
3. Aucun changement de comportement pour les commandes réelles (0 auparavant).

### Décisions commerciales à valider (non prises ici)

| Option | Mise en œuvre | Effet | Points à trancher |
| --- | --- | --- | --- |
| A. Tarif fixe par boutique | `Store.deliveryFee Int @default(0)` + champ dans les réglages boutique ; `createOrder` lit `store.deliveryFee` | Simple, prévisible | Gratuité ? Plafond ? Boutiques multi-zones ? |
| B. Grille par région | Table `DeliveryRate(storeId, region, fee)` | Réaliste au Sénégal | Maintenance, couverture des régions |
| C. Frais fixés par le marchand après commande | `Delivery.fee` + ajustement `Order.deliveryFee`/`total` avant paiement | Souple (livraison négociée) | Réajustement du total après création de session Stripe, accord acheteur |

Recommandation technique : **A** pour le pilote (colonne additive, défaut 0, aucun
impact sur l'existant), puis **B** si la demande le justifie.

## 3. URL de preuve de livraison (`proofUrl`)

`z.string().url()` acceptait `javascript:`, `data:`, `file:` et toute adresse
interne. La validation `lib/safe-url.ts` impose désormais : HTTPS, aucun
identifiant dans l'URL, hôte public (IP littérales refusées), noms réservés
refusés (`localhost`, `*.local`, `*.internal`, `*.lan`, `*.home`, `*.corp`…),
caractères de contrôle refusés, longueur ≤ 500.

Tests (`test/delivery-proof-url.test.ts`, 21 cas) : 4 URL acceptées et 20 refusées
(schémas dangereux, loopback, privées, métadonnées cloud, IPv6, identifiants,
injection d'en-tête, URL démesurée) + 7 cas côté API (stockage accepté / refusé
sans écriture).

## 4. Cohérence Git

- Le dépôt local avait été restauré depuis un instantané antérieur aux commits :
  la branche pointait sur `7a1b2c0` avec un arbre partiel. Recovery **sans perte** :
  sauvegarde dans un `stash`, vérification que toutes ses modifications existaient
  déjà dans `origin/arena/fbeab0d8-gawjaay`, puis avance en *fast-forward* sur le
  commit poussé (`271cd2c`). Le stash est conservé.
- Le dépôt était **shallow** (`4b71297` comme frontière), ce qui faisait apparaître
  `main` comme une histoire non liée : `git fetch --unshallow` a rétabli l'historique.
- Commit manquant identifié : **`4b71297`** — `fix(api): éviter les sondes
  PostgreSQL concurrentes après timeout (#91)`, fusionné dans `main` pendant la
  session (hors de mon intervention). Fichiers concernés : `src/lib/db-status.ts`,
  `src/lib/single-flight-probe.ts`, son test — **aucun recouvrement** avec cette PR.
- Mise à jour compatible : **merge** de `origin/main` dans la branche (commit
  `7f5a8f6`). Pas de rebase, pas de force-push, aucune réécriture d'historique,
  `main` non modifiée. La branche est désormais à **0 commit de retard**.

## 5. Validation de la phase 3

| Contrôle | Résultat |
| --- | --- |
| `npm run typecheck` (3 workspaces) | ✅ |
| `npm run build` + `verify:bundle` | ✅ |
| Suite API complète sur PostgreSQL réel isolé (PGlite, 25 fichiers) | **296/297** |
| Échec restant | `merchant.test.ts:196` — `$disconnect()` puis réutilisation du singleton : artefact de l'adaptateur driver du harnais, passe en CI (test non modifié, déjà documenté en phase 2) |
| Nouveaux tests de cette phase | 50 (22 Stripe + 21 preuve de livraison + 7 frais de livraison) |
| Migrations | aucune nouvelle : 8 migrations appliquées par le harnais |

Tests non exécutables dans cet environnement (inchangé) : `npm test` standard en
local (moteurs Prisma non téléchargeables), E2E Playwright locaux (Chromium non
installable), `migrate deploy` sur base réelle, paiement Stripe de bout en bout
(aucune clé). Les E2E et la suite standard sont rejoués par la CI.

### Résultats CI du commit `3420091`

| Workflow | Contenu | Résultat |
| --- | --- | --- |
| **GawJaay CI** | typecheck, `npm test` (SQLite), build, `verify:bundle`, **E2E desktop + mobile** | ✅ (exécution 52707929450) |
| **M5 validation** | `db:push`, typecheck, `npm test`, build, E2E + rapports | ✅ (52707929408) |
| **Commerce validation 2026** | `build:shared`, typecheck API + web, `npm test` | ✅ (52707929464) |

Les 50 nouveaux tests passent aussi en CI (SQLite) : les contrôles Stripe, la
validation des URL de preuve et les frais de livraison ne dépendent pas du moteur
de base de données. PR #92 : 21 commits, 44 fichiers, `mergeable_state = clean`
sur `main` (`4b71297`), **0 commit de retard**, non fusionnée, aucun déploiement.

Remarque de configuration : si `STRIPE_WEBHOOK_SECRET` est absent, le webhook
échoue volontairement en `400` (fail-closed) : aucun paiement ne peut être
marqué réussi sans secret partagé.

---

# Phase 3.1 — durcissement du contrôle d'identité Stripe

## Défaut corrigé

Le contrôle d'organisation était **conditionnel** :

```ts
if (announcedOrg && announcedOrg !== order.organizationId) { … }
```

Un webhook **sans `metadata.organizationId`** (ou avec une valeur vide) passait donc
le contrôle d'identité et pouvait confirmer un paiement. Comportement interdit.

## Contrôle d'identité — avant / après

| Cas | Avant | Après |
| --- | --- | --- |
| `metadata.orderId` absent | refusé (`ignored`, audit `payment.stripe_unknown_order`) | refusé — valeur non textuelle, vide ou faite d'espaces également refusée |
| `metadata.orderId` vide | refusé | refusé (audit avec `reason: missing_order_metadata`) |
| `metadata.organizationId` absent | **accepté** (défaut) | refusé — `mismatch` / audit `payment.stripe_mismatch`, `reason: organization_missing` |
| `metadata.organizationId` vide ou espaces | **accepté** | refusé — `organization_missing` |
| `metadata.organizationId` d'une autre organisation | refusé (`organization_mismatch`) | refusé — `organization_mismatch` + `announcedOrganizationId` dans l'audit |
| `metadata.organizationId` strictement identique | accepté | accepté — poursuit devise → montant → session suivie |
| Référence `cs_…` non enregistrée dans `OrderPayment` | **un paiement était créé** | refusé — `session_not_tracked`, aucun paiement créé ni confirmé |

Aucune écriture n'a lieu avant ces contrôles. En cas d'échec : aucun paiement
`SUCCESSFUL`, aucune confirmation de commande, le paiement préexistant reste
`PENDING`, et une trace `payment.stripe_mismatch` est journalisée avec la raison.
La réponse HTTP ne contient que `{ received, outcome }` — ni identifiant, ni motif.

Durcissement complémentaire : la session Stripe doit correspondre à une ligne
`OrderPayment` réellement créée pour la commande (`reference = cs_…`, `method =
CARD`). Un webhook dont la session n'est pas suivie ne peut plus créer de paiement.

## Tests (`apps/api/test/stripe-webhook.test.ts` — 32 cas, +10)

Nouveaux cas : `organizationId` absent, chaîne vide, espaces seuls, autre
organisation, organisation d'une **autre commande**, organisation strictement
identique (succès + absence d'audit de refus) ; `orderId` absent et vide ; session
non suivie ; commande sans aucun paiement carte suivi. Chaque refus vérifie
explicitement : aucun paiement `SUCCESSFUL`, aucune confirmation, paiement
préexistant toujours `PENDING`, trace d'audit `payment.stripe_mismatch` avec la
raison attendue.

## Résultats de validation

| Contrôle | Résultat |
| --- | --- |
| `test/stripe-webhook.test.ts` (PostgreSQL isolé) | **32/32** |
| Suite API complète (PostgreSQL isolé, 25 fichiers) | **306/307** — unique échec : `merchant.test.ts:196`, artefact `$disconnect` + adaptateur driver du harnais (passe en CI, test inchangé) |
| `npm run typecheck` (3 workspaces) | ✅ |
| `npm run build` + `verify:bundle` | ✅ |

Aucun test supprimé ni affaibli ; aucun secret ni configuration de paiement modifié.

## Risque résiduel connu

Si l'écriture de la ligne `OrderPayment` échouait après la création de la session
Stripe (fenêtre de quelques millisecondes), le webhook serait désormais refusé
(`session_not_tracked`) et la commande resterait `PENDING` jusqu'à rapprochement
manuel. C'est le prix assumé du durcissement : aucun paiement ne peut plus être
inventé côté serveur.
