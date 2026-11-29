# Déploiement GawJaay

Ce document décrit comment mettre GawJaay en ligne **réellement** :

```
iPhone / navigateur
      │  HTTPS
      ▼
Frontend statique  ── GitHub Pages ── https://aydiarra-star.github.io/Gawjaay/
      │  HTTPS (fetch VITE_API_URL)
      ▼
Backend API        ── hébergeur applicatif ── https://<api>/api/v1
      │
      ▼
Base de données    ── PostgreSQL managé (ou SQLite sur volume persistant)
```

GitHub Pages **ne peut héberger que le frontend statique**. L'API, l'authentification et la
base de données vivent sur un hébergeur applicatif séparé. Le workflow de publication utilise
`VITE_API_URL` si la variable Actions est définie, sinon l'URL Render configurée comme valeur de
repli. Il valide dans les deux cas une URL HTTPS publique se terminant par `/api/v1`, puis l'écrit
dans `config.js`. Une variable explicitement définie mais invalide fait échouer le déploiement.

---

## 1. Déployer le backend (Render — recommandé)

Le dépôt contient [`render.yaml`](../render.yaml) : un *blueprint* qui crée **l'API (Docker)**
et conserve l'ancienne base Render temporaire. La base active du pilote est Neon PostgreSQL en région Frankfurt.

1. Créer un compte sur <https://render.com> et connecter le dépôt GitHub `aydiarra-star/Gawjaay`.
2. **New** → **Blueprint** → choisir le dépôt → Render lit `render.yaml` et propose
   `gawjaay-api` + `gawjaay-db`.
3. Valider. Render construit l'image (Dockerfile : le client Prisma est généré **au build** pour
   PostgreSQL puis vérifié), applique les migrations versionnées au démarrage du conteneur, puis
   démarre l'API.
4. Noter l'**URL réelle** du service, du type `https://gawjaay-api.onrender.com`.
5. Vérifier : `curl https://gawjaay-api.onrender.com/api/v1/health` → `{"status":"ok",...}`,
   avec `database.schema` = `ok`.

Variables créées automatiquement par le blueprint :

| Variable | Source |
| --- | --- |
| `NODE_ENV` | `production` |
| `DATABASE_PROVIDER` | `postgresql` |
| `DATABASE_URL` | URL Neon poolée (trafic applicatif) |
| `DATABASE_URL_UNPOOLED` | URL Neon directe (migrations et sauvegardes) |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` | générés par Render |
| `FRONTEND_URL` | `https://aydiarra-star.github.io` |
| `PAYMENTS_MODE` | `disabled` |

> ⚠️ Offre *free* : le service s'endort après inactivité (premier appel lent) et la base possède
> une date d'expiration affichée dans Render. Ce stockage temporaire n'est pas une solution de
> production durable. Prévoir une sauvegarde et un hébergement persistant avant l'échéance ; aucun
> passage à une offre payante sans validation explicite.

### Migrations de base au démarrage (garde-fous production)

Pour Neon, `DATABASE_URL` doit utiliser l'hôte `-pooler` pour les requêtes applicatives ; `DATABASE_URL_UNPOOLED` doit être l'URL directe (sans `-pooler`) pour `prisma migrate deploy` et `pg_dump`. Le script `set-db-provider.mjs` ajoute automatiquement `directUrl` au datasource PostgreSQL et le retire pour SQLite.

Le conteneur prépare la base **avant** de servir le trafic
(`apps/api/docker-entrypoint.sh` → `apps/api/scripts/db-migrate.mjs`) :

| Étape | Ce qui se passe |
| --- | --- |
| 1. Connexion | La base répond-elle ? Sinon, nouvelles tentatives espacées (`DB_CONNECT_ATTEMPTS`, `DB_CONNECT_DELAY_MS`) puis échec explicite. |
| 2. Baseline | Une base historique sans table de migrations peut recevoir la baseline `0_init` sans exécuter de SQL. |
| 3. Réparation | Une migration déjà enregistrée en échec (`P3009`) est marquée `rolled-back` avant une nouvelle tentative. |
| 4. Migrations | `prisma migrate deploy` applique les migrations versionnées. |

**Configuration effective du Blueprint Render :**
- `DB_PUSH_FALLBACK=false` : aucun repli `prisma db push --accept-data-loss` en production.
- `MIGRATIONS_STRICT=true` : si les migrations ne passent pas, le processus s'arrête et le déploiement échoue.
- Le serveur ne doit jamais être déclaré prêt sur la seule base d'un HTTP 200 : lire aussi
  `database.connected`, `database.schema` et `database.mode` dans le JSON de santé.

Le script peut réparer une migration déjà enregistrée en échec, mais si le SQL échoue encore,
le démarrage est bloqué par le mode strict. Aucune modification destructive automatique du schéma
n'est autorisée par la configuration Render actuelle.

## 2. Déployer le backend (Docker — tout hôte : VPS, Hetzner…)

```bash
export JWT_ACCESS_SECRET="$(openssl rand -hex 32)"
export JWT_REFRESH_SECRET="$(openssl rand -hex 32)"
export FRONTEND_URL="https://aydiarra-star.github.io"

# SQLite sur volume persistant :
docker compose up -d --build

# PostgreSQL :
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
docker compose --profile postgres up -d --build
```

Placez l'API derrière un reverse-proxy HTTPS (Caddy ou Nginx + Let's Encrypt), par ex. :

```
api.gawjaay.sn {
    reverse_proxy localhost:4000
}
```

Le conteneur écoute sur `0.0.0.0:$PORT` (via `HOST`/`PORT`) et expose
`GET /api/v1/health/live` pour la liveness de l'hébergeur et `GET /api/v1/health` pour l'état PostgreSQL complet pour les sondes de disponibilité.

## 3. Connecter le frontend (GitHub Pages)

1. GitHub → dépôt → **Settings** → **Secrets and variables** → **Actions** → onglet **Variables**.
2. Définir/modifier `VITE_API_URL` = `https://<url-api-reelle>/api/v1`.
3. Relancer le workflow **Deploy frontend to GitHub Pages** (onglet Actions → *Run workflow*).
4. Ouvrir <https://aydiarra-star.github.io/Gawjaay/> et vérifier inscription/connexion.

Le workflow **échoue** si l'URL finale est invalide, n'utilise pas HTTPS, pointe vers un hôte
local/privé, contient des identifiants, ou ne se termine pas par `/api/v1`. Si `VITE_API_URL`
n'est pas définie, le workflow utilise la valeur de repli Render intégrée. Le bundle est également
vérifié contre les références localhost et les runtimes temporaires.

## 4. Vérifications

| Contrôle | Commande / action attendue |
| --- | --- |
| Health | `curl https://<api>/api/v1/health` → `200 {"status":"ok","database":{"connected":true,"schema":"ok"}}` |
| Base à jour | `database.schema` = `"ok"` (sinon `"degraded"` → voir « Migrations de base au démarrage ») |
| CORS | `curl -s -D- -o /dev/null -H 'Origin: https://aydiarra-star.github.io' https://<api>/api/v1/health` → `access-control-allow-origin: https://aydiarra-star.github.io` |
| Inscription | `POST https://<api>/api/v1/auth/register` → `201` + `accessToken` |
| Connexion | `POST https://<api>/api/v1/auth/login` → `200` + `accessToken` |
| Dashboard | Frontend → connexion → tableau de bord chargé |
| Routes profondes | Ouvrir `https://aydiarra-star.github.io/Gawjaay/marketplace` puis recharger |

## 5. Sauvegarde & exploitation (PostgreSQL)

- Sauvegarde : `pg_dump "$DATABASE_URL" > gawjaay-$(date +%F).sql`
- Restauration : `psql "$DATABASE_URL" < gawjaay-YYYY-MM-DD.sql`
- Logs : fournis par l'hébergeur (Render → *Logs*) ; l'API journalise chaque requête
  (`méthode chemin statut durée`) et trace les erreurs 500 côté serveur, sans exposer de secret.

## 6. Secrets — règles

- **Jamais** de secret dans Git (`JWT_*`, `DATABASE_URL`, `POSTGRES_PASSWORD`).
- Secrets → variables d'environnement de la plateforme (Render, ou `.env` local non versionné).
- `VITE_API_URL` **n'est pas un secret** : c'est une variable Actions publique.
