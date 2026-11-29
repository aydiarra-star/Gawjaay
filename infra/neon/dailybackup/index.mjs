import { Pool } from 'pg';
import { attachDatabasePool } from '@neon/functions';
import { parseTriggerDelivery } from '@neon/functions/triggers';
import { createHash, createHmac } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';

const BUCKET = 'gawjaay-backups';
const PREFIX = 'daily/';
const MAX_BACKUP_BYTES = Math.floor(3.5 * 1024 * 1024 * 1024);
const MAX_SINGLE_BACKUP_BYTES = 800 * 1024 * 1024;
const MAX_BACKUPS = 14;
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, idleTimeoutMillis: 10_000 });
attachDatabasePool(pool);
const s3Endpoint = process.env.AWS_ENDPOINT_URL_S3;
const s3Region = process.env.AWS_REGION;
const s3AccessKey = process.env.AWS_ACCESS_KEY_ID;
const s3SecretKey = process.env.AWS_SECRET_ACCESS_KEY;
const awsEncode = (value) => encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const hmac = (key, value) => createHmac('sha256', key).update(value).digest();
function signingKey(date) {
  const dateKey = hmac(`AWS4${s3SecretKey}`, date);
  const regionKey = hmac(dateKey, s3Region);
  const serviceKey = hmac(regionKey, 's3');
  return hmac(serviceKey, 'aws4_request');
}
async function s3Request(method, key = '', query = {}, body = undefined, contentType = undefined) {
  if (!s3Endpoint || !s3Region || !s3AccessKey || !s3SecretKey) throw new Error('Neon Object Storage credentials are not injected into this function.');
  const url = new URL(s3Endpoint);
  const suffix = [BUCKET, ...key.split('/').filter(Boolean)].map(awsEncode).join('/');
  url.pathname = `${url.pathname.replace(/\/$/, '')}/${suffix}`;
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  const canonicalQuery = [...url.searchParams.entries()].map(([k, v]) => [awsEncode(k), awsEncode(v)]).sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1])).map(([k, v]) => `${k}=${v}`).join('&');
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = amzDate.slice(0, 8);
  const payloadHash = sha256(body ?? '');
  const headers = { host: url.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  const requestHeaders = { 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  if (contentType) {
    headers['content-type'] = contentType;
    requestHeaders['content-type'] = contentType;
  }
  const signedHeaders = Object.keys(headers).sort().join(';');
  const canonicalHeaders = Object.keys(headers).sort().map((name) => `${name}:${String(headers[name]).trim()}\n`).join('');
  const canonicalRequest = [method, url.pathname, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${date}/${s3Region}/s3/aws4_request`;
  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${sha256(canonicalRequest)}`;
  const signature = createHmac('sha256', signingKey(date)).update(stringToSign).digest('hex');
  const authorization = `AWS4-HMAC-SHA256 Credential=${s3AccessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const response = await fetch(url, { method, headers: { ...requestHeaders, authorization }, body });
  if (!response.ok) throw new Error(`Neon Object Storage ${method} failed (HTTP ${response.status}).`);
  return response;
}
function decodeXml(value) {
  return value.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

const quote = (identifier) => `"${String(identifier).replaceAll('"', '""')}"`;

async function listObjects() {
  const objects = [];
  let continuation;
  do {
    const query = { 'list-type': '2', prefix: PREFIX };
    if (continuation) query['continuation-token'] = continuation;
    const xml = await (await s3Request('GET', '', query)).text();
    for (const match of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const block = match[1];
      const key = block.match(/<Key>([\s\S]*?)<\/Key>/)?.[1];
      if (!key) continue;
      objects.push({
        Key: decodeXml(key),
        Size: Number(block.match(/<Size>(\d+)<\/Size>/)?.[1] ?? 0),
        LastModified: block.match(/<LastModified>([\s\S]*?)<\/LastModified>/)?.[1] ?? null,
      });
    }
    continuation = decodeXml(xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/)?.[1] ?? '');
  } while (continuation);
  return objects;
}
async function pruneAfterUpload() {
  const objects = (await listObjects()).sort((a, b) => new Date(a.LastModified ?? 0) - new Date(b.LastModified ?? 0));
  let total = objects.reduce((sum, object) => sum + (object.Size ?? 0), 0);
  const remove = [];
  while (objects.length && (total > MAX_BACKUP_BYTES || objects.length > MAX_BACKUPS)) {
    const oldest = objects.shift();
    remove.push({ Key: oldest.Key });
    total -= oldest.Size ?? 0;
  }
  if (total > MAX_BACKUP_BYTES) throw new Error('Free object-storage backup budget (3.5 GiB) would be exceeded.');
  if (remove.length) {
    for (const object of remove) await s3Request('DELETE', object.Key);
  }
  return { retained: objects.length, retainedBytes: total, pruned: remove.length };
}

async function createBackup(scheduledAt) {
  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    transactionOpen = true;
    const tableResult = await client.query(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations'
       ORDER BY table_name`,
    );
    const tables = {};
    for (const { table_name } of tableResult.rows) {
      const rows = await client.query(`SELECT * FROM ${quote(table_name)}`);
      tables[table_name] = rows.rows;
    }
    const migrations = await client.query(
      `SELECT migration_name, checksum, finished_at, rolled_back_at
       FROM "_prisma_migrations" ORDER BY started_at`,
    );
    const backup = {
      format: 'gawjaay-postgres-json-v1',
      createdAt: new Date(scheduledAt).toISOString(),
      database: 'gawjaay',
      schema: 'public',
      migrations: migrations.rows,
      tables,
    };
    const body = gzipSync(Buffer.from(JSON.stringify(backup)), { level: 9 });
    if (body.byteLength > MAX_SINGLE_BACKUP_BYTES) throw new Error('Compressed backup exceeds the 800 MiB per-run safety limit.');
    await client.query('COMMIT');
    transactionOpen = false;
    const key = `${PREFIX}${new Date(scheduledAt).toISOString().replaceAll(':', '-').replaceAll('.', '-')}.json.gz`;
    await s3Request('PUT', key, {}, body, 'application/gzip');
    const retention = await pruneAfterUpload();
    return { key, bytes: body.byteLength, tables: Object.keys(tables).length, migrations: migrations.rows.length, retention };
  } catch (error) {
    if (transactionOpen) await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

function orderTables(names, foreignKeys) {
  const nodes = new Set(names);
  const indegree = new Map([...nodes].map((name) => [name, 0]));
  const children = new Map([...nodes].map((name) => [name, new Set()]));
  for (const edge of foreignKeys) {
    if (edge.child === edge.parent || !nodes.has(edge.child) || !nodes.has(edge.parent)) continue;
    if (!children.get(edge.parent).has(edge.child)) {
      children.get(edge.parent).add(edge.child);
      indegree.set(edge.child, indegree.get(edge.child) + 1);
    }
  }
  const queue = [...nodes].filter((name) => indegree.get(name) === 0).sort();
  const ordered = [];
  while (queue.length) {
    const name = queue.shift();
    ordered.push(name);
    for (const child of children.get(name)) {
      indegree.set(child, indegree.get(child) - 1);
      if (indegree.get(child) === 0) queue.push(child);
    }
  }
  if (ordered.length !== nodes.size) throw new Error('Foreign-key cycle detected; restore refused.');
  return ordered;
}

async function restoreBackup(key) {
  if (!key || !key.startsWith(PREFIX) || !key.endsWith('.json.gz')) throw new Error('A valid daily backup key is required.');
  const object = await s3Request('GET', key);
  const backup = JSON.parse(gunzipSync(Buffer.from(await object.arrayBuffer())).toString('utf8'));
  if (backup.format !== 'gawjaay-postgres-json-v1' || backup.database !== 'gawjaay' || backup.schema !== 'public') {
    throw new Error('Backup format or database identity is invalid.');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL SERIALIZABLE');
    try {
      const targetTables = await client.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations'`,
      );
      const targetNames = targetTables.rows.map((row) => row.table_name).sort();
      const backupNames = Object.keys(backup.tables).sort();
      if (JSON.stringify(targetNames) !== JSON.stringify(backupNames)) throw new Error('Target schema does not match the backup. Apply Prisma migrations first.');

      const targetMigrations = await client.query(
        `SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`,
      );
      const sourceMigrations = backup.migrations.filter((row) => row.finished_at && !row.rolled_back_at).map((row) => row.migration_name).sort();
      const appliedMigrations = targetMigrations.rows.map((row) => row.migration_name).sort();
      if (JSON.stringify(appliedMigrations) !== JSON.stringify(sourceMigrations)) throw new Error('Target migration history does not match the backup.');

      for (const table of targetNames) {
        const count = await client.query(`SELECT count(*)::int AS count FROM ${quote(table)}`);
        if (count.rows[0].count !== 0) throw new Error(`Restore refused: target table ${table} is not empty.`);
      }

      const fkResult = await client.query(
        `SELECT tc.table_name AS child, ccu.table_name AS parent
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name AND tc.constraint_schema = kcu.constraint_schema
         JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name AND ccu.constraint_schema = tc.constraint_schema
         WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.constraint_schema = 'public'`,
      );
      const order = orderTables(targetNames, fkResult.rows);
      const categoryParents = [];
      for (const table of order) {
        for (const original of backup.tables[table]) {
          const row = { ...original };
          if (table === 'Category' && row.parentId) {
            categoryParents.push({ id: row.id, parentId: row.parentId });
            row.parentId = null;
          }
          const columns = Object.keys(row);
          if (!columns.length) continue;
          const values = columns.map((column) => row[column]);
          const placeholders = columns.map((_, index) => `$${index + 1}`);
          await client.query(
            `INSERT INTO ${quote(table)} (${columns.map(quote).join(', ')}) VALUES (${placeholders.join(', ')})`,
            values,
          );
        }
      }
      for (const relation of categoryParents) {
        await client.query(`UPDATE "Category" SET "parentId" = $1 WHERE "id" = $2`, [relation.parentId, relation.id]);
      }
      await client.query('COMMIT');
      return { key, restoredTables: order.length, restoredRows: Object.values(backup.tables).reduce((sum, rows) => sum + rows.length, 0) };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  } finally {
    client.release();
  }
}

export default {
  async fetch(request) {
    const parsed = await parseTriggerDelivery(request);
    if (!parsed.ok) return new Response(parsed.error, { status: parsed.error === 'invalid_body' ? 400 : 401 });
    if (parsed.invocation.type !== 'schedule') return new Response('schedule trigger required', { status: 400 });
    const url = new URL(request.url);
    try {
      if (url.pathname === '/backup') {
        const scheduledAt = parsed.invocation.data?.scheduledAt ?? parsed.invocation.scheduledAt ?? new Date().toISOString();
        return Response.json({ ok: true, ...(await createBackup(scheduledAt)) });
      }
      if (url.pathname === '/restore' || url.pathname.startsWith('/restore/')) {
        const key = url.pathname === '/restore'
          ? url.searchParams.get('key')
          : decodeURIComponent(url.pathname.slice('/restore/'.length));
        return Response.json({ ok: true, ...(await restoreBackup(key)) });
      }
      return new Response('not found', { status: 404 });
    } catch (error) {
      console.error('[gawjaay-backup] operation failed:', error?.message ?? 'unknown error');
      return Response.json({ ok: false, error: 'backup operation failed' }, { status: 500 });
    }
  },
};
