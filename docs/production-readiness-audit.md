# Audit de préparation à la mise en service — GawJaay

Date : 29 novembre 2026 (Europe/Paris)  
Commit déployé : `f4cde744d5727d5afa11530a65e83b16b287aba6` (migration Neon, URL directe, liveness et restauration snapshot)

## Verdict

**GawJaay dispose d'une API en ligne, d'un frontend publié, d'une base Neon migrée et d'un parcours de récupération de mot de passe testé. Le pilote réel reste bloqué par l'expéditeur email vérifié et la première sauvegarde chiffrée hors Neon validée.** La base Render gratuite qui expire le 29 décembre 2026 n'est plus la base active.

## Architecture actuelle

| Composant | État vérifié |
| --- | --- |
| Frontend | GitHub Pages : `https://aydiarra-star.github.io/Gawjaay/`; bundle contient Mot de passe oublié et Nouveau mot de passe. |
| API | Render Free, Oregon, `https://gawjaay-api.onrender.com`; dernier déploiement observé `live`. |
| Base active | Neon `gawjaay-production`, PostgreSQL 16, région AWS Europe Central (Frankfurt), plan Free. |
| Capacité Neon Free | 1 GiB de stockage par branche, 100 CU-heures/mois, compute suspendu après 5 minutes par défaut, historique PITR de 6 heures. |
| Base Render historique | `gawjaay-db`, PostgreSQL 16, Free, Oregon, expiration affichée au 29/12/2026 ; non utilisée après bascule Neon. À conserver temporairement comme secours jusqu'à la fin des vérifications. |
| Prisma | 7 migrations appliquées avec succès sur Neon via l'URL directe (non poolée) ; 33 tables, dont `_prisma_migrations`. |
| Snapshot / restauration | Snapshot manuel `gawjaay-post-migrations-2026-11-29` créé ; restauré sur `gawjaay-restore-drill` ; 33 tables et 7 migrations vérifiées sur la branche restaurée. |
| Email | Interface et API Resend déployées ; envoi réel en attente de `RESEND_API_KEY` et `EMAIL_FROM` sur un domaine vérifié. |
| Tests | PR #72 et PR #74 : CI, Commerce, M5 et E2E desktop/mobile réussis. |

## Base de données et sauvegardes

- [x] Nouveau projet Neon Free créé en Frankfurt.
- [x] Connexion de l'API Render basculée sur le Neon pooler.
- [x] Les sept migrations versionnées ont été appliquées ; aucune migration en attente.
- [x] Les trente-trois tables attendues ont été vérifiées.
- [x] Snapshot manuel créé et restauration testée sur une branche isolée ; la structure et l'historique de migrations correspondent.
- [x] URL directe Neon `DATABASE_URL_UNPOOLED` configurée ; Prisma Migrate utilise l'hôte direct sans suffixe `-pooler`. Le déploiement Render confirme 7 migrations sans erreur.
- [ ] PR #75 ajoute une sauvegarde quotidienne chiffrée vers les artefacts et Releases GitHub, avec test `pg_dump` / `pg_restore` sur PostgreSQL 16 éphémère. Le workflow doit être fusionné, la clé privée configurée dans Render et le premier run doit réussir avant de lever ce blocage.
- [ ] Le smoke test public GitHub Actions est configuré pour chaque push sur `main` ; son premier run après PR #75 doit vérifier le bundle Pages, la configuration runtime et `database.connected=true`, `database.schema=ok`, `database.mode=migrations`.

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
- **Paiements :** espèces, paiement à la livraison et enregistrement manuel d'un paiement Wave/Orange Money par le commerçant. Aucun paiement automatique n'est activé ; aucun statut payé ne doit être inventé.
- **Passerelles futures :** Wave Business et Orange Money Web Payment nécessitent onboarding marchand et permissions ; PayTech demande validation et justificatifs ; PayDunya prélève des frais transactionnels. Aucun branchement réel sans comptes, clés et validation commerciale.
- **Abonnements :** désactivés ; pas de facturation récurrente.
- **Vendeurs :** profils boutique et bana-bana déclaratifs, pas de certification officielle.

## Déploiement et sécurité

- [x] Migrations strictes : `MIGRATIONS_STRICT=true`, `DB_PUSH_FALLBACK=false`.
- [x] API Render en ligne après bascule Neon ; migrations confirmées.
- [x] Frontend Pages configuré vers la bonne URL API.
- [x] Publication Pages limitée à `main`.
- [x] Health check Render/Docker sans SQL (`/api/v1/health/live`) appliqué via sync Blueprint ; les logs confirment 200 en 1 ms et le compute Neon peut s'endormir.
- [x] Workflow de smoke public déclenché sur chaque push `main` ; premier run à confirmer après fusion PR #75.
- [x] URL Neon poolée pour l'API et directe pour Prisma Migrate/pg_dump.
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
