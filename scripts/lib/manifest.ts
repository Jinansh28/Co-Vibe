import fs from 'node:fs';
import path from 'node:path';
import { missing, mismatch, rootDir, sha256 } from './guard.ts';

export const MANIFEST_PATH = path.join(rootDir, 'config/staging.manifest.json');

export interface StagingManifest {
  schemaVersion: 1;
  environment: 'staging';
  supabase: { projectRef: string; url: string; region: string; poolerHost: string };
  cloudflare: {
    accountId: string;
    workerName: string;
    workerUrl: string;
    pagesProject: string;
    pagesBranch: string;
    durableObjects: Array<{ binding: string; class: string; storage: string }>;
    migrationTags: string[];
  };
  web: { origin: string; allowedOrigins: string[] };
  runtime: { endpoint: string };
  testIdentities: { prefix: string; domain: string };
}

/** Every value a command may rely on. An unknown or absent key is an error, not a default. */
const SHAPE = {
  '': [
    'schemaVersion',
    'environment',
    'supabase',
    'cloudflare',
    'web',
    'runtime',
    'testIdentities',
  ],
  supabase: ['projectRef', 'url', 'region', 'poolerHost'],
  cloudflare: [
    'accountId',
    'workerName',
    'workerUrl',
    'pagesProject',
    'pagesBranch',
    'durableObjects',
    'migrationTags',
  ],
  web: ['origin', 'allowedOrigins'],
  runtime: ['endpoint'],
  testIdentities: ['prefix', 'domain'],
};

function isHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value;
  } catch {
    return false;
  }
}

/** Checks a parsed manifest. Values that do not exist yet are reported together. */
export function parseManifest(input: unknown): StagingManifest {
  const at = (group: string) => (group ? (input as any)?.[group] : input) as any;
  const unset: string[] = [];
  for (const [group, keys] of Object.entries(SHAPE)) {
    const value = at(group);
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw mismatch(`Staging manifest: ${group || 'document'} is not an object`);
    }
    const unknown = Object.keys(value).filter((key) => !keys.includes(key));
    if (unknown.length) throw mismatch(`Staging manifest: unknown key ${unknown.join(', ')}`);
    for (const key of keys) {
      const item = value[key];
      if (item === null || item === undefined || item === '' || item?.length === 0) {
        unset.push(group ? `${group}.${key}` : key);
      }
    }
  }
  const manifest = input as StagingManifest;
  if (manifest.schemaVersion !== 1) throw mismatch('Staging manifest: unsupported schemaVersion');
  if (manifest.environment !== 'staging') {
    throw mismatch('Staging manifest: environment must be "staging"');
  }
  if (unset.length) {
    throw missing(`The staging manifest is incomplete. Not set: ${unset.join(', ')}`);
  }

  const { supabase, cloudflare, web, runtime, testIdentities } = manifest;
  const rules: Array<[boolean, string]> = [
    [/^[a-z]{20}$/.test(supabase.projectRef), 'supabase.projectRef is not a project reference'],
    [
      supabase.url === `https://${supabase.projectRef}.supabase.co`,
      'supabase.url does not belong to supabase.projectRef',
    ],
    [supabase.region === 'ap-south-1', 'supabase.region must be ap-south-1'],
    [
      /^aws-\d+-ap-south-1\.pooler\.supabase\.com$/.test(supabase.poolerHost),
      'supabase.poolerHost is not a session pooler in ap-south-1',
    ],
    [/^[0-9a-f]{32}$/.test(cloudflare.accountId), 'cloudflare.accountId is not an account ID'],
    [/^[a-z0-9-]+-staging$/.test(cloudflare.workerName), 'workerName must end in -staging'],
    [/^[a-z0-9-]+-staging$/.test(cloudflare.pagesProject), 'pagesProject must end in -staging'],
    [/^[\w-]+$/.test(cloudflare.pagesBranch), 'cloudflare.pagesBranch is not a branch name'],
    [
      isHttpsOrigin(cloudflare.workerUrl) &&
        new URL(cloudflare.workerUrl).hostname.startsWith(`${cloudflare.workerName}.`) &&
        cloudflare.workerUrl.endsWith('.workers.dev'),
      'cloudflare.workerUrl does not belong to the staging Worker',
    ],
    [
      Array.isArray(cloudflare.durableObjects) &&
        cloudflare.durableObjects.every((item) => item?.storage === 'sqlite'),
      'every staging Durable Object must use sqlite storage',
    ],
    [
      Array.isArray(cloudflare.migrationTags) &&
        new Set(cloudflare.migrationTags).size === cloudflare.migrationTags.length &&
        cloudflare.migrationTags.every((tag) => /^staging-v\d+$/.test(tag)),
      'migration tags must be unique and look like staging-v1',
    ],
    [isHttpsOrigin(web.origin), 'web.origin must be an https origin without a path'],
    [
      Array.isArray(web.allowedOrigins) &&
        web.allowedOrigins.length === 1 &&
        web.allowedOrigins[0] === web.origin,
      'web.allowedOrigins must contain web.origin only',
    ],
    [
      /^http:\/\/127\.0\.0\.1:\d{4,5}$/.test(runtime.endpoint) &&
        !runtime.endpoint.endsWith(':7890'),
      'runtime.endpoint must be a loopback address on a port other than 7890',
    ],
    [/^[a-z-]*staging-$/.test(testIdentities.prefix), 'testIdentities.prefix must end in staging-'],
    [testIdentities.domain === 'example.invalid', 'testIdentities.domain must be example.invalid'],
  ];
  const failed = rules.filter(([ok]) => !ok).map(([, message]) => message);
  if (failed.length) throw mismatch(`Staging manifest: ${failed.join('; ')}`);
  return manifest;
}

/** Commands take no path or override. Tests pass their own file. */
export function loadManifest(file = MANIFEST_PATH): StagingManifest {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw missing('The staging manifest is missing');
  }
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    throw mismatch('The staging manifest is not valid JSON');
  }
  return parseManifest(input);
}

export function manifestChecksum(manifest: StagingManifest): string {
  return sha256(JSON.stringify(manifest));
}
