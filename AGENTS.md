# GawJaay — notes pour les agents

SaaS multi-tenant (comptabilité + boutique + marketplace), monorepo npm workspaces.

## Structure
- `apps/api` — Express + Prisma + SQLite/PostgreSQL. **Source de vérité** : prix, stock, paiements, permissions, créances.
- `apps/web` — React 18 + Vite + React Router. SPA statique.
- `packages/shared` — types et helpers partagés (rôles, permissions).

## Règles produit non négociables
- **Aucune donnée fictive présentée comme réelle.** Un compte neuf affiche 0. Les jeux d'exemple sont étiquetés `DEMO` (`apps/api/prisma/seed*.ts`).
- **Isolation multi-tenant** via `x-organization-id` + table `Membership` (`apps/api/src/middleware/tenant.ts`). Le frontend n'est jamais la seule protection.
- Le serveur recalcule prix/stock/crédit ; jamais le navigateur.

## Commandes
```bash
npm run typecheck            # shared + api + web
npm test                     # tests API (unitaires + intégration, isolation incluse)
npm run build                # shared + api + web
npm run test:e2e             # Playwright (desktop + mobile) — nécessite un build E2E
```

## Frontend / déploiement
- URL publique : `https://aydiarra-star.github.io/Gawjaay/` (GitHub Pages, branche `gh-pages`, racine).
- **Le build Pages DOIT utiliser `VITE_BASE_PATH=/Gawjaay/`**, sinon les assets sont référencés à la racine et la page est **blanche**.
- URL de l'API résolue à l'exécution : `window.__GAWJAAY_CONFIG__.apiUrl` (`apps/web/public/config.js`) → `VITE_API_URL` → repli local (dev uniquement).
- `npm run connect:api -- https://<service>/api/v1` : écrit `config.js`, build avec le bon base, publie sur `gh-pages`.
- E2E : construire d'abord `VITE_API_URL=http://localhost:4000/api/v1 npm run build:e2e -w @gawjaay/web` (le `dist/` par défaut est un build Pages, non compatible E2E).

## CI / workflows
- Toute modification de workflow passe par une branche dédiée et une PR. Le workflow Pages (`.github/workflows/deploy-pages.yml`) publie sur `gh-pages` uniquement depuis `refs/heads/main`, y compris avec `workflow_dispatch` ; les lancements manuels depuis une autre branche sont ignorés. `VITE_API_URL` est facultative : à défaut, le workflow utilise l'URL Render publique configurée en repli.
- `apps/web/scripts/verify-bundle.mjs` fait **échouer** tout build contenant `localhost`, `127.0.0.1` ou un runtime éphémère (`all-hands.dev`, `prod-runtime`).
- Le health check Render et Docker doit viser `/api/v1/health/live` (liveness sans SQL) pour ne pas réveiller en continu une base serverless. `/api/v1/health` est la sonde complète : elle vérifie PostgreSQL et le statut des migrations.

## Backend en production
- API Render : `https://gawjaay-api.onrender.com`, service `gawjaay-api`, région Oregon, plan Free, `autoDeploy=yes`. Un merge sur `main` déclenche un déploiement du service.
- PostgreSQL actif : projet Neon `gawjaay-production`, PostgreSQL 16, région AWS Europe Central (Frankfurt), plan Free, 1 GiB de stockage par branche, 100 CU-heures mensuelles, historique PITR 6 h. Le compute Free utilise l'auto-suspend par défaut (5 min) ; le compte ne permet pas de modifier ce délai. `DATABASE_URL` doit être poolée pour l'API et `DATABASE_URL_UNPOOLED` directe pour Prisma Migrate/pg_dump. La base Render `gawjaay-db` reste une ressource de secours temporaire qui expire le **29/12/2026**, mais elle n'est plus utilisée par l'API.
- Blueprint Render : `autoSync=false`, statut `paused`. Le service déploie les commits automatiquement, mais les changements d'infrastructure dans `render.yaml` exigent une planification et une approbation explicites. Le dernier `plan_blueprint` a retourné `no_changes`.
- **Migrations de production :** Render exécute réellement `MIGRATIONS_STRICT=true` et `DB_PUSH_FALLBACK=false`. Ne jamais activer le repli `prisma db push --accept-data-loss` en production. Une migration en échec doit bloquer le démarrage, pas masquer l'erreur en mode dégradé.
- Vérification Neon du 2026-11-29 : les 7 migrations Prisma sont appliquées ; 33 tables métier et `_prisma_migrations` existent ; snapshot manuel `gawjaay-post-migrations-2026-11-29` créé puis restauré avec succès sur une branche de test (`gawjaay-restore-drill`), qui contient aussi 33 tables et 7 migrations. Cette preuve couvre une restauration interne Neon, pas encore une sauvegarde hors fournisseur.
- **Sondes :** Render/Docker utilisent `/api/v1/health/live` sans SQL pour ne pas réveiller Neon toutes les minutes. `/api/v1/health` est le diagnostic complet ; vérifier `database.connected`, `database.schema` et `database.mode`.
- **Client Prisma :** généré au build pour PostgreSQL et vérifié par `apps/api/scripts/verify-prisma-client.mjs`. Le CLI Prisma reste une dépendance de production, alignée sur `@prisma/client` via le lockfile.
- Après chaque merge sur `main`, contrôler le dernier déploiement Render : statut `live`, logs `strict=true dbPushFallback=false`, base joignable, migrations sans erreur, puis API démarrée. Ne pas considérer un build Docker réussi comme une preuve de démarrage réussi.
- **Récupération de compte :** interface et API de récupération déployées ; transport email indépendant du parcours d'authentification, avec Resend comme premier adaptateur HTTPS. L'envoi réel reste désactivé tant que `EMAIL_API_KEY` (ou l'ancien `RESEND_API_KEY`), `EMAIL_FROM` et `APP_PUBLIC_URL` ne sont pas configurés. Le fournisseur se sélectionne avec `EMAIL_PROVIDER` ; tout nouvel adaptateur doit conserver les mêmes tests et ne modifier ni les jetons ni les comptes.
- **Téléphone/SMS :** aucun fournisseur SMS configuré. La vérification téléphonique n'est pas obligatoire pour le parcours cœur du MVP ; ne pas la présenter comme opérationnelle. Elle pourra être ajoutée après contrat/crédits SMS.
- **Fournisseurs :** dans le périmètre actuel, ce sont des fiches de gestion propres à chaque boutique (achats, dettes, contacts), pas des comptes utilisateurs externes. Un portail autonome fournisseur est hors MVP et n'est pas un blocage de mise en service.
- **Paiements :** espèces et paiements mobiles enregistrés manuellement sont utilisables si l'interface les présente explicitement comme manuels. Aucun paiement en ligne ni abonnement automatique n'est activé. Une passerelle doit être contractualisée et approuvée avant tout encaissement automatique.
- Les profils vendeurs restent déclaratifs, sans vérification officielle.
- Ne jamais activer une offre payante, déplacer la région ou remplacer la base sans accord explicite du propriétaire.

## Inscription (boutique de quartier + compte acheteur)
- Le côté vendeur de GawJaay est exclusivement réservé aux commerçants disposant d'une boutique de quartier. `BUSINESS` crée un compte → organisation → première boutique → profil vendeur MERCHANT → dashboard.
- `CUSTOMER` crée uniquement un compte acheteur (User + tokens), sans organisation, boutique, adhésion ni profil vendeur ; il peut consulter la marketplace et passer des commandes.
- Les profils vendeurs historiques `INDIVIDUAL` sont conservés pour l'historique mais ne peuvent plus publier et ne sont plus exposés dans la marketplace publique. L'API refuse de créer de nouveaux profils `INDIVIDUAL`.
- **Champs facultatifs vides = chaîne vide** (et non clé absente) : l'API les normalise en « non fourni » (`emptyToUndefined` dans `apps/api/src/routes/auth.routes.ts`) avant validation des champs facultatifs.
- Messages d'erreur explicites : le serveur renvoie des messages français (`error.message` = messages du schéma zod, repli par code dans `apps/api/src/middleware/error.ts`) avec `details[]` (`path`, `message`) ; `RegisterPage` les affiche sous le champ concerné et surligne le champ (`aria-invalid`).
- Confirmation de création : `navigate('/app' | '/seller', { state: { accountCreated: true } })` + composant `SignupSuccess` (monté dans `AppLayout` et `SellerHubPage`). Aucun message de réussite n'est affiché si le serveur n'a pas créé le compte.
- Couverture : `apps/api/test/auth.test.ts` (refus des comptes hors périmètre, boutique, messages explicites) et `apps/web/e2e/signup.spec.ts` (parcours réel desktop + mobile).
- Le frontend publié pointe l'API via `config.js` (`window.__GAWJAAY_CONFIG__.apiUrl`), écrit par `npm run connect:api -- <url>/api/v1`.
- **Photos produit et cross-origin** : Helmet pose `Cross-Origin-Resource-Policy: same-origin` par défaut, ce qui fait **bloquer** les images servies par l'API lorsqu'elles sont intégrées par le frontend Pages (origine différente → `ERR_BLOCKED_BY_RESPONSE.NotSameOrigin`). La route publique `GET /api/v1/public/products/:id/photo` pose donc explicitement `cross-origin` ; le reste demeure `same-origin`. Testé dans `apps/api/test/marketplace-m4.test.ts`.
- Hébergement : `render.yaml` (API Docker + PostgreSQL) ou `docker-compose.yml` (VPS). GitHub Pages n'héberge **pas** l'API.
- **Publication Pages** : la publication de production est assurée par `.github/workflows/deploy-pages.yml` après un push sur `main` ; le job refuse les exécutions depuis une autre branche. Le script CLI `npm run connect:api` reste un outil manuel et nécessite un jeton Git avec `contents: write`.

## Invariants de sécurité et d'intégrité (à préserver)

- **Références inter-tables = isolation.** Une clé étrangère Prisma garantit que la ligne
  visée existe, pas qu'elle appartient à l'organisation. Toute référence fournie par le
  client (`categoryId`, `supplierId`, `parentId`, …) passe par
  `apps/api/src/lib/organization-refs.ts` (`assertOrganizationReference` /
  `assertProductReferences`). Sans ce contrôle, `GET /suppliers/:id` exposait les produits
  et achats d'une autre organisation. Les routes de lecture croisées (`/suppliers/:id`)
  refiltrent par `organizationId` par défense en profondeur. Test : `test/tenant-references.test.ts`.
- **Un seul propriétaire.** `POST /users` et `PATCH /users/:membershipId` refusent tous
  deux d'attribuer `OWNER`, et la désactivation d'une adhésion `OWNER` est refusée
  (sinon un ADMIN, qui a `users:manage`, peut s'auto-promouvoir ou verrouiller le
  propriétaire). Test : `test/users-permissions.test.ts`.
- **Prix de caisse = prix serveur.** `GET /inventory` expose `price` (prix réellement
  facturé, Offre Flash incluse), `normalPrice` et `flashPrice` par boutique ; le POS
  encaisse ce prix. Facturer un autre montant fait refuser la vente (le serveur ne
  conserve jamais de trop-perçu). Test : `test/pos-pricing.test.ts`.
- **Recherche indépendante du moteur.** `contains` est insensible à la casse sur SQLite
  mais **sensible** sur PostgreSQL : toute recherche passe par une colonne normalisée
  (`Product.searchName`, `buildProductSearchText` / `normalizeSearchTerm` de
  `@gawjaay/shared`). Tests : `test/catalog-search.test.ts`. Reste à faire : clients
  (`/customers?search=`) et annonces (`/public/listings?search=`) — nécessite une
  migration additive de normalisation.
- **Aucune migration sans preuve.** Les migrations sont rejouées sur un PostgreSQL réel
  (`test/migrations-postgres.test.ts`, PGlite) et comparées à `schema.prisma`. Toute
  nouvelle migration doit rester additive et être testée sur base isolée, jamais sur la
  production.

## Marketplace M4 — « Acheter » (parcours acheteur)
- Principe conservé : *« GawJaay donne l'information. L'acheteur décide. »* Aucun classement / score / note / « meilleure vente ».
- Backend : `Order.clientRequestId` (nullable) + index unique `(storeId, clientRequestId)` → **idempotence** (double clic / retry = une seule commande). Migration additive `20261006_marketplace_m4` (aucune suppression).
- Détail public : `GET /api/v1/public/products/:id` (offres réelles par boutique, variantes, prix résolu serveur ; jamais de coordonnées GPS, prix d'achat ni SKU). Service `getPublicProduct`.
- Commande acheteur : `POST /api/v1/me/orders` (prix recalculé serveur, dispo vérifiée, `clientRequestId` accepté), `GET /me/orders`, `GET /me/orders/:id` (+ `cancellable`), `POST /me/orders/:id/cancel`.
- Survendre : `applyStockChange` décrémente le stock de façon **atomique conditionnelle** (`updateMany` avec `quantity >= qty`) → jamais de stock négatif sous concurrence.
- Coordonnées boutique : `PATCH /stores/:id` accepte `latitude`/`longitude` **nullable** (retrait explicite possible). Jamais exposées publiquement.
- Web : pages `ProductDetailPage` (`/product/:id`), `CartPage` (`/cart`), `CheckoutPage` (`/checkout`), `MyOrdersPage` (`/orders`), `OrderDetailPage` (`/orders/:id`) ; `CartContext` (localStorage `gawjaay.cart`, **un seul magasin par panier**, le serveur reste l'autorité) ; `BuyerHeader`. CTA « Commander via WhatsApp » (contact direct, ne crée aucune commande GawJaay).
- Paiement : **aucun paiement en ligne** ; l'UI ne présente jamais une commande comme payée sans paiement réel (`payments` SUCCESSFUL).
- Tests : `apps/api/test/marketplace-m4.test.ts` (16) ; e2e `apps/web/e2e/buyer.spec.ts` (desktop + mobile).
- **Déploiement M4** : le parcours acheteur (détail produit, panier, commande, annulation et WhatsApp) est présent sur `main` et dans le bundle Pages publié. Préserver la compatibilité frontend/API lors des prochaines migrations ; ne jamais présenter un paiement WhatsApp comme un paiement encaissé par GawJaay.

## Produit / Stock (expérience marchand)
- **Produit ≠ stock.** Le produit est « ce que je vends » ; le stock « ce que je possède ». Toute variation de stock passe par un mouvement `InventoryMovement` (jamais un simple nombre modifié).
- Conditionnements : liste fermée dans `packages/shared/src/packaging.ts` (`PACKAGING_TYPES`, `PACKAGING_LABELS`, `formatPackaging`, `packagingLine`). `Product.packaging` + `Product.format` (ex. `sac` + `50 kg`).
- Seuil d'alerte : `Product.alertThreshold` (produit) ; `ProductVariant.lowStockThreshold` (variante, 0 = repli sur le produit). États exposés par `/inventory` : `low`, `out`.
- Photos : **pas de filesystem éphémère** (Render Free). La photo est une data-URI base64 persistée en base (`Product.imageData` / `imageMime`), bornée par `MAX_IMAGE_BYTES` (~700 Ko) et validée côté serveur (`packages/shared/src/media.ts` + `apps/api/src/lib/media.ts`). `imageUrl` reste prioritaire si un hébergement externe est branché un jour.
  - Route marchande protégée : `GET/PUT/DELETE /api/v1/products/:id/photo` (en-tête `x-organization-id`). Le front la charge via `ProductThumb` (fetch + blob, cache par produit), car `<img>` ne peut pas porter l'en-tête.
  - Route publique (marketplace/vitrine) : `GET /api/v1/public/products/:id/photo` — ne sert que si produit actif + `marketplaceVisible` + stock public. Le front l'utilise via `PublicProductImage`.
- Parcours marchand : `POST /products/merchant` (produit + stock initial `INITIAL` en une transaction), `POST /products/:id/stock` (`ENTRY`), `POST /products/:id/sale` (vente rapide, prix recalculé serveur via `createSale`).
- Images côté web : `apps/web/src/lib/image.ts` (`prepareProductImage` redimensionne à 1280 px et compresse en JPEG avant envoi).
- Les données de démo restent étiquetées `DEMO` (`prisma/seed*.ts`) ; aucun chiffre fictif n'est présenté comme réel.
