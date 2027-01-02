import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Backfill de `Product.searchName` (migration `20261230_backfill_product_search_name`).
 *
 * Le problème corrigé : `Product.searchName` existe depuis la M5.3 mais n'était
 * alimenté qu'à l'écriture. Les produits antérieurs restaient NULL, et la
 * recherche retombait sur `name` — comparaison SENSIBLE à la casse sur
 * PostgreSQL. En production, taper « mangue » ne trouvait donc pas « Mangue
 * Kent » pour ces anciens produits (alors que les tests SQLite passaient).
 *
 * Ces tests exécutent la vraie migration sur un PostgreSQL réel (PGlite) :
 *  - un produit historique (searchName NULL) est bien normalisé ;
 *  - les accents et la casse sont neutralisés comme dans `normalizeForSearch` ;
 *  - la migration est idempotente et n'écrase jamais une valeur déjà calculée.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.join(here, '..');
const migrationsDir = path.join(apiRoot, 'prisma', 'migrations');
const BACKFILL_DIR = '20261230_backfill_product_search_name';

function migrationDirs(): string[] {
  return readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

const backfillSql = readFileSync(path.join(migrationsDir, BACKFILL_DIR, 'migration.sql'), 'utf8');

const db = new PGlite();

beforeAll(async () => {
  for (const dir of migrationDirs()) {
    const sql = readFileSync(path.join(migrationsDir, dir, 'migration.sql'), 'utf8');
    await db.exec('BEGIN');
    try {
      await db.exec(sql);
      await db.exec('COMMIT');
    } catch (error) {
      await db.exec('ROLLBACK');
      throw new Error(`Migration ${dir} refusée : ${(error as Error).message}`);
    }
  }
}, 120_000);

afterAll(async () => {
  await db.close();
});

/** Insère une organisation + un produit historique (searchName NULL). */
async function insertLegacyProduct(input: {
  id: string;
  name: string;
  description?: string | null;
  format?: string | null;
  searchName?: string | null;
}): Promise<void> {
  const now = new Date().toISOString();
  await db.query(
    `INSERT INTO "Organization" ("id", "name", "slug", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, $4) ON CONFLICT ("id") DO NOTHING`,
    ['org-backfill', 'Organisation backfill', 'org-backfill', now],
  );
  await db.query(
    `INSERT INTO "Product"
       ("id", "organizationId", "name", "sku", "description", "format", "searchName",
        "packaging", "purchasePrice", "price", "alertThreshold", "isActive",
        "marketplaceVisible", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'sac', 1000, 1500, 0, true, true, $8, $8)`,
    [input.id, 'org-backfill', input.name, `SKU-${input.id}`, input.description ?? null, input.format ?? null, input.searchName ?? null, now],
  );
}

async function searchNameOf(id: string): Promise<string | null> {
  const rows = await db.query<{ searchName: string | null }>(`SELECT "searchName" FROM "Product" WHERE "id" = $1`, [id]);
  return rows.rows[0]?.searchName ?? null;
}

describe('backfill de searchName sur PostgreSQL', () => {
  it('normalise les produits historiques (casse, accents, espaces)', async () => {
    await insertLegacyProduct({
      id: 'legacy-1',
      name: 'Mangue  Kent',
      description: 'Variété greffée',
      format: '10 kg',
    });

    await db.exec(backfillSql);

    const value = await searchNameOf('legacy-1');
    // minuscules, accents retirés, espaces compactés
    expect(value).toBe('mangue kent variete greffee 10 kg');
  });

  it('retire les diacritiques comme normalizeForSearch (é, è, ê, à, ç, ô, ï)', async () => {
    await insertLegacyProduct({
      id: 'legacy-2',
      name: 'Élégant café d’Arabie',
      description: 'Torréfié à Dakar, très apprécié',
      format: '500 g',
    });

    await db.exec(backfillSql);

    const value = await searchNameOf('legacy-2');
    expect(value).toContain('elegant cafe d’arabie');
    expect(value).toContain('torrefie a dakar');
    expect(value).toContain('tres apprecie');
  });

  it('est idempotente : une seconde exécution ne modifie rien', async () => {
    const before = await searchNameOf('legacy-1');
    await db.exec(backfillSql);
    expect(await searchNameOf('legacy-1')).toBe(before);
  });

  it('n’écrase jamais une valeur déjà calculée par l’application', async () => {
    await insertLegacyProduct({
      id: 'legacy-3',
      name: 'Riz parfumé',
      // Valeur volontairement différente de ce que produirait le SQL : elle doit
      // être conservée (la migration ne traite que les NULL).
      searchName: 'valeur-app-deja-calculee',
    });

    await db.exec(backfillSql);

    expect(await searchNameOf('legacy-3')).toBe('valeur-app-deja-calculee');
  });

  it('rend les produits historiques trouvables par une recherche en minuscules', async () => {
    // Requête identique à celle de `GET /products` : `searchName` contient le terme.
    const rows = await db.query<{ id: string }>(
      `SELECT "id" FROM "Product" WHERE "searchName" LIKE '%' || $1 || '%' ORDER BY "id"`,
      ['mangue'],
    );
    expect(rows.rows.map((r) => r.id)).toContain('legacy-1');
  });
});
