# GawJaay — préparation OVHcloud

Cette configuration prépare un environnement OVHcloud isolé. Elle ne modifie ni Render, ni Neon, ni GitHub Pages et ne change aucun DNS.

## Architecture cible

- Caddy sert le frontend React compilé et termine HTTPS.
- Le frontend appelle l'API sur la même origine via `/api/v1` : les cookies et CORS ne dépendent pas d'un domaine GitHub Pages distinct.
- L'API Node.js écoute uniquement sur le réseau Docker privé.
- PostgreSQL 16 est privé, sans port publié sur Internet, avec volume persistant.
- Seuls les ports TCP 80 et 443 sont publiés par Caddy. SSH reste géré séparément par l'administrateur du VPS.
- Les migrations sont strictes : `DB_PUSH_FALLBACK=false` et `MIGRATIONS_STRICT=true`.

Le domaine définitif n'est pas encore choisi. `APP_DOMAIN` et `FRONTEND_URL` sont des paramètres, pas des achats ni une configuration DNS.

## Pré-requis OVHcloud

1. Créer/choisir un VPS dans l'espace client OVHcloud, région européenne selon le choix du propriétaire.
2. Installer une distribution Linux LTS prise en charge, Docker Engine et le plugin Docker Compose.
3. Configurer l'accès SSH par clé, les mises à jour de sécurité et un pare-feu n'autorisant que SSH, HTTP et HTTPS en entrée.
4. Choisir le domaine et faire pointer son enregistrement A/AAAA vers le VPS uniquement au moment de la bascule autorisée.
5. Créer séparément un bucket Object Storage privé et un utilisateur S3 dédié avec droits minimaux sur ce bucket.

Aucune de ces opérations facturables ou irréversibles n'est effectuée par ce dépôt.

## Préparer le déploiement

Depuis la racine du dépôt :

```bash
cp ops/ovh/.env.example ops/ovh/.env
cp ops/ovh/backup.env.example ops/ovh/backup.env
chmod 600 ops/ovh/.env ops/ovh/backup.env
openssl rand -hex 32
```

Générer trois valeurs différentes : `POSTGRES_PASSWORD`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`. Remplacer les exemples dans `ops/ovh/.env`. Les secrets JWT existants ne doivent pas être remplacés au moment d'une migration réelle si l'on souhaite préserver les sessions encore valides ; la stratégie de conservation doit être arrêtée avant la bascule.

Renseigner le nom de domaine réellement détenu dans `APP_DOMAIN` et son origine HTTPS exacte dans `FRONTEND_URL`. Ne pas démarrer la stack de production avec le domaine d'exemple.

### Paiements PayTech

PayTech est intégré au parcours de commande, mais reste désactivé tant que ses identifiants et URL publiques ne sont pas configurés. Pour la première recette, conserver `PAYMENTS_MODE=disabled` et ajouter dans `ops/ovh/.env` les variables suivantes depuis le dashboard marchand PayTech (ne jamais les commiter) :

```dotenv
PAYMENTS_MODE=paytech
PAYTECH_ENV=test
PAYTECH_API_KEY=<clé API>
PAYTECH_API_SECRET=<clé secrète>
API_PUBLIC_URL=https://api.votre-domaine.sn
APP_PUBLIC_URL=https://votre-domaine.sn
```

`API_PUBLIC_URL` et `APP_PUBLIC_URL` doivent être deux URL HTTPS réellement accessibles : PayTech envoie les IPN à l'API et redirige l'acheteur vers le frontend. La clé secrète ne doit jamais être exposée au frontend. Le statut de commande ne passe à confirmé qu'après une IPN PayTech authentifiée et un montant vérifié.

En environnement `test`, utiliser uniquement les transactions de test PayTech et vérifier le retour IPN. Ne passer `PAYTECH_ENV=prod` qu'après validation du compte marchand, des méthodes activées, des montants XOF, des notifications IPN et des remboursements. Les paiements manuels Wave/Orange Money/Free Money/Wizall restent disponibles indépendamment de PayTech.

Valider la configuration sur le VPS :

```bash
docker compose --env-file ops/ovh/.env -f ops/ovh/compose.yaml config --quiet
```

**Installation neuve, sans données à importer :** démarrer la stack avec `up -d --build`; l'API applique alors les migrations versionnées.

**Migration des données Neon vers OVH :** ne pas démarrer l'API avant la restauration. Démarrer uniquement PostgreSQL, puis restaurer la sauvegarde dans cette base vide à l'aide de la procédure ci-dessous. Le profil `backup` démarre uniquement le service DB comme dépendance ; il ne lance pas l'API. Une fois la restauration et le préflight vérifiés, démarrer l'API et le frontend :

```bash
docker compose --env-file ops/ovh/.env -f ops/ovh/compose.yaml up -d db
# Exécuter ensuite la procédure « Test de restauration » sur la base gawjaay.
# Après l'export Neon, remettre BACKUP_DATABASE_URL sur le PostgreSQL OVH local.
# Puis contrôler l'historique et les checksums de la base restaurée avec le préflight.
docker compose --profile backup --env-file ops/ovh/.env -f ops/ovh/compose.yaml run --rm \
  --entrypoint /usr/bin/bash backup /usr/local/bin/gawjaay-preflight.sh
docker compose --env-file ops/ovh/.env -f ops/ovh/compose.yaml up -d api web
```

La réponse de santé doit indiquer `database.connected=true` et `database.schema="ok"`. Le nom de domaine ci-dessus est un exemple : le remplacer par le domaine choisi. Cette séquence évite que l'API ne crée les tables avant la restauration, ce qui ferait refuser à juste titre la cible non vide.

## Audit de la base source avant transfert

Avant tout export, exécuter le préflight en lecture seule. Il vérifie la version PostgreSQL, l'absence de migration en échec, la correspondance exacte entre l'historique Prisma et les fichiers du dépôt, les SHA-256 de chaque migration, les clés primaires et les clés étrangères validées. Il exécute aussi un contrôle de lecture du schéma avec `pg_dump`. Aucune donnée métier ou personnelle n'est affichée et aucune écriture n'est effectuée sur la base source.

Après avoir renseigné `BACKUP_DATABASE_URL` avec l'URL directe (non poolée) de la base source :

```bash
docker compose --profile backup --env-file ops/ovh/.env -f ops/ovh/compose.yaml run --rm \
  --entrypoint /usr/bin/bash backup /usr/local/bin/gawjaay-preflight.sh
```

Le résultat attendu est `PREFLIGHT_STATUS=verified`. Le préflight refuse notamment une migration modifiée, manquante, en échec ou dont le checksum diffère de celui conservé dans la base. La CI reproduit le contrôle sur PostgreSQL 16 et vérifie aussi qu'une migration volontairement altérée est rejetée.

## Sauvegarde indépendante Neon ou PostgreSQL OVH → Object Storage OVH

La sauvegarde utilise `pg_dump` au format custom, chiffre le flux avec age **avant transfert**, l'envoie vers un bucket S3 OVH et relit le fichier distant pour vérifier son SHA-256. Le manifeste vérifie aussi la taille, la version PostgreSQL, le nombre et la liste exacte des tables publiques restaurées. Il ne contient ni URL de connexion ni secret.

L'endpoint Object Storage Paris documenté par OVHcloud est `https://s3.eu-west-par.io.cloud.ovh.net` (région `eu-west-par`). Voir [la documentation officielle des endpoints et régions](https://docs.ovhcloud.com/fr/guides/storage-and-backup/object-storage/s3-location).

Créer une clé age :

```bash
# Sur un poste de confiance (pas sur le VPS)
age-keygen -o "$HOME/gawjaay-backup-identity.txt"
age-keygen -y "$HOME/gawjaay-backup-identity.txt"
chmod 600 "$HOME/gawjaay-backup-identity.txt"
```

Conserver l'identité privée hors du VPS (gestionnaire de secrets ou support hors ligne chiffré). Ne jamais la copier sur le serveur pour les sauvegardes courantes. Seule la clé publique `age1...` est renseignée dans `BACKUP_AGE_RECIPIENT`. Pour une restauration, exécuter le script depuis un poste de confiance ou transférer temporairement l'identité par un canal sécurisé.

Renseigner dans `ops/ovh/.env` la variable `BACKUP_DATABASE_URL` : par défaut elle pointe vers le PostgreSQL privé du conteneur `db`; pour la toute première copie indépendante, la remplacer temporairement par l'URL Neon directe **sans** suffixe `-pooler` (entre guillemets). Après la migration et la restauration vérifiée, remettre la valeur locale `postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@db:5432/${POSTGRES_DB}`.

Copier `ops/ovh/backup.env.example` vers `ops/ovh/backup.env`, le protéger avec `chmod 600`, puis renseigner :
- `OVH_S3_BUCKET` : nom de bucket réellement créé, privé.
- `AWS_ACCESS_KEY_ID` et `AWS_SECRET_ACCESS_KEY` : identifiants S3 dédiés, limités à `PutObject` et `GetObject` sur le préfixe `daily/`. Ne pas accorder `DeleteObject` à l'identité utilisée par le job ; la rétention est gérée séparément par la politique du bucket.
- `BACKUP_AGE_RECIPIENT` : clé publique age.

Le job s'exécute dans le profil Docker `backup`, connecté au réseau privé PostgreSQL et au réseau de sortie S3. Aucun port PostgreSQL n'est publié sur l'hôte et le VPS n'a pas besoin d'installer les clients PostgreSQL, age ou AWS CLI.

Exécuter manuellement avant de planifier :

```bash
docker compose --profile backup --env-file ops/ovh/.env -f ops/ovh/compose.yaml run --rm backup
```

Le job Docker doit terminer avec `BACKUP_STATUS=verified`. Le service et le timer systemd fournis exécutent `docker compose --profile backup run --rm backup` chaque jour à 02:45 UTC, avec un délai aléatoire maximal de quinze minutes. L'image de sauvegarde embarque les outils PostgreSQL seize, age, AWS CLI et jq ; le client PostgreSQL est donc aligné sur le serveur et isolé de l'hôte.

### Rétention

Le fichier `lifecycle.json` propose une expiration des objets courants après 35 jours et des versions non courantes après 90 jours. L'identité de sauvegarde n'a volontairement pas le droit de modifier la rétention. Pour appliquer la règle, utiliser temporairement un identifiant administrateur distinct autorisé à `PutLifecycleConfiguration`, ou configurer la règle dans l'espace client OVHcloud ; ne pas conserver cette clé administrateur dans `backup.env` :

```bash
docker compose --profile backup --env-file ops/ovh/.env -f ops/ovh/compose.yaml run --rm \
  --entrypoint /usr/bin/bash backup -lc \
  'aws --endpoint-url "$OVH_S3_ENDPOINT" --region "$OVH_S3_REGION" s3api put-bucket-lifecycle-configuration --bucket "$OVH_S3_BUCKET" --lifecycle-configuration file:///usr/local/share/gawjaay/lifecycle.json'
```

OVHcloud documente la gestion des versions S3 ; son activation ne peut pas être annulée, seulement suspendue. Décider de l'activer avant toute mise en service et vérifier les coûts de stockage des anciennes versions. Voir [versioning OVHcloud](https://docs.ovhcloud.com/fr/guides/storage-and-backup/object-storage/s3-versioning) et [compatibilité S3](https://docs.ovhcloud.com/fr/guides/storage-and-backup/object-storage/s3-s3-compliancy).

Installer le timer après avoir cloné le dépôt dans `/opt/gawjaay` et renseigné les deux fichiers de secrets dans `ops/ovh/` :

```bash
sudo chmod 600 /opt/gawjaay/ops/ovh/.env /opt/gawjaay/ops/ovh/backup.env
sudo install -m 0644 ops/ovh/gawjaay-backup.service /etc/systemd/system/
sudo install -m 0644 ops/ovh/gawjaay-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start gawjaay-backup.service
sudo journalctl -u gawjaay-backup.service --no-pager
sudo systemctl enable --now gawjaay-backup.timer
systemctl list-timers gawjaay-backup.timer
```

Le service systemd s'exécute en root uniquement pour appeler le socket Docker ; les opérations PostgreSQL/S3 sont exécutées dans le conteneur `backup`. Le premier lancement manuel doit produire `BACKUP_STATUS=verified` avant d'activer le timer.

## Test de restauration

Le script refuse toute restauration sans confirmation explicite et si le schéma public cible contient déjà des objets. Il n'exécute jamais `DROP` ni `pg_restore --clean`.

```bash
docker compose --profile backup --env-file ops/ovh/.env -f ops/ovh/compose.yaml run --rm \
  --user 0:0 \
  -v /chemin/vers/gawjaay-backup-identity.txt:/run/secrets/age-identity:ro \
  -e RESTORE_DATABASE_URL='postgresql://USER:PASSWORD@db:5432/base_de_test_vide' \
  -e RESTORE_AGE_IDENTITY_FILE=/run/secrets/age-identity \
  -e RESTORE_S3_KEY='daily/gawjaay-YYYYMMDDTHHMMSSZ.dump.age' \
  -e RESTORE_CONFIRM=RESTORE_TO_EMPTY_DATABASE \
  --entrypoint /usr/bin/bash backup /usr/local/bin/gawjaay-restore.sh
```

Toujours restaurer dans une base vide de test, vérifier les migrations, les nombres de lignes et les parcours applicatifs avant d'autoriser une reprise. Ne jamais tester une restauration sur la base de production.

## Ce qui reste volontairement à faire après préparation

- Créer le VPS, le bucket et les identifiants dans le compte OVHcloud.
- Exécuter un premier transfert réel depuis Neon vers le bucket OVH et conserver la preuve SHA-256.
- Effectuer un test de restauration complet sur une base isolée.
- Définir le domaine et vérifier DNS/TLS.
- Répéter la recette applicative sur le VPS, puis préparer une bascule avec retour arrière.
- Ne pas arrêter Render ou Neon avant validation et autorisation explicite.

## Dépendances d'exploitation

Installer sur le VPS : Docker Engine + Compose et systemd. Les outils PostgreSQL, age, AWS CLI et jq sont fournis dans l'image isolée de sauvegarde. Les fichiers `.env` et `backup.env` doivent rester en permissions 600.
