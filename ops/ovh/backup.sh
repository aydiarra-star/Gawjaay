#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

required=(BACKUP_DATABASE_URL BACKUP_AGE_RECIPIENT OVH_S3_ENDPOINT OVH_S3_REGION OVH_S3_BUCKET AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY)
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

for command in pg_dump psql age aws jq sha256sum cmp; do
  command -v "$command" >/dev/null 2>&1 || { echo "Commande requise absente: $command" >&2; exit 2; }
done

export AWS_EC2_METADATA_DISABLED=true
export AWS_DEFAULT_REGION="$OVH_S3_REGION"
work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
created_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
filename="gawjaay-$stamp.dump.age"
key="daily/$filename"
archive="$work_dir/$filename"
manifest="$work_dir/$filename.manifest.json"

# Refuser une base vide et un client pg_dump d'une autre version majeure.
server_major="$(psql "$BACKUP_DATABASE_URL" -v ON_ERROR_STOP=1 -Atqc "SELECT current_setting('server_version_num')::int / 10000")"
client_major="$(pg_dump --version | awk '{print $3}' | cut -d. -f1)"
if [[ "$server_major" != "$client_major" ]]; then
  echo "Version majeure incompatible: serveur PostgreSQL $server_major, pg_dump $client_major." >&2
  exit 1
fi
table_count="$(psql "$BACKUP_DATABASE_URL" -v ON_ERROR_STOP=1 -Atqc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'")"
table_names_json="$(psql "$BACKUP_DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name" | jq -c -R -s 'split("\n") | map(select(length > 0))')"
if [[ "$table_count" -lt 1 ]]; then
  echo "Sauvegarde refusée: aucune table applicative dans le schéma public." >&2
  exit 1
fi

# pg_dump produit un snapshot PostgreSQL cohérent. age chiffre AVANT tout transfert.
pg_dump --format=custom --no-owner --no-acl "$BACKUP_DATABASE_URL" \
  | age --encrypt --recipient "$BACKUP_AGE_RECIPIENT" --output "$archive"

bytes="$(wc -c < "$archive" | tr -d ' ')"
sha="$(sha256sum "$archive" | awk '{print $1}')"
pg_dump_version="$(pg_dump --version)"

jq -n \
  --arg format "gawjaay-encrypted-pg-dump-v1" \
  --arg createdAt "$created_at" \
  --arg file "$filename" \
  --arg sha256 "$sha" \
  --arg pgDumpVersion "$pg_dump_version" \
  --arg encryption "age" \
  --arg postgresMajor "$server_major" \
  --argjson bytes "$bytes" \
  --argjson publicTables "$table_count" \
  --argjson publicTableNames "$table_names_json" \
  '{format:$format,createdAt:$createdAt,file:$file,sha256:$sha256,bytes:$bytes,pgDumpVersion:$pgDumpVersion,postgresMajor:$postgresMajor,publicTables:$publicTables,publicTableNames:$publicTableNames,encryption:$encryption}' \
  > "$manifest"

aws --endpoint-url "$OVH_S3_ENDPOINT" --region "$OVH_S3_REGION" \
  s3 cp "$archive" "s3://$OVH_S3_BUCKET/$key" --only-show-errors
aws --endpoint-url "$OVH_S3_ENDPOINT" --region "$OVH_S3_REGION" \
  s3 cp "$manifest" "s3://$OVH_S3_BUCKET/$key.manifest.json" --only-show-errors

# Relecture distante : ne pas annoncer un backup valide si la copie distante diverge.
remote="$work_dir/remote.dump.age"
aws --endpoint-url "$OVH_S3_ENDPOINT" --region "$OVH_S3_REGION" \
  s3 cp "s3://$OVH_S3_BUCKET/$key" "$remote" --only-show-errors
remote_sha="$(sha256sum "$remote" | awk '{print $1}')"
if [[ "$remote_sha" != "$sha" ]]; then
  echo "ÉCHEC: le SHA-256 de la copie distante ne correspond pas." >&2
  exit 1
fi

# Vérifier aussi le manifeste : une archive sans manifeste lisible n'est pas
# une sauvegarde restaurable et ne doit pas être annoncée comme vérifiée.
remote_manifest="$work_dir/remote.manifest.json"
aws --endpoint-url "$OVH_S3_ENDPOINT" --region "$OVH_S3_REGION" \
  s3 cp "s3://$OVH_S3_BUCKET/$key.manifest.json" "$remote_manifest" --only-show-errors
if ! cmp -s "$manifest" "$remote_manifest"; then
  echo "ÉCHEC: le manifeste distant diffère du manifeste généré." >&2
  exit 1
fi
jq -e --arg file "$filename" --arg sha "$sha" --arg major "$server_major" \
  --argjson bytes "$bytes" --argjson tables "$table_count" --argjson tableNames "$table_names_json" \
  '.format == "gawjaay-encrypted-pg-dump-v1" and .encryption == "age" and .file == $file and .sha256 == $sha and .bytes == $bytes and .postgresMajor == $major and .publicTables == $tables and .publicTableNames == $tableNames' \
  "$remote_manifest" >/dev/null

echo "BACKUP_STATUS=verified"
echo "BACKUP_KEY=$key"
echo "BACKUP_BYTES=$bytes"
echo "BACKUP_SHA256=$sha"
