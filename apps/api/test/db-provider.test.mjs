import { describe, expect, it } from 'vitest';
import { rewriteDatasourceProvider } from '../scripts/db-provider.mjs';

const sqliteSchema = `datasource db {
  provider = "sqlite"
  url      = env("DATABASE_URL")
}

generator client {
  provider = "prisma-client-js"
}
`;

describe('rewriteDatasourceProvider', () => {
  it('adds a separate direct URL on its own line for PostgreSQL', () => {
    const result = rewriteDatasourceProvider(sqliteSchema, 'postgresql');
    expect(result).toContain('provider = "postgresql"');
    expect(result).toMatch(/directUrl = env\("DATABASE_URL_UNPOOLED"\)\r?\n\}/);
    expect(result.match(/directUrl\s*=/g)).toHaveLength(1);
  });

  it('is idempotent when PostgreSQL is selected repeatedly', () => {
    const first = rewriteDatasourceProvider(sqliteSchema, 'postgresql');
    expect(rewriteDatasourceProvider(first, 'postgresql')).toBe(first);
  });

  it('removes directUrl again when switching back to SQLite', () => {
    const postgresSchema = rewriteDatasourceProvider(sqliteSchema, 'postgresql');
    const result = rewriteDatasourceProvider(postgresSchema, 'sqlite');
    expect(result).not.toContain('directUrl');
    expect(result).toContain('provider = "sqlite"');
  });

  it('rejects unsupported providers and malformed datasource blocks', () => {
    expect(() => rewriteDatasourceProvider(sqliteSchema, 'mysql')).toThrow(/non pris en charge/);
    expect(() => rewriteDatasourceProvider('generator client {}', 'postgresql')).toThrow(/datasource/);
  });
});
