#!/usr/bin/env bash
# Audit en lecture seule avant transfert d'une base PostgreSQL GawJaay.
# Ne modifie jamais la base source et n'affiche aucune donnée métier/personnelle.
set -Eeuo pipefail

database_url="${BACKUP_DATABASE_URL:-}"
migrations_dir="${PREFLIGHT_MIGRATIONS_DIR:-/usr/local/share/gawjaay/migrations}"
migration_lock="${PREFLIGHT_MIGRATION_LOCK:-/usr/local/share/gawjaay/migration_lock.toml}"

if [[ -z "$database_url" ]]; then
  echo "Configuration manquante: BACKUP_DATABASE_URL." >&2
  exit 2
fi
for command in psql pg_dump sha256sum find sort diff comm; do
  command -v "$command" >/dev/null 2>&1 || { echo "Commande requise absente: $command" >&2; exit 2; }
done
[[ -d "$migrations_dir" ]] || { echo "Dossier de migrations introuvable: $migrations_dir" >&2; exit 2; }
[[ -r "$migration_lock" ]] || { echo "migration_lock.toml introuvable." >&2; exit 2; }
grep -Eq '^[[:space:]]*provider[[:space:]]*=[[:space:]]*"postgresql"[[:space:]]*$' "$migration_lock" || {
  echo "Provider du migration_lock.toml différent de postgresql." >&2
  exit 1
}

psql_read() {
  psql "$database_url" -X -v ON_ERROR_STOP=1 -A -t "$@"
}

server_version_num="$(psql_read -c "SELECT current_setting('server_version_num')::int")"
server_major="$((server_version_num / 10000))"
client_major="$(pg_dump --version | awk '{print $3}' | cut -d. -f1)"
if [[ "$server_major" != "$client_major" ]]; then
  echo "Version majeure incompatible: serveur PostgreSQL $server_major, pg_dump $client_major." >&2
  exit 1
fi

schema="$(psql_read -c 'SELECT current_schema()')"
[[ "$schema" == "public" ]] || { echo "Schéma actif inattendu: $schema (public requis)." >&2; exit 1; }

table_count="$(psql_read -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'")"
[[ "$table_count" =~ ^[0-9]+$ && "$table_count" -ge 2 ]] || {
  echo "Base source vide ou incomplète: $table_count tables publiques." >&2
  exit 1
}
psql_read -c "SELECT to_regclass('public._prisma_migrations') IS NOT NULL" | grep -qx t || {
  echo "Table _prisma_migrations absente: historique Prisma non vérifiable." >&2
  exit 1
}

failed_count="$(psql_read -c 'SELECT count(*) FROM public."_prisma_migrations" WHERE finished_at IS NULL AND rolled_back_at IS NULL')"
[[ "$failed_count" == "0" ]] || {
  echo "Historique Prisma invalide: $failed_count migration(s) en échec ou inachevée(s)." >&2
  exit 1
}

expected_file="$(mktemp)"
actual_file="$(mktemp)"
checksum_file="$(mktemp)"
trap 'rm -f "$expected_file" "$actual_file" "$checksum_file"' EXIT

find "$migrations_dir" -mindepth 2 -maxdepth 2 -type f -name migration.sql -printf '%h\n' \
  | sed 's|.*/||' | sort > "$expected_file"
[[ -s "$expected_file" ]] || { echo "Aucune migration versionnée trouvée." >&2; exit 1; }

psql_read -c 'SELECT migration_name FROM public."_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name' > "$actual_file"
if ! diff -u "$expected_file" "$actual_file"; then
  echo "Historique Prisma différent des migrations présentes dans le dépôt." >&2
  exit 1
fi

psql "$database_url" -X -v ON_ERROR_STOP=1 -A -t -F '|' \
  -c 'SELECT migration_name, checksum FROM public."_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name' \
  > "$checksum_file"
while IFS='|' read -r migration_name recorded_checksum; do
  [[ -n "$migration_name" ]] || continue
  migration_file="$migrations_dir/$migration_name/migration.sql"
  [[ -r "$migration_file" ]] || { echo "Fichier de migration absent: $migration_name." >&2; exit 1; }
  actual_checksum="$(sha256sum "$migration_file" | awk '{print $1}')"
  if [[ "$actual_checksum" != "$recorded_checksum" ]]; then
    echo "Dérive détectée dans la migration $migration_name (checksum différent)." >&2
    exit 1
  fi
done < "$checksum_file"

unvalidated_fks="$(psql_read -c "SELECT count(*) FROM pg_constraint WHERE contype='f' AND connamespace='public'::regnamespace AND NOT convalidated")"
missing_pks="$(psql_read -c "SELECT count(*) FROM information_schema.tables t WHERE t.table_schema='public' AND t.table_type='BASE TABLE' AND NOT EXISTS (SELECT 1 FROM information_schema.table_constraints c WHERE c.table_schema=t.table_schema AND c.table_name=t.table_name AND c.constraint_type='PRIMARY KEY')")"
[[ "$unvalidated_fks" == "0" ]] || { echo "Contraintes étrangères non validées: $unvalidated_fks." >&2; exit 1; }
[[ "$missing_pks" == "0" ]] || { echo "Tables sans clé primaire: $missing_pks." >&2; exit 1; }

# Teste réellement la capacité de lecture du schéma par pg_dump, sans créer de fichier.
pg_dump --schema-only --no-owner --no-acl "$database_url" >/dev/null

migration_count="$(wc -l < "$expected_file" | tr -d ' ')"
database_bytes="$(psql_read -c 'SELECT pg_database_size(current_database())')"
echo "PREFLIGHT_STATUS=verified"
echo "POSTGRES_MAJOR=$server_major"
echo "PUBLIC_TABLES=$table_count"
echo "APPLIED_MIGRATIONS=$migration_count"
echo "FOREIGN_KEYS_UNVALIDATED=$unvalidated_fks"
echo "TABLES_WITHOUT_PRIMARY_KEY=$missing_pks"
echo "DATABASE_BYTES=$database_bytes"
