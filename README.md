# GawJaay — Vends vite, vends mieux.

Plateforme SaaS **multi-tenant** de gestion commerciale pensée pour les commerçants du Sénégal :
produits, stock, ventes (POS), clients, fournisseurs, achats, commandes en ligne, livraisons,
marketplace et tableau de bord.

> **Ce README est la source de vérité du dépôt.** Il décrit uniquement ce qui existe réellement.
> Aucune fonctionnalité n'est présentée comme disponible si elle ne l'est pas.

---

## 1. État réel du produit

| Domaine | État |
| --- | --- |
| Authentification (inscription, connexion, refresh, changement de mot de passe) | ✅ Fonctionnel (testé) |
| Récupération du mot de passe | 🟡 Parcours UI/API ajouté ; activation réelle conditionnée à une clé Resend et un domaine expéditeur vérifié |
| Isolation multi-tenant (organisation) | ✅ Fonctionnel (testé) |
| Produits & variantes | ✅ Fonctionnel |
| Stock (entrées, sorties, transferts, inventaire, historique) | ✅ Fonctionnel (testé) |
| Ventes / POS + crédit client | ✅ Fonctionnel (testé) |
| Clients & créances | ✅ Fonctionnel |
| Fournisseurs, achats & réceptions | ✅ Fonctionnel (testé) |
| Commandes en ligne (machine à états + stock) | ✅ Fonctionnel (testé) |
| Livraisons & livreurs | ✅ Fonctionnel |
| Tableau de bord & rapports (données réelles) | ✅ Fonctionnel (testé) |
| Boutique publique & marketplace | ✅ Fonctionnel (testé) |
| Abonnements (plans & limites côté serveur) | ✅ Fonctionnel — activation des plans **payants non connectée** |
| Encaissement **espèces, Wave, Orange Money, Free Money, Wizall** et vente à crédit | ✅ Fonctionnel (interne, sans prestataire) |
| **Paiement en ligne via PayTech** | 🟡 **Intégration serveur + IPN authentifiée et tests automatisés ; activation réelle conditionnée aux clés PayTech et à une recette Sandbox** |\n| **Paiement par carte via Stripe** | 🟡 **Intégration existante, activation conditionnée aux clés Stripe** |

**Aucune donnée fictive n'est présentée comme réelle.** Le tableau de bord affiche `0` tant
qu'aucune vente réelle n'existe. Le jeu de démonstration (`prisma/seed.ts`) est explicitement
préfixé `DEMO`.

---

## 2. Architecture (monorepo npm workspaces)

```
gawjaay/
├── apps/
│   ├── api/        API REST Express + Prisma (source de vérité métier)
│   └── web/        Frontend React + Vite (SPA)
├── packages/
│   └── shared/     Types, rôles, permissions, plans, machine à états (partagés)
├── .github/workflows/
│   ├── ci.yml            Typecheck + tests API + build web
│   └── deploy-pages.yml  Déploiement du frontend sur GitHub Pages
└── tsconfig.base.json
```

### Répartition des responsabilités

- **`apps/api`** — seule source de vérité pour les **prix, le stock, les paiements, les
  permissions et l'isolation des organisations**. Le frontend n'est jamais une barrière de sécurité.
- **`packages/shared`** — logique pure réutilisable (rôles, permissions, statuts, plans, devise XOF).
- **`apps/web`** — interface React. Consomme l'API via `VITE_API_URL`.

### Modèle de sécurité

- Authentification par **JWT** (access + refresh révocables, `RefreshToken` en base).
- **Isolation multi-tenant** : chaque requête métier porte un en-tête `x-organization-id`,
  vérifié par le middleware `requireOrganization` contre les `Membership` de l'utilisateur.
  Une organisation ne peut jamais lire ni modifier les données d'une autre (couvert par
  `test/tenant-isolation.test.ts`).
- **Permissions par rôle** (`OWNER`, `ADMIN`, `MANAGER`, `VENDEUR`, `STOCK`) appliquées côté serveur.
- Mots de passe hachés (bcrypt), secrets JWT refusés s'ils sont faibles en production.
- Limitation de débit globale (`express-rate-limit`), en-têtes `helmet`, CORS restreint.

---

## 3. Interface & design system (2026)

L'interface est un « Commerce OS » qui réunit trois univers dans une identité unique :
**Marketplace** (découverte, plus visuelle), **Boutique** (opérations, plus dense) et
**Comptabilité** (analyse, plus analytique). La cohérence vient d'un design system partagé,
aujourd'hui décliné dans une identité « **Teranga** » : vert émeraude profond, or métallique
et orange vif, inspirée de l'hospitalité sénégalaise.

- **Tokens** (`apps/web/src/styles.css`) : fonds ivoire/sable, **vert émeraude** (navigation,
  surfaces de marque), **or métallique** (badges promo, étoiles, bordures de luxe), **orange vif**
  (CTA principaux, bannières phares) ; échelle d'espacement 4pt, rayons et élévations cohérents.
- **Icônes** (`apps/web/src/components/icons.tsx`) : jeu de 30 icônes SVG monochromes (traits
  1.6px), remplaçant les emojis pour un rendu net et professionnel.
- **Composants** (`apps/web/src/components/ui.tsx`) : `PageHead`, `Section`, `Card`, `Stat`,
  `Alert`, `Spinner`, `SkeletonGrid`, `EmptyState`, `SearchField`, `StatusBadge`, `Avatar`, `Chips`.
- **Composants premium** (`apps/web/src/components/premium.tsx`) : `TerangaBanner` (bannière
  dégradée émeraude → or → orange), `Stars` (notation en étoiles dorées), `ProductDownloadButton`
  (fiche produit téléchargeable, générée depuis les données réelles du serveur).
- **Navigation** : sidebar groupée par univers sur desktop, barre inférieure « au pouce » sur mobile.
- **Motion** : transitions courtes et intentionnelles ; `prefers-reduced-motion` respecté.
- **Chiffres financiers** : chiffres tabulaires, hiérarchie forte (montant héros → KPI → détail).

Règle maintenue : **aucune donnée inventée**. Les états vides, les zéros et les jeux de
démonstration (`DEMO`) restent explicites. Le bouton de téléchargement produit une fiche
textuelle reprenant les données fournies par le serveur (nom, prix, stock, boutique) — aucune
valeur n'est fabriquée côté navigateur.

---

## 4. Prérequis

- Node.js ≥ 20
- npm ≥ 10

## 5. Installation

```bash
npm install
cp apps/api/.env.example apps/api/.env
npm run db:push      # crée/maj la base SQLite (apps/api/prisma/dev.db)
npm run db:seed      # (optionnel) données de DÉMONSTRATION explicitement marquées DEMO
```

## 6. Développement

```bash
npm run dev:api      # API sur http://localhost:4000
npm run dev:web      # Frontend sur http://localhost:5173
```

## 7. Tests, typecheck et build

```bash
npm test             # tests API (vitest) — auth, isolation multi-tenant, métier
npm run typecheck    # shared + api + web
npm run build        # shared + api + web
npm run test:e2e     # E2E Playwright (desktop + mobile) — démarre API + preview web
```

Résultats historiques consignés localement (ils ne remplacent pas les checks GitHub Actions du commit candidat) :

| Vérification | Commande | Résultat |
| --- | --- | --- |
| Typecheck API | `npm run typecheck -w @gawjaay/api` | ✅ PASS |
| Typecheck web | `npm run typecheck -w @gawjaay/web` | ✅ PASS |
| Tests unitaires/intégration API | `npm test` | ✅ 32/32 PASS |
| E2E (desktop + mobile) | `npm run test:e2e` | ✅ 12/12 PASS |
| Build web (production) | `npm run build:web` | ✅ PASS |

## 8. Variables d'environnement

**API** (`apps/api/.env`) :

| Variable | Rôle |
| --- | --- |
| `DATABASE_URL` | Chaîne de connexion Prisma (SQLite en dev, PostgreSQL en production) |
| `DATABASE_PROVIDER` | `sqlite` (défaut) ou `postgresql` — réécrit le provider Prisma au build/démarrage |
| `PORT` | Port d'écoute (fourni par l'hébergeur ; `4000` par défaut) |
| `HOST` | Interface d'écoute (`0.0.0.0` par défaut, adapté aux proxys/hébergeurs) |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` | Secrets de signature (≥ 32 caractères en production) |
| `FRONTEND_URL` | Origine(s) autorisée(s) par CORS (séparées par des virgules) |
| `PAYMENTS_MODE` | `disabled` (défaut), `paytech` ou `stripe` selon le prestataire configuré |\n| `PAYTECH_API_KEY` / `PAYTECH_API_SECRET` | Identifiants PayTech — uniquement dans les secrets du backend |\n| `PAYTECH_ENV` | `test` par défaut ; passer à `prod` uniquement après recette Sandbox |\n| `API_PUBLIC_URL` | Origine HTTPS publique de l'API pour recevoir les IPN PayTech |
| `STRIPE_SECRET_KEY` | Clé secrète Stripe — uniquement dans les secrets du backend |
| `STRIPE_WEBHOOK_SECRET` | Secret de signature du webhook Stripe — uniquement dans les secrets du backend |
| `APP_PUBLIC_URL` | URL HTTPS publique de GawJaay utilisée pour les retours client PayTech et Stripe |

**Web** (au build) :

| Variable | Rôle |
| --- | --- |
| `VITE_API_URL` | URL publique de l'API (ex. `https://api.exemple.sn/api/v1`) |
| `VITE_BASE_PATH` | Base d'hébergement (ex. `/Gawjaay/` sur GitHub Pages) |

---

## 9. Déploiement

> Guide détaillé pas à pas : [`docs/deployment.md`](docs/deployment.md).

### Frontend — GitHub Pages

Le site est publié sur GitHub Pages (branche `gh-pages`, racine). La SPA gère le rechargement
direct des routes profondes (`/app`, `/marketplace`, `/shop/...`) via `public/404.html` +
restauration de route dans `index.html`.

- **URL publique** : `https://aydiarra-star.github.io/Gawjaay/`
- **URL de l'API** : écrite dans `config.js` par le workflow GitHub Actions. Celui-ci utilise la variable
  de dépôt `VITE_API_URL` si elle est définie ; sinon, il utilise l'URL Render configurée comme valeur
  de repli dans le workflow. Dans les deux cas, l'URL doit être HTTPS, publique et se terminer par
  `/api/v1`. Une variable définie mais invalide fait échouer la publication.
  Priorité de résolution (voir `apps/web/src/lib/api.ts`) : `config.js` → `VITE_API_URL` injecté au build → repli local (dev).
  La branche publiée `gh-pages` contient la configuration d'exécution effective dans `config.js`.

**Connecter l'API en une commande** (écrit `config.js`, construit avec le bon `base`, publie sur `gh-pages`) :

```bash
npm run connect:api -- https://<service>.onrender.com/api/v1
```

Le script `scripts/connect-api.mjs` refuse une URL non `https`, un hôte de bac à sable éphémère
ou une adresse locale. Le build de production échoue de la même façon via
`apps/web/scripts/verify-bundle.mjs`.

> ⚠️ Le dépôt ne permet pas, à lui seul, de confirmer que l'API configurée est actuellement en ligne.
> Vérifier `GET /api/v1/health`, puis tester inscription et connexion sur le site publié. Si
> `VITE_API_URL` est absente ou invalide, le workflow refuse de publier plutôt que de pointer vers
> une adresse supposée. Ne considérer l'inscription comme opérationnelle qu'après ces vérifications.

> GitHub Pages n'héberge **que le frontend statique**. Il ne peut pas héberger l'API, la base de
> données ni l'authentification serveur.

### Backend — hébergement persistant

L'API Express + Prisma nécessite un hébergeur applicatif avec une base persistante. Le dépôt
fournit un **Dockerfile** et **deux modes de déploiement** :

**A. Render (blueprint prêt à l'emploi, recommandé)**

Le fichier [`render.yaml`](render.yaml) crée l'API (image Docker) **et** une base PostgreSQL
managée, avec injection automatique de `DATABASE_URL` et génération des secrets JWT :

1. Render → **New** → **Blueprint** → sélectionner ce dépôt.
2. Render déploie et fournit l'URL réelle du service (ex. `https://gawjaay-api.onrender.com`).
3. Connecter le frontend en une commande (suffixer l'URL par `/api/v1`) :
   `npm run connect:api -- https://<service>.onrender.com/api/v1`
   — ou renseigner `apiUrl` dans `apps/web/public/config.js` puis republier.

> L'offre *free* de Render met le service en veille après inactivité. La base gratuite possède
> une date d'expiration affichée dans Render : elle ne doit pas être considérée comme un stockage
> de production durable. Prévoir une sauvegarde et une solution persistante avant cette échéance.
> Aucun passage à une offre payante ne doit être effectué sans validation explicite.

**Migrations au démarrage (important).** Le conteneur prépare PostgreSQL avant de lancer
l'API (`apps/api/scripts/db-migrate.mjs`) :

1. la base doit répondre ; sinon le démarrage échoue après les tentatives configurées ;
2. une base historique sans table de migrations peut recevoir une baseline `0_init` sans exécuter de SQL ;
3. les migrations précédemment enregistrées en échec sont réconciliées (`migrate resolve --rolled-back`) ;
4. `prisma migrate deploy` applique les migrations versionnées.

**Garde-fous Render en production :** `DB_PUSH_FALLBACK=false` interdit le repli automatique
`prisma db push --accept-data-loss`, et `MIGRATIONS_STRICT=true` bloque le démarrage si les
migrations ne sont pas validées. Une erreur de migration ne doit donc pas être masquée par une API
en mode dégradé. La sonde `GET /api/v1/health` expose aussi l'état réel de la base
(`database.connected`, `database.schema`, `database.mode`) ; un HTTP 200 seul ne remplace pas
la vérification de ces champs.

Le client Prisma est généré **au build** pour le provider de production puis vérifié
(`apps/api/scripts/verify-prisma-client.mjs`) : une génération ratée échoue au build.

**B. Docker Compose (n'importe quel hôte : VPS, Hetzner, etc.)**

```bash
# À la racine du dépôt :
export JWT_ACCESS_SECRET="$(openssl rand -hex 32)"
export JWT_REFRESH_SECRET="$(openssl rand -hex 32)"
export FRONTEND_URL="https://aydiarra-star.github.io"

# SQLite sur volume persistant :
docker compose up -d --build

# …ou PostgreSQL (profil dédié) :
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
docker compose --profile postgres up -d --build
```

Placer ensuite l'API derrière un reverse-proxy HTTPS (Caddy / Nginx + Let's Encrypt) et reporter
l'URL publique dans `VITE_API_URL`.

> **Bac à sable uniquement** : `scripts/serve-api.sh` relance l'API locale si elle s'arrête
> (journal dans `/tmp/gawjaay-api.log`). Ce n'est **pas** un hébergement de production.

---

## 10. Structure de l'API

Base : `/api/v1`. Routes principales :

`auth`, `organizations`, `stores`, `products`, `categories`, `inventory`, `customers`,
`suppliers`, `purchases`, `sales`, `orders`, `deliveries`, `reports`, `users`, `subscriptions`,
`audit`, `payments`, `public` (marketplace/boutiques), `me` (commandes client).

`GET /api/v1/health` renvoie l'état du service.

---

## 11. Moyens de paiement (Sénégal)

| Moyen | Encaissable | Comment |
| --- | --- | --- |
| Espèces | ✅ | Saisie directe au POS |
| **Wave** | ✅ | Le commerçant reçoit le transfert, puis saisit le règlement |
| **Orange Money** | ✅ | Idem |
| **Free Money** | ✅ | Idem |
| **Wizall Money** | ✅ | Idem |
| Crédit (à terme) | ✅ | Créance suivie côté serveur |
| Carte bancaire en ligne | ❌ | Nécessite un prestataire (PSP) non connecté — `503` |

Principe : GawJaay est la **caisse et la comptabilité**. Le mobile money est encaissé par le
commerçant sur son téléphone, puis **enregistré** comme règlement (méthode + montant) ; le solde,
la créance et les rapports sont tenus par le serveur. Aucune commission n'est prélevée et aucune
connexion à un PSP n'est simulée.

`GET /api/v1/payments/capabilities` renvoie, pour chaque moyen, `available` et `mode`
(`manual` ou `online`). L'interface n'affiche jamais un bouton de paiement en ligne non connecté.

## 12. Activation Stripe en production

Le code Stripe est prêt côté GawJaay : Checkout hébergé, paiement carte, signature du webhook et confirmation serveur de la commande. **Aucune clé n'est commitée.**

Pour activer le paiement carte :
1. disposer d'un compte Stripe éligible au pays de l'entreprise ;
2. renseigner `STRIPE_SECRET_KEY` et `STRIPE_WEBHOOK_SECRET` dans Render ;
3. passer `PAYMENTS_MODE` à `stripe` ;
4. configurer dans Stripe le webhook `/api/v1/payments/stripe/webhook` ;
5. tester d'abord en mode Stripe test avant de passer aux clés live.

Point important pour le Sénégal : la page officielle de disponibilité Stripe ne liste pas actuellement le Sénégal parmi les pays d'inscription directs. GawJaay ne contourne pas cette règle et n'affichera pas le paiement carte comme disponible tant qu'un compte Stripe réellement éligible n'est pas configuré.

## 13. Licence

Projet privé — tous droits réservés.
