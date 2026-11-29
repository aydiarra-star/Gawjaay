import { spawn, execFile } from 'node:child_process';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { Router, type Request, type Response } from 'express';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';
import { asyncHandler } from '../lib/asyncHandler.js';
import { verifyGitHubActionsOidc } from '../lib/github-oidc.js';

const router = Router();
const execFileAsync = promisify(execFile);
const MAX_ARCHIVE_BYTES = 1_200 * 1024 * 1024;
const EXPECTED_ARCHIVE_ENTRIES = ['dump.enc', 'iv.hex', 'key.enc', 'tag.bin'];

async function authorizeWorkflow(req: Request, res: Response): Promise<boolean> {
  const match = /^Bearer\s+([A-Za-z0-9._-]+)$/i.exec(req.header('authorization') ?? '');
  const claims = match ? await verifyGitHubActionsOidc(match[1]) : null;
  if (!claims) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Workflow de sauvegarde non autorisé.' } });
    return false;
  }
  return true;
}

/**
 * Exporte un dump PostgreSQL custom via l'URL directe (non poolée).
 * L'appelant GitHub Actions chiffre le flux avant de le conserver.
 */
router.post('/export', asyncHandler(async (req, res) => {
  if (!(await authorizeWorkflow(req, res))) return;
  if (!env.DATABASE_URL_UNPOOLED) {
    res.status(503).json({ error: { code: 'BACKUP_NOT_CONFIGURED', message: 'Connexion directe de sauvegarde indisponible.' } });
    return;
  }

  const dump = spawn('pg_dump', [
    '--format=custom',
    '--no-owner',
    '--no-acl',
    env.DATABASE_URL_UNPOOLED,
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  dump.stderr.on('data', () => {
    // Ne jamais écrire de détails PostgreSQL ou de chaîne de connexion dans les logs.
  });

  res.status(200).set({
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': `attachment; filename="gawjaay-${new Date().toISOString().replace(/[:.]/g, '-')}.dump"`,
    'Cache-Control': 'no-store',
  });

  let settled = false;
  dump.stdout.pipe(res, { end: false });
  dump.on('error', () => {
    if (settled) return;
    settled = true;
    if (!res.headersSent) res.status(503).json({ error: { code: 'BACKUP_FAILED', message: 'Export PostgreSQL indisponible.' } });
    else res.destroy();
  });
  dump.on('close', (code) => {
    if (settled) return;
    settled = true;
    if (code === 0) res.end();
    else if (!res.headersSent) res.status(503).json({ error: { code: 'BACKUP_FAILED', message: 'Export PostgreSQL indisponible.' } });
    else res.destroy();
  });
  res.on('close', () => {
    if (!res.writableEnded) dump.kill('SIGTERM');
  });
}));

/**
 * Déchiffre un artefact RSA-OAEP + AES-256-CBC/HMAC envoyé par le workflow
 * pour un test de restauration sur un PostgreSQL temporaire GitHub Actions.
 */
router.post('/decrypt', asyncHandler(async (req, res) => {
  if (!(await authorizeWorkflow(req, res))) return;
  if (!env.BACKUP_RSA_PRIVATE_KEY) {
    res.status(503).json({ error: { code: 'BACKUP_NOT_CONFIGURED', message: 'Clé de restauration non configurée.' } });
    return;
  }

  const contentLength = Number(req.header('content-length') ?? 0);
  if (contentLength > MAX_ARCHIVE_BYTES) {
    res.status(413).json({ error: { code: 'BACKUP_TOO_LARGE', message: 'Archive de sauvegarde trop volumineuse.' } });
    return;
  }

  const tempDir = await mkdtemp(join(tmpdir(), 'gawjaay-backup-'));
  let streaming = false;
  try {
    const archivePath = join(tempDir, 'backup.tar.gz');
    await pipeline(req, createWriteStream(archivePath, { mode: 0o600 }));
    const archiveStat = await stat(archivePath);
    if (archiveStat.size === 0 || archiveStat.size > MAX_ARCHIVE_BYTES) {
      throw AppError.badRequest('Archive de sauvegarde invalide.');
    }

    const listing = await execFileAsync('tar', ['-tzf', archivePath], { maxBuffer: 10_000 });
    const entries = listing.stdout.trim().split('\n').filter(Boolean).sort();
    if (entries.length !== EXPECTED_ARCHIVE_ENTRIES.length ||
        entries.some((entry, index) => entry !== EXPECTED_ARCHIVE_ENTRIES[index])) {
      throw AppError.badRequest('Contenu de sauvegarde invalide.');
    }

    await execFileAsync('tar', [
      '-xzf', archivePath, '-C', tempDir, '--no-same-owner', '--no-same-permissions',
    ], { maxBuffer: 10_000 });

    const keyEncryptedPath = join(tempDir, 'key.enc');
    const ivPath = join(tempDir, 'iv.hex');
    const tagPath = join(tempDir, 'tag.bin');
    const cipherPath = join(tempDir, 'dump.enc');
    const privateKeyPath = join(tempDir, 'private.pem');
    const aesKeyPath = join(tempDir, 'aes.key');
    const dumpPath = join(tempDir, 'restored.dump');

    const [keyStat, tag, ivHex] = await Promise.all([
      stat(keyEncryptedPath),
      readFile(tagPath),
      readFile(ivPath, 'utf8'),
    ]);
    if (keyStat.size !== 384 || tag.length !== 32 || !/^[0-9a-f]{32}\n?$/i.test(ivHex)) {
      throw AppError.badRequest('Métadonnées de sauvegarde invalides.');
    }

    await writeFile(privateKeyPath, env.BACKUP_RSA_PRIVATE_KEY, { mode: 0o600 });
    await execFileAsync('openssl', [
      'pkeyutl', '-decrypt', '-inkey', privateKeyPath, '-in', keyEncryptedPath, '-out', aesKeyPath,
      '-pkeyopt', 'rsa_padding_mode:oaep', '-pkeyopt', 'rsa_oaep_md:sha256', '-pkeyopt', 'rsa_mgf1_md:sha256',
    ], { timeout: 30_000 });

    const keyMaterial = await readFile(aesKeyPath);
    if (keyMaterial.length !== 64) throw AppError.badRequest('Clé de sauvegarde invalide.');
    const aesKey = keyMaterial.subarray(0, 32);
    const macKey = keyMaterial.subarray(32, 64);

    const hmac = createHmac('sha256', macKey);
    for await (const chunk of createReadStream(cipherPath)) hmac.update(chunk);
    const actualTag = hmac.digest();
    if (!timingSafeEqual(actualTag, tag)) {
      throw AppError.badRequest('Intégrité de la sauvegarde invalide.');
    }

    await execFileAsync('openssl', [
      'enc', '-d', '-aes-256-cbc',
      '-K', aesKey.toString('hex'),
      '-iv', ivHex.trim(),
      '-in', cipherPath,
      '-out', dumpPath,
    ], { timeout: 120_000 });

    const dumpStat = await stat(dumpPath);
    if (dumpStat.size === 0 || dumpStat.size > MAX_ARCHIVE_BYTES) {
      throw AppError.badRequest('Dump PostgreSQL invalide.');
    }

    res.status(200).set({
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="gawjaay-restore.dump"',
      'Cache-Control': 'no-store',
    });
    streaming = true;
    const cleanup = () => { void rm(tempDir, { recursive: true, force: true }); };
    res.once('close', cleanup);
    res.once('finish', cleanup);
    createReadStream(dumpPath)
      .on('error', () => res.destroy())
      .pipe(res);
  } catch (error) {
    if (!streaming) await rm(tempDir, { recursive: true, force: true });
    throw error;
  }
}));

export default router;
