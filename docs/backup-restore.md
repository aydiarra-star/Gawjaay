# Sauvegarde et restauration GawJaay

## Politique automatisée

Le workflow `.github/workflows/backup-postgres.yml` se déclenche :
- à chaque push sur `main` ;
- chaque jour à 03:17 UTC ;
- manuellement depuis `main` via `workflow_dispatch`.

Il obtient un jeton GitHub Actions OIDC à audience `gawjaay-backup`. L'API n'accepte que les jetons signés par GitHub et portant exactement le dépôt `aydiarra-star/GawJaay`, la branche `main` et le workflow `.github/workflows/backup-postgres.yml`. Aucun token partagé ou secret GitHub n'est nécessaire.

## Chaîne de sauvegarde

1. L'API exécute `pg_dump --format=custom` sur `DATABASE_URL_UNPOOLED` (connexion directe Neon, jamais le pooler).
2. Le runner chiffre le flux avec une clé AES-256 aléatoire et un IV aléatoire.
3. Une clé HMAC-SHA-256 distincte authentifie le ciphertext (encrypt-then-MAC).
4. Le matériau de clés est enveloppé par RSA-3072 OAEP/SHA-256 avec la clé publique versionnée dans `.github/backup-public.pem`.
5. Seule l'archive chiffrée est conservée :
   - artefact GitHub Actions pendant 90 jours ;
   - point mensuel chiffré dans une GitHub Release, conservé jusqu'à suppression manuelle.

Le dump clair transite en HTTPS et dans un pipe vers OpenSSL sur le runner éphémère ; il n'est jamais uploadé comme artefact. Les archives de Releases sont chiffrées, même si le dépôt est public.

## Vérification de restauration

Après chaque sauvegarde, le workflow envoie l'archive chiffrée à l'API avec un nouveau jeton OIDC. L'API :
- vérifie le contenu exact de l'archive ;
- déchiffre la clé RSA ;
- vérifie le HMAC avant déchiffrement ;
- déchiffre le dump ;
- le renvoie au runner via HTTPS.

Le runner restaure ce dump dans un PostgreSQL 16 temporaire, puis vérifie au minimum 25 tables et 7 migrations Prisma. Le job échoue si l'export, le déchiffrement ou la restauration échoue. L'artefact chiffré est téléversé avant le test de restauration pour conserver une copie diagnostique même si le test échoue.

## Clés et sécurité

- `BACKUP_RSA_PRIVATE_KEY` est une variable secrète Render ; elle ne doit jamais être commitée dans Git ou écrite dans les logs.
- La clé publique du dépôt n'est pas secrète.
- Ne pas supprimer ni remplacer la clé privée sans ré-encrypter les archives existantes et valider une restauration.
- Le premier workflow doit réussir avant d'autoriser des données commerçants réelles.
- La restauration automatique est un test vers une base jetable ; aucune route ne restaure directement la base de production. Une restauration réelle doit viser une nouvelle branche/base et être approuvée séparément.

## Limites

- Les artefacts quotidiens expirent après 90 jours ; les Releases mensuelles chiffrées offrent un point de récupération plus long terme.
- La clé privée est conservée dans Render. Pour une résilience complète à la perte simultanée du compte Render et de la base Neon, il faudra déposer une copie de secours de la clé dans un coffre indépendant contrôlé par le propriétaire.
- Cette chaîne ne crée aucune dépense et n'utilise aucun service payant.
