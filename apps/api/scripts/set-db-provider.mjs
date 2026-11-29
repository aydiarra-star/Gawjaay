#!/usr/bin/env node
/**
 * Sélectionne le provider Prisma data source selon `DATABASE_PROVIDER`.
 *
 * Prisma n'accepte pas de provider piloté par variable d'environnement. Pour
 * garder UN SEUL schéma canonique (aucune duplication de modèles), ce script
 * réécrit le provider et active `directUrl` uniquement en PostgreSQL : Prisma
 * Migrate/pg_dump utilisent la connexion directe Neon, l'API garde le pooler.
 *
 *   DATABASE_PROVIDER=sqlite      (défaut) → dev / test / CI / déploiement Docker
 *   DATABASE_PROVIDER=postgresql            → production PostgreSQL managé
 *
 * Idempotent : relancer le script ne change rien s'il est déjà correct.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const SUPPORTED = ['sqlite', 'postgresql'];
const provider = (process.env.DATABASE_PROVIDER ?? 'sqlite').trim().toLowerCase();

if (!SUPPORTED.includes(provider)) {
  console.error(
    `DATABASE_PROVIDER invalide : « ${provider} ». Valeurs acceptées : ${SUPPORTED.join(', ')}.`,
  );
  process.exit(1);
}

const here = dirname(fileURLToPath(import.meta.url));
const schemaPath = join(here, '..', 'prisma', 'schema.prisma');
const schema = readFileSync(schemaPath, 'utf8');

const datasourceRe = /(datasource\s+\w+\s*\{[^}]*?provider\s*=\s*)"[^"]*"/s;
if (!datasourceRe.test(schema)) {
  console.error('Bloc `datasource { provider = … }` introuvable dans prisma/schema.prisma.');
  process.exit(1);
}

let updated = schema.replace(datasourceRe, `$1"${provider}"`);

const datasourceBlockRe = /(datasource\\s+\\w+\\s*\\{)([^}]*)(\\})/s;
const datasourceMatch = updated.match(datasourceBlockRe);
if (!datasourceMatch) {
  console.error('Bloc datasource Prisma introuvable.');
  process.exit(1);
}
let datasourceBody = datasourceMatch[2].replace(/^\\s*directUrl\\s*=.*\\r?\\n?/gm, '');
if (provider === 'postgresql') {
  const urlLine = /(\\n\\s*url\\s*=\\s*env\\("DATABASE_URL"\\)\\s*)/;
  if (!urlLine.test(datasourceBody)) {
    console.error('Ligne url = env("DATABASE_URL") introuvable dans datasource.');
    process.exit(1);
  }
  datasourceBody = datasourceBody.replace(urlLine, `$1\\n  directUrl = env("DATABASE_URL_UNPOOLED")`);
}
updated = updated.replace(datasourceBlockRe, `$1${datasourceBody}$3`);
if (updated === schema) {
  console.log(`Prisma datasource déjà en « ${provider} » — aucun changement.`);
} else {
  writeFileSync(schemaPath, updated);
  console.log(`Prisma datasource configuré en « ${provider} ».`);
}
