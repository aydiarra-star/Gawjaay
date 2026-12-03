#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

required=(RESTORE_DATABASE_URL RESTORE_AGE_IDENTITY_FILE RESTORE_S3_KEY RESTORE_CONFIRM OVH_S3_ENDPOINT OVH_S3_REGION OVH_S3_BUCKET AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY)
for name in "${required[@]}"; do
  if [[ -z "${!name:-}" ]]; then
    echo "Configuration manquante: $name" >&2
    exit 2
  fi
done

# Ne jamais transmettre les identifiants S3 en clair. HTTP est toléré uniquement
# pour l'émulateur local utilisé par les tests automatisés.
case "$OVH_S3_ENDPOINT" in
  https://*) ;;
  http://127.0.0.1|http://127.0.0.1:*|http://localhost|http://localhost:*)
    ;;
  *)
    echo "Endpoint S3 refusé: HTTPS obligatoire hors émulateur local." >&2
    exit 2
    ;;
esac

if [[ "$RESTORE_CONFIRM" != "RESTORE_TO_EMPTY_DATABASE" ]]; then
  echo "Restauration refusée: définir RESTORE_CONFIRM=RESTORE_TO_EMPTY_DATABASE après vérification de la cible." >&2
  exit 2
fi
if [[ ! "$RESTORE_S3_KEY" =~ ^daily/gawjaay-[0-9]{8}T[0-9]{6}Z\.dump\.age$ ]]; then
  echo "RESTORE_S3_KEY invalide (format daily/gawjaay-YYYYMMDDTHHMMSSZ.dump.age requis)." >&2
  exit 2
fi
[[ -r "$RESTORE_AGE_IDENTITY_FILE" ]] || { echo "Identité age privée illisible." >&2; exit 2; }
for command in pg_restore psql age aws jq sha256sum diff sort awk; do
  command -v "$command" >/dev/null 2>&1 || { echo "Commande requise absente: $command" >&2; exit 2; }
done

export AWS_EC2_METADATA_DISABLED=true
export AWS_DEFAULT_REGION="$OVH_S3_REGION"
work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT
encrypted="$work_dir/backup.dump.age"
manifest="$work_dir/manifest.json"
dump="$work_dir/backup.dump"

aws --endpoint-url "$OVH_S3_ENDPOINT" --region "$OVH_S3_REGION" \
  s3 cp "s3://$OVH_S3_BUCKET/$RESTORE_S3_KEY" "$encrypted" --only-show-errors
aws --endpoint-url "$OVH_S3_ENDPOINT" --region "$OVH_S3_REGION" \
  s3 cp "s3://$OVH_S3_BUCKET/$RESTORE_S3_KEY.manifest.json" "$manifest" --only-show-errors

jq -e '.format == "gawjaay-encrypted-pg-dump-v1" and .encryption == "age"' "$manifest" >/dev/null
manifest_file="$(jq -er '.file | strings' "$manifest")"
expected_file="${RESTORE_S3_KEY##*/}"
[[ "$manifest_file" == "$expected_file" ]] || { echo "Le manifeste ne correspond pas à l'archive demandée." >&2; exit 1; }
expected_sha="$(jq -er '.sha256 | strings' "$manifest")"
[[ "$expected_sha" =~ ^[[:xdigit:]]{64}$ ]] || { echo "SHA-256 invalide dans le manifeste." >&2; exit 1; }
expected_bytes="$(jq -er '.bytes | numbers' "$manifest")"
expected_tables="$(jq -er '.publicTables | numbers' "$manifest")"
jq -e --argjson tables "$expected_tables" \
  '.publicTableNames | type == "array" and length == $tables and all(.[]; type == "string" and length > 0) and . == sort and (unique | length) == length' \
  "$manifest" >/dev/null || { echo "Inventaire des tables invalide dans le manifeste." >&2; exit 1; }
expected_table_names="$(jq -c '.publicTableNames' "$manifest")"
[[ "$expected_bytes" -gt 0 && "$expected_tables" -gt 0 ]] || { echo "Taille ou nombre de tables invalide dans le manifeste." >&2; exit 1; }
actual_bytes="$(wc -c < "$encrypted" | tr -d ' ')"
[[ "$actual_bytes" == "$expected_bytes" ]] || { echo "Taille de l'archive différente du manifeste." >&2; exit 1; }
actual_sha="$(sha256sum "$encrypted" | awk '{print $1}')"
[[ "$actual_sha" == "$expected_sha" ]] || { echo "SHA-256 invalide: restauration annulée." >&2; exit 1; }

server_major="$(psql "$RESTORE_DATABASE_URL" -v ON_ERROR_STOP=1 -Atqc "SELECT current_setting('server_version_num')::int / 10000")"
client_major="$(pg_restore --version | awk '{print $3}' | cut -d. -f1)"
manifest_major="$(jq -er '.postgresMajor' "$manifest")"
if [[ "$server_major" != "$client_major" || "$server_major" != "$manifest_major" ]]; then
  echo "Version majeure incompatible: cible=$server_major, pg_restore=$client_major, sauvegarde=$manifest_major." >&2
  exit 1
fi

age --decrypt --identity "$RESTORE_AGE_IDENTITY_FILE" --output "$dump" "$encrypted"
toc_file="$work_dir/archive.toc"
pg_restore --list "$dump" > "$toc_file"

# Vérifier le manifeste contre le contenu réel de l'archive AVANT toute écriture.
expected_names_file="$work_dir/expected-tables.txt"
archive_names_file="$work_dir/archive-tables.txt"
jq -r '.publicTableNames[]' "$manifest" | sort > "$expected_names_file"
awk '$4 == "TABLE" && $5 == "public" { print $6 }' "$toc_file" | sort > "$archive_names_file"
if ! diff -u "$expected_names_file" "$archive_names_file"; then
  echo "Restauration refusée: l'inventaire du manifeste ne correspond pas à l'archive." >&2
  exit 1
fi

# Garde-fou: aucun DROP/--clean. La cible doit être vide dans le schéma public.
existing_objects="$(psql "$RESTORE_DATABASE_URL" -v ON_ERROR_STOP=1 -Atqc \
  "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f')")"
if [[ "$existing_objects" != "0" ]]; then
  echo "Restauration refusée: le schéma public cible contient déjà des objets ($existing_objects)." >&2
  exit 1
fi

pg_restore --exit-on-error --single-transaction --no-owner --no-acl --dbname="$RESTORE_DATABASE_URL" "$dump"

restored_tables="$(psql "$RESTORE_DATABASE_URL" -v ON_ERROR_STOP=1 -Atqc \
  "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'")"
actual_table_names="$(psql "$RESTORE_DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc \
  "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name" | jq -c -R -s 'split("\n") | map(select(length > 0))')"
if [[ "$restored_tables" != "$expected_tables" || "$actual_table_names" != "$expected_table_names" ]]; then
  echo "ÉCHEC: inventaire des tables restaurées différent du manifeste." >&2
  exit 1
fi

echo "RESTORE_STATUS=verified"
echo "RESTORED_TABLES=$restored_tables"
echo "RESTORED_FROM=$RESTORE_S3_KEY"
