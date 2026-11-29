# Sauvegardes PostgreSQL GawJaay (Neon)

## Architecture

- Fonction Neon Node.js 24 : `dailybackup`, code source dans `infra/neon/dailybackup/`.
- Base ciblée : branche de production Neon, variable `DATABASE_URL` injectée par Neon.
- Stockage privé : bucket `gawjaay-backups` (aucun accès public).
- Déclencheur : quotidien à **02:15 UTC** (03:15 à Paris en hiver).
- Runtime : Node.js 24 utilise `pg.Pool` avec `attachDatabasePool` (`@neon/functions`). Le paquet `pg` et ses dépendances sont intégrés au bundle esbuild ; le bundle fournit aussi `createRequire` pour les dépendances CommonJS.\n- Format : export JSON compressé gzip, avec snapshot PostgreSQL cohérent (`REPEATABLE READ READ ONLY`), noms des tables et historique Prisma.
- Rétention : au plus 14 sauvegardes et 3,5 Gio cumulés ; limite de 800 Mio par fichier compressé pour préserver la marge sous le quota de 5 Go du stockage gratuit.
- Le dépôt n'inclut aucun identifiant, clé S3, URI de connexion ni secret.

## Sécurité

La route ne s'exécute que pour un déclencheur Neon signé de type `schedule`. Le bucket est privé. Le processus d'import exige un schéma et un historique de migrations identiques et refuse toute table cible non vide. L'import est transactionnel et s'annule intégralement à la première erreur. La restauration utilise elle aussi un déclencheur Neon signé, avec une clé d'objet dans le chemin `/restore/daily/<fichier>.json.gz`. Ne jamais activer ce déclencheur sur la branche de production ; effectuer les exercices sur une branche vide et isolée.

## Déploiement

Déployer `infra/neon/dailybackup/` sur la branche de production du projet Neon avec le slug `dailybackup` (runtime Node.js 24). Créer le bucket privé `gawjaay-backups` si absent. Configurer un déclencheur schedule `15 2 * * *` pointant sur `/backup`.

## Contrôle après déploiement

1. Vérifier que le déclencheur est activé et que son prochain passage est affiché.
2. Contrôler les logs de la fonction après l'exécution planifiée.
3. Vérifier qu'un objet `daily/*.json.gz` apparaît dans le bucket privé, avec une taille non nulle.
4. Faire un exercice de restauration sur une branche Neon temporaire créée à partir du même schéma et des mêmes migrations, jamais sur la base de production.
5. Conserver le rapport de restauration (nombre de tables et de lignes) et supprimer la branche de test uniquement après validation.

## Limites

Cette sauvegarde applicative est une protection supplémentaire, pas un remplacement des sauvegardes/PITR natives de Neon. La limite de 800 Mio par fichier doit être surveillée : si elle est atteinte, l'exécution échoue sans supprimer les sauvegardes existantes. Toute augmentation de quota ou offre payante exige l'accord du propriétaire.
