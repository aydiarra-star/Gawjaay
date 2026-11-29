#!/usr/bin/env node
/**
 * Sélectionne le provider Prisma selon DATABASE_PROVIDER.
 * Le schéma canonique reste unique ; PostgreSQL utilise DATABASE_URL pour
 * l'application (pooler) et DATABASE_URL_UNPOOLED pour les migrations.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { rewriteDatasourceProvider } from './db-provider.mjs';

const SUPPORTED = ['sqlite', 'postgresql'];
const provider = (process.env.DATABASE_PROVIDER ?? 'sqlite').trim().toLowerCase();

if (!SUPPORTED.includes(provider)) {
  console.error(`DATABASE_PROVIDER invalide : « ${provider} ». Valeurs acceptées : ${SUPPORTED.join(', ')}.`);
  process.exit(1);
}

const here = dirname(fileURLToPath(import.meta.url));
const schemaPath = join(here, '..', 'prisma', 'schema.prisma');
const schema = readFileSync(schemaPath, 'utf8');

let updated;
try {
  updated = rewriteDatasourceProvider(schema, provider);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

if (updated === schema) {
  console.log(`Prisma datasource déjà en « ${provider} » — aucun changement.`);
} else {
  writeFileSync(schemaPath, updated);
  console.log(`Prisma datasource configuré en « ${provider} ».`);
}
