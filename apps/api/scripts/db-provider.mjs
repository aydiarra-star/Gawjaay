/**
 * Réécriture pure du bloc datasource Prisma. Garder cette fonction sans effet
 * de bord permet de tester les deux providers et l'idempotence sans modifier
 * le schéma du dépôt pendant les tests parallèles.
 */
export function rewriteDatasourceProvider(schema, provider) {
  if (!['sqlite', 'postgresql'].includes(provider)) {
    throw new Error(`Provider Prisma non pris en charge : ${provider}`);
  }

  const datasourceRe = /(datasource\\s+\\w+\\s*\\{[^}]*?provider\\s*=\\s*)"[^"]*"/s;
  if (!datasourceRe.test(schema)) {
    throw new Error('Bloc datasource Prisma introuvable.');
  }

  let updated = schema.replace(datasourceRe, `$1"${provider}"`);
  const blockRe = /(datasource\\s+\\w+\\s*\\{)([^}]*)(\\})/s;
  const match = updated.match(blockRe);
  if (!match) throw new Error('Bloc datasource Prisma introuvable.');

  let body = match[2].replace(/^[ \\t]*directUrl[ \\t]*=.*(?:\\r?\\n|$)/gm, '');
  if (provider === 'postgresql') {
    const lines = body.split(/\\r?\\n/);
    const urlIndex = lines.findIndex((line) =>
      /^[ \\t]*url[ \\t]*=[ \\t]*env\\("DATABASE_URL"\\)[ \\t]*$/.test(line),
    );
    if (urlIndex < 0) {
      throw new Error('Ligne url = env("DATABASE_URL") introuvable dans datasource.');
    }
    lines.splice(urlIndex + 1, 0, '  directUrl = env("DATABASE_URL_UNPOOLED")');
    body = lines.join('\\n');
  }

  return updated.replace(blockRe, `$1${body}$3`);
}
