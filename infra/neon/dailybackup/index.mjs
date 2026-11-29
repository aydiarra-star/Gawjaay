import { Pool } from '@neondatabase/serverless';
import { attachDatabasePool } from '@neon/functions';
import { parseTriggerDelivery } from '@neon/functions/triggers';
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { gzipSync, gunzipSync } from 'node:zlib';

const BUCKET = 'gawjaay-backups';
const PREFIX = 'daily/';
const MAX_BACKUP_BYTES = Math.floor(3.5 * 1024 * 1024 * 1024);
const MAX_SINGLE_BACKUP_BYTES = 800 * 1024 * 1024;
const MAX_BACKUPS = 14;
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, idleTimeoutMillis: 10_000 });
attachDatabasePool(pool);
const s3 = new S3Client({
  endpoint: process.env.AWS_ENDPOINT_URL_S3,
  region: process.env.AWS_REGION,
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
});

const quote = (identifier) => `"${String(identifier).replaceAll('"', '""')}"`;

async function listObjects() {
  const objects = [];
  let ContinuationToken;
  do {
    const page = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: PREFIX, ContinuationToken }));
    objects.push(...(page.Contents ?? []));
    ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (ContinuationToken);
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
    const result = await s3.send(new DeleteObjectsCommand({ Bucket: BUCKET, Delete: { Objects: remove, Quiet: true } }));
    if (result.Errors?.length) throw new Error('One or more expired backups could not be pruned.');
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
    await s3.send(new PutObjectCommand({
      Bucket: BUCKET,
      Key: key,
      Body: body,
      ContentLength: body.byteLength,
      ContentType: 'application/gzip',
      Metadata: { format: backup.format, tables: String(Object.keys(tables).length) },
    }));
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
  const object = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  const chunks = [];
  for await (const chunk of object.Body) chunks.push(Buffer.from(chunk));
  const backup = JSON.parse(gunzipSync(Buffer.concat(chunks)).toString('utf8'));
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
      if (url.pathname === '/restore') {
        const key = url.searchParams.get('key');
        return Response.json({ ok: true, ...(await restoreBackup(key)) });
      }
      return new Response('not found', { status: 404 });
    } catch (error) {
      console.error('[gawjaay-backup] operation failed:', error?.message ?? 'unknown error');
      return Response.json({ ok: false, error: 'backup operation failed' }, { status: 500 });
    }
  },
};
