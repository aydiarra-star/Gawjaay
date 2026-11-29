#!/bin/sh
# Prépare la base persistante puis démarre l'API GawJaay.
#
# Politique de démarrage :
#   - CLIENT PRISMA manquant/incohérent  → ÉCHEC (sans client, l'API ne peut
#     répondre à aucune requête : mieux vaut un échec explicite).
#   - BASE INJOIGNABLE                   → ÉCHEC (db-migrate attend puis sort).
#   - MIGRATIONS EN ÉCHEC                → comportement contrôlé par
#     MIGRATIONS_STRICT. En production Render, MIGRATIONS_STRICT=true :
#     le conteneur s'arrête plutôt que de servir une API au schéma incertain.
#     Le repli db push est également désactivé (DB_PUSH_FALLBACK=false).
set -eu

echo "[entrypoint] préparation de l'API GawJaay (provider=${DATABASE_PROVIDER:-sqlite})…"

# 1. Provider Prisma demandé (sqlite par défaut, postgresql en production).
node scripts/set-db-provider.mjs

# 2. Client Prisma : régénéré seulement si nécessaire (client absent, provider
#    différent de l'image, ou schéma modifié depuis la dernière génération).
node scripts/verify-prisma-client.mjs --generate-if-needed

# 3. Base de données : connexion, réparation contrôlée de l'historique P3009,
#    puis migrations versionnées. En production, DB_PUSH_FALLBACK=false.
node scripts/db-migrate.mjs

# 4. Recalcul idempotent de `Product.searchName` (M3) — non bloquant :
#    une erreur de backfill est journalisée sans masquer l'état des migrations.
if ! node scripts/backfill-search.mjs; then
  echo "[entrypoint] ⚠️  backfill searchName ignoré (base indisponible ou incomplète) — démarrage de l'API."
fi

exec node dist/server.js
