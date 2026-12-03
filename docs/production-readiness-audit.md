# Audit de préparation à la mise en service — GawJaay

Date : 29 novembre 2026 (Europe/Paris)  
Commit déployé : `578c6a97930d31b799d59fbce59c2ac6993a33f0`

## Verdict

**GawJaay dispose d'une API en ligne, d'un frontend publié, d'une base Neon migrée, d'un smoke test public réussi et d'une sauvegarde quotidienne privée dans Neon Object Storage. Le pilote réel reste bloqué par deux dépendances externes : expéditeur email vérifié et sauvegarde chiffrée hors Neon.** La base Render gratuite qui expire le 29 décembre 2026 n'est plus la base active.

## Architecture actuelle

| Composant | État vérifié |
| --- | --- |
| Frontend | GitHub Pages : `https://aydiarra-star.github.io/Gawjaay/`; bundle contient Mot de passe oublié et Nouveau mot de passe. |
| API | Render Free, Oregon, `https://gawjaay-api.onrender.com`; commit `578c6a9` déployé `live`. |
| Base active | Neon `gawjaay-production`, PostgreSQL 16, région AWS Europe Central (Frankfurt), plan Free. |
| Capacité Neon Free | 1 GiB PostgreSQL, 5 GB Object Storage, 100 CU-heures et 1 million d'invocations de fonctions par projet/mois ; usage à surveiller. |
| Base Render historique | `gawjaay-db`, PostgreSQL 16, Free, Oregon, expiration affichée au 29/12/2026 ; non utilisée après bascule Neon. À conserver temporairement comme secours jusqu'à la fin des vérifications. |
| Prisma | 7 migrations appliquées avec succès sur Neon ; 33 tables, dont `_prisma_migrations`. |
| Snapshot / restauration | Snapshot manuel `gawjaay-post-migrations-2026-11-29` créé ; restauré sur `gawjaay-restore-drill` ; 33 tables et 7 migrations vérifiées sur la branche restaurée. |
| Sauvegarde quotidienne | Fonction Neon Node.js 24 déployée ; bucket privé `gawjaay-backups`, cron 02:15 UTC, rétention 14 fichiers / 3,5 GiB ; première sauvegarde de production vérifiée (834 octets). Déclencheur de restauration signé testé sur une branche isolée vide. |
| Email | Interface et API Resend déployées ; envoi réel en attente de `RESEND_API_KEY` et `EMAIL_FROM` sur un domaine vérifié. |
| Tests | PR #76 sauvegardes et PR #59 UX mobile fusionnées ; CI, Commerce, M5 et E2E desktop/mobile réussis. |

## Base de données et sauvegardes

- [x] Nouveau projet Neon Free créé en Frankfurt.
- [x] Connexion de l'API Render basculée sur le Neon pooler.
- [x] Les sept migrations versionnées ont été appliquées ; aucune migration en attente.
- [x] Les trente-trois tables attendues ont été vérifiées.
- [x] Snapshot manuel créé et restauration testée sur une branche isolée ; la structure et l'historique de migrations correspondent.
- [x] URL directe Neon `DATABASE_URL_UNPOOLED` déclarée dans Prisma `directUrl` ; les logs Render confirment les migrations sur l'hôte direct sans `-pooler`.
- [x] Sauvegarde quotidienne privée dans Neon Object Storage ; première sauvegarde de production vérifiée et restauration signée exercée sur une branche isolée.
- [ ] Ajouter une copie chiffrée indépendante hors Neon et tester `pg_dump` / `pg_restore` : Object Storage et PITR restent dans le même fournisseur et ne protègent pas d'une perte de compte/projet Neon.
- [x] Smoke test public GitHub Actions exécuté après déploiement : bundle Pages, configuration API, `database.connected=true`, `database.schema=ok`, `database.mode=migrations`.

Le plan Free est suffisant pour un pilote très léger et une démonstration ; il n'apporte ni SLA, ni garantie de disponibilité, ni sauvegarde hors fournisseur. La limite de 100 CU-heures et 1 GiB doit être surveillée. L'API Render est encore dans l'Oregon alors que Neon est à Frankfurt : mesurer la latence réelle depuis Dakar et Paris ; ne pas promettre une expérience temps réel avant cette mesure.

## Compte et récupération

- [x] Page « Mot de passe oublié ? » depuis la connexion.
- [x] Page « Nouveau mot de passe » avec validation et retour à la connexion.
- [x] Jeton de récupération à usage unique, haché en base et expirant après une heure.
- [x] Ancien jeton invalidé lors d'une nouvelle demande.
- [x] Réponse anti-énumération, y compris si l'envoi Resend échoue.
- [x] Parcours API et E2E desktop/mobile validés.
- [ ] Vérifier un domaine expéditeur auprès de Resend, puis saisir la clé API et l'adresse `EMAIL_FROM` dans Render. Sans cela, l'API refuse explicitement la récupération en production.
- SMS non requis pour le parcours cœur MVP ; aucun code SMS n'est prétendu envoyé.

## Périmètre produit du pilote

- **Fournisseurs :** fiches internes par boutique (contacts, achats, dettes). Un fournisseur n'est pas un compte utilisateur externe dans le MVP ; le portail autonome ne bloque pas le pilote.
- **Paiements :** espèces, paiement à la livraison et enregistrement manuel de Wave/Orange Money/Free Money/Wizall restent disponibles. L'adaptateur PayTech (checkout hébergé + IPN authentifiée) est développé dans la PR dédiée ; `PAYTECH_MODE=disabled` par défaut. Aucun paiement n'est considéré comme encaissé avant IPN valide.
- **Activation PayTech :** nécessite `PAYTECH_API_KEY`, `PAYTECH_API_SECRET`, `API_PUBLIC_URL` et `APP_PUBLIC_URL` dans les secrets d'environnement serveur. Le mode Sandbox (`PAYTECH_MODE=test`) est réservé aux essais internes et débite un montant de test aléatoire entre 100 et 150 FCFA ; la production (`PAYTECH_MODE=prod`) exige l'activation du compte marchand par PayTech et les justificatifs demandés. Les clés ne doivent jamais être exposées au frontend.
- **Abonnements :** désactivés ; pas de facturation récurrente.
- **Vendeurs :** profils boutique et bana-bana déclaratifs, pas de certification officielle.

## Déploiement et sécurité

- [x] Migrations strictes : `MIGRATIONS_STRICT=true`, `DB_PUSH_FALLBACK=false`.
- [x] API Render en ligne après bascule Neon ; migrations confirmées.
- [x] Frontend Pages configuré vers la bonne URL API.
- [x] Publication Pages limitée à `main`.
- [x] Health check hébergeur sans SQL (`/api/v1/health/live`) pour permettre le scale-to-zero Neon.
- [x] Contrôle public automatique après chaque publication Pages.
- [x] URL Neon poolée pour le trafic API et URL directe pour les migrations ; séparation vérifiée dans les logs Render.
- [ ] Finaliser la politique de confidentialité, conditions d'utilisation, conservation/suppression, support et signalement.
- [ ] Mesurer la latence depuis Dakar/Paris et tester sur appareils réels / connexions lentes.

## Règles de lancement

1. Ne pas utiliser l'ancienne base Render Free qui expire le 29/12/2026.
2. Ne pas considérer le snapshot Neon comme sauvegarde hors fournisseur.
3. Ne pas ouvrir le pilote réel avant une sauvegarde indépendante restaurée, le smoke test public réussi et la récupération email activée.
4. Aucun abonnement payant, changement de plan, dépense ou donnée commerciale fictive.
5. Le portail fournisseur autonome, SMS et paiement automatique restent hors périmètre MVP et clairement désactivés.

## Limites de cet audit

- Les migrations, tables et restauration snapshot ont été vérifiées directement sur Neon.
- Les déploiements, logs et variables Render ont été vérifiés via l'intégration.
- Le test HTTP depuis l'environnement de travail n'est pas fiable ; le smoke test public de PR #73 doit fournir une preuve depuis un runner externe.
- Aucune donnée commerçant réelle ni paiement réel n'a été créé.
