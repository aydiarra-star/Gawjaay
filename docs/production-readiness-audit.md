# Audit de préparation à la mise en service — GawJaay

Date : 29 novembre 2026 (Europe/Paris)  
Commit de référence : `bea08719ea0c2afcba6e2ff5024898424e60117f`

## Verdict

**Le socle API et frontend est déployé, les parcours principaux sont testés, mais GawJaay ne doit pas encore recevoir de données commerciales réelles.** Le blocage prioritaire est la base Render Free qui expire le 29 décembre 2026 et l'absence de sauvegarde externe restaurée. L'interface de récupération de compte est publiée, mais l'envoi email attend un expéditeur vérifié et sa clé API.

## État réellement vérifié

| Élément | État |
| --- | --- |
| API Render | `https://gawjaay-api.onrender.com`, déploiement du commit `bea0871` confirmé `live`. |
| PostgreSQL | `gawjaay-db`, PostgreSQL 16, région Oregon, plan Free, statut `available`, expiration **29/12/2026**. |
| Migrations | 7 migrations trouvées, aucune en attente ; `MIGRATIONS_STRICT=true`, `DB_PUSH_FALLBACK=false`, PostgreSQL joignable, démarrage réussi. |
| Santé | Journaux Render : `GET /api/v1/health` HTTP 200 après démarrage. La réponse JSON détaillée doit être validée par le smoke test public. |
| Frontend | GitHub Pages contient le nouveau bundle avec « Mot de passe oublié ? » et « Nouveau mot de passe » ; `config.js` pointe vers l'API Render. |
| Tests | PR #72 : CI, Commerce validation et M5 validation réussies ; tests API et E2E desktop/mobile passés. |
| Publication | Pages ne publie que depuis `main`. |
| Blueprint | `autoSync=false`, statut `paused` ; tout changement d'infrastructure doit être planifié et approuvé. |

## Corrections fusionnées

| PR | Correction | État |
| --- | --- | --- |
| #64 | Défilement du bandeau et slogan | Fusionnée |
| #65 | Migrations de production strictes, repli destructif désactivé | Fusionnée |
| #67 | Documentation production | Fusionnée |
| #68 | Changement de mot de passe authentifié et révocation des refresh tokens | Fusionnée |
| #69 | Positionnement bana-bana / commerçant ambulant | Fusionnée |
| #70 | Publication Pages réservée à `main` | Fusionnée |
| #71 | Audit précédent | Fusionnée |
| #72 | Récupération du mot de passe, email Resend, UI et tests E2E | Fusionnée et déployée |

## Blocages P0 — avant données réelles

- [ ] **Base durable.** Render Free expire le 29/12/2026. Solution sans abonnement identifiée : Neon Free, avec limites strictes de capacité et de restauration ; projet GawJaay pas encore créé car le connecteur Neon doit être relié au compte. Le Free actuel inclut 1 Go de stockage, 100 CU-heures par mois, compute auto-suspendu et une fenêtre de restauration instantanée de 6 heures. Cela convient à un pilote très léger, pas à une promesse SLA ni à une activité commerciale soutenue. Source : [Neon Free plan (2 octobre 2026)](https://neon.com/blog/neon-free-plan-1-gb-per-project).
- [ ] **Migration et sauvegarde.** Migrer le schéma par `prisma migrate deploy`, valider `database.connected=true`, `database.schema=ok`, `database.mode=migrations`, puis mettre en place une sauvegarde externe chiffrée et un test de restauration sur une branche/base isolée. La fenêtre PITR de 6 heures de Neon ne remplace pas une sauvegarde indépendante.
- [ ] **Email de récupération.** Code Resend et écrans déployés ; il faut une clé Resend et un expéditeur sur un domaine dont les DNS peuvent être vérifiés. Sans ces deux valeurs, le backend signale clairement que l'envoi n'est pas configuré. Aucun domaine ou secret ne doit être inventé.
- [ ] **Smoke test public.** Le workflow de contrôle externe doit confirmer que GitHub Pages sert le bon bundle et que l'API renvoie `database.connected=true`, `database.schema=ok`, `database.mode=migrations`. Les logs Render HTTP 200 ne suffisent pas seuls.

## Périmètre MVP — décisions pour ne pas créer de faux blocages

- **Fournisseurs :** le modèle actuel est un carnet de fournisseurs par boutique, avec achats et dettes. Un fournisseur n'est pas un compte GawJaay. Le portail fournisseur autonome est hors périmètre MVP ; il ne bloque pas l'ouverture.
- **SMS :** la vérification téléphonique est facultative et n'est pas requise pour le cœur du parcours commerçant. Aucun code SMS ne doit être annoncé comme envoyé.
- **Paiements :** espèces, paiement à la livraison et enregistrement manuel d'un paiement Wave/Orange Money sont les solutions MVP. Le statut « payé » ne peut être attribué que par une confirmation réelle ou un enregistrement manuel explicite du commerçant ; aucune passerelle automatique n'est active.
  - Wave Business exige un compte Wave Business ; les clés sont liées à un portefeuille et l'accès agrégateur multi-marchands nécessite une permission spécifique ([documentation Wave](https://docs.wave.com/business)).
  - Orange Money Web Payment est réservé aux commerçants enregistrés et conformes KYA ([documentation Orange](https://developer.orange.com/apis/om-webpay)).
  - PayTech exige une validation manuelle du compte et des justificatifs pour la production ; son environnement test peut débiter un montant aléatoire de 100 à 150 FCFA, donc il ne doit jamais être utilisé pour des tests publics ([documentation PayTech](https://doc.paytech.sn/doc_paytech.php)).
  - PayDunya annonce l'absence de frais d'abonnement et d'installation, mais facture les transactions ; toute collecte centralisée puis redistribution doit être étudiée avant intégration ([tarifs PayDunya](https://paydunya.com/service-fees)).
- **Abonnements :** aucun abonnement payant ni paiement récurrent n'est activé. Garder les offres payantes désactivées tant que la facturation, les conditions commerciales et les remboursements ne sont pas validés.
- **Vendeurs :** les profils boutique et bana-bana sont déclaratifs ; ne pas afficher de certification officielle sans contrôle documentaire.

## P1 — après stabilisation de la base

- [ ] Alertes de disponibilité, erreurs API, limites compute et espace de stockage.
- [ ] Mesure de latence depuis Dakar et Paris ; l'API actuelle est en Oregon.
- [ ] Conditions d'utilisation, politique de confidentialité, conservation/suppression des données et support.
- [ ] Guide de démarrage pour boutiques de quartier et bana-bana.
- [ ] Tests sur téléphones réels et connexions lentes.
- [ ] Procédure de retour arrière et exercice d'incident.

## Règles de lancement

1. Ne jamais utiliser la base Render Free expirant le 29/12/2026 pour les données réelles.
2. Aucun jeu de données fictif, faux stock, fausse commande ou fausse métrique.
3. Ne pas acheter d'offre, créer de ressource payante ou changer de région sans accord explicite.
4. Le pilote réel reste bloqué jusqu'à migration vers une base persistante, sauvegarde indépendante restaurée, smoke test public réussi et email de récupération configuré.
5. Les fonctions hors MVP (portail fournisseur, SMS, paiement automatique, abonnement payant) restent désactivées et clairement étiquetées.

## Limites de l'audit

- Les statuts Render, logs de démarrage, fichiers GitHub Pages et validations CI ont été vérifiés via les intégrations.
- L'environnement de travail ne parvient pas à ouvrir directement les domaines publics ; un workflow GitHub Actions externe est ajouté pour réaliser ce contrôle depuis un runner public.
- Aucun compte commerçant réel, donnée métier, paiement ou dépense n'a été créé pendant cet audit.
