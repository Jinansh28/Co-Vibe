import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { GuardError, mismatch, missing } from '../lib/guard.ts';
import type { SavedDatabase } from './backupDatabase.ts';
import type { SavedDocument } from './backupDocuments.ts';

export interface Backup {
  createdAt: string;
  environment: string;
  project: string;
  commit: string;
  database: SavedDatabase;
  documents: Record<string, SavedDocument>;
  /** Workspaces whose document could not be read. */
  unread: string[];
}

export const KEEP = 14;
const MAGIC = Buffer.from('COVIBE-BACKUP-1\n');
const SALT = 16;
const IV = 12;
const TAG = 16;

function deriveKey(passphrase: string, salt: Buffer): Buffer {
  if (passphrase.length < 16) throw mismatch('The backup passphrase needs at least 16 characters');
  return scryptSync(passphrase, salt, 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 2 ** 28 });
}

export function encryptBackup(backup: Backup, passphrase: string): Buffer {
  const salt = randomBytes(SALT);
  const iv = randomBytes(IV);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(passphrase, salt), iv).setAAD(MAGIC);
  const content = Buffer.concat([cipher.update(gzipSync(JSON.stringify(backup))), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), content]);
}

export function decryptBackup(file: Buffer, passphrase: string): Backup {
  if (!file.subarray(0, MAGIC.length).equals(MAGIC)) throw mismatch('This is not a backup file');
  let at = MAGIC.length;
  const take = (length: number) => file.subarray(at, (at += length));
  const [salt, iv, tag] = [take(SALT), take(IV), take(TAG)];
  const key = deriveKey(passphrase, salt);
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG });
  decipher.setAAD(MAGIC).setAuthTag(tag);
  let content: Buffer;
  try {
    content = Buffer.concat([decipher.update(file.subarray(at)), decipher.final()]);
  } catch {
    throw mismatch('The passphrase is wrong, or the backup file is damaged');
  }
  return JSON.parse(gunzipSync(content).toString());
}

const namePattern = (environment: string) =>
  new RegExp(`^covibe-${environment}-\\d{8}T\\d{6}Z\\.backup$`);

/** Complete backups of this environment, newest first. */
export function listBackups(dir: string, environment: string): string[] {
  const pattern = namePattern(environment);
  return fs
    .readdirSync(dir)
    .filter((name) => pattern.test(name))
    .sort()
    .reverse();
}

/** Writes the same file into every folder and reads it back. A folder is never created here. */
export function writeBackup(dirs: string[], backup: Backup, passphrase: string): string {
  for (const dir of dirs)
    if (!fs.existsSync(dir)) throw missing(`The backup folder does not exist: ${dir}`);
  const stamp = backup.createdAt.replace(/[-:]|\.\d+/g, '');
  // An incomplete backup has another name, so it never counts as the newest good one.
  const ending = backup.unread.length ? '.incomplete-backup' : '.backup';
  const name = `covibe-${backup.environment}-${stamp}${ending}`;
  const content = encryptBackup(backup, passphrase);
  if (JSON.stringify(decryptBackup(content, passphrase)) !== JSON.stringify(backup))
    throw new GuardError('failed', 'The backup could not be opened again');
  for (const dir of dirs) {
    const file = path.join(dir, name);
    fs.writeFileSync(`${file}.partial`, content, { flag: 'wx', mode: 0o600 });
    fs.renameSync(`${file}.partial`, file);
    if (!fs.readFileSync(file).equals(content))
      throw new GuardError('failed', 'The backup file could not be read back');
  }
  return name;
}

/** Deletes complete backups of this environment beyond the newest ones, and no other file. */
export function removeOldBackups(dir: string, environment: string, keep = KEEP): string[] {
  const old = listBackups(dir, environment).slice(keep);
  for (const name of old) fs.unlinkSync(path.join(dir, name));
  return old;
}
