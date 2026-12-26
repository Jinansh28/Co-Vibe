import fs from 'node:fs';
import path from 'node:path';
import { confirmTarget, missing, mismatch, rootDir, sha256, type ConfirmDeps } from './guard.ts';

export const MANIFEST_PATH = path.join(rootDir, 'config/staging.manifest.json');
export const PRODUCTION_MANIFEST_PATH = path.join(rootDir, 'config/production.manifest.json');

export interface Manifest {
  schemaVersion: 1;
  environment: 'staging' | 'production';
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
}

export interface StagingManifest extends Manifest {
  environment: 'staging';
  testIdentities: { prefix: string; domain: string };
}

export interface ProductionManifest extends Manifest {
  environment: 'production';
  /** Only a reviewed commit sets this to true. Until then, no command changes production. */
  changesApproved: boolean;
}

interface Manifests {
  staging: StagingManifest;
  production: ProductionManifest;
}

/** Every value a command may rely on. An unknown or absent key is an error, not a default. */
const SHAPE = {
  '': ['schemaVersion', 'environment', 'supabase', 'cloudflare', 'web', 'runtime'],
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
};
const SHAPES: Record<Manifest['environment'], Record<string, string[]>> = {
  staging: {
    ...SHAPE,
    '': [...SHAPE[''], 'testIdentities'],
    testIdentities: ['prefix', 'domain'],
  },
  production: { ...SHAPE, '': [...SHAPE[''], 'changesApproved'] },
};

function isHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value;
  } catch {
    return false;
  }
}

type Rules = Array<[boolean, string]>;

const stagingRules = ({ cloudflare, testIdentities }: StagingManifest): Rules => [
  [/^[a-z0-9-]+-staging$/.test(cloudflare.workerName), 'workerName must end in -staging'],
  [/^[a-z0-9-]+-staging$/.test(cloudflare.pagesProject), 'pagesProject must end in -staging'],
  [/^[a-z-]*staging-$/.test(testIdentities.prefix), 'testIdentities.prefix must end in staging-'],
  [testIdentities.domain === 'example.invalid', 'testIdentities.domain must be example.invalid'],
];

const productionRules = (manifest: ProductionManifest): Rules => [
  [
    /^[a-z0-9-]+-production$/.test(manifest.cloudflare.workerName),
    'workerName must end in -production',
  ],
  [
    /^[a-z0-9-]+$/.test(manifest.cloudflare.pagesProject) &&
      manifest.web.origin === `https://${manifest.cloudflare.pagesProject}.pages.dev`,
    'web.origin does not belong to cloudflare.pagesProject',
  ],
  [!/staging|development/.test(JSON.stringify(manifest)), 'a value names staging or development'],
  [
    !manifest.runtime.endpoint.endsWith(':7891'),
    'runtime.endpoint must not use the port of the staging runtime',
  ],
  [typeof manifest.changesApproved === 'boolean', 'changesApproved must be true or false'],
];

/** Checks a parsed manifest. Values that do not exist yet are reported together. */
export function parseManifest(input: unknown): StagingManifest;
export function parseManifest<E extends keyof Manifests>(input: unknown, name: E): Manifests[E];
export function parseManifest(input: unknown, name: Manifest['environment'] = 'staging') {
  const title = name === 'staging' ? 'Staging manifest' : 'Production manifest';
  const at = (group: string) => (group ? (input as any)?.[group] : input) as any;
  const unset: string[] = [];
  for (const [group, keys] of Object.entries(SHAPES[name])) {
    const value = at(group);
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw mismatch(`${title}: ${group || 'document'} is not an object`);
    }
    const unknown = Object.keys(value).filter((key) => !keys.includes(key));
    if (unknown.length) throw mismatch(`${title}: unknown key ${unknown.join(', ')}`);
    for (const key of keys) {
      const item = value[key];
      if (item === null || item === undefined || item === '' || item?.length === 0) {
        unset.push(group ? `${group}.${key}` : key);
      }
    }
  }
  const manifest = input as Manifest;
  if (manifest.schemaVersion !== 1) throw mismatch(`${title}: unsupported schemaVersion`);
  if (manifest.environment !== name) {
    throw mismatch(`${title}: environment must be "${name}"`);
  }
  if (unset.length) {
    throw missing(`The ${name} manifest is incomplete. Not set: ${unset.join(', ')}`);
  }

  const { supabase, cloudflare, web, runtime } = manifest;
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
    [/^[\w-]+$/.test(cloudflare.pagesBranch), 'cloudflare.pagesBranch is not a branch name'],
    [
      isHttpsOrigin(cloudflare.workerUrl) &&
        new URL(cloudflare.workerUrl).hostname.startsWith(`${cloudflare.workerName}.`) &&
        cloudflare.workerUrl.endsWith('.workers.dev'),
      'cloudflare.workerUrl does not belong to cloudflare.workerName',
    ],
    [
      Array.isArray(cloudflare.durableObjects) &&
        cloudflare.durableObjects.every((item) => item?.storage === 'sqlite'),
      'every Durable Object must use sqlite storage',
    ],
    [
      Array.isArray(cloudflare.migrationTags) &&
        new Set(cloudflare.migrationTags).size === cloudflare.migrationTags.length &&
        cloudflare.migrationTags.every((tag) => new RegExp(`^${name}-v\\d+$`).test(tag)),
      `migration tags must be unique and look like ${name}-v1`,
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
    ...(name === 'staging'
      ? stagingRules(manifest as StagingManifest)
      : productionRules(manifest as ProductionManifest)),
  ];
  const failed = rules.filter(([ok]) => !ok).map(([, message]) => message);
  if (failed.length) throw mismatch(`${title}: ${failed.join('; ')}`);
  return manifest;
}

/** Commands take no path or override. Tests pass their own file. */
export const loadManifest = (file = MANIFEST_PATH): StagingManifest =>
  parseManifest(readJson(file, 'staging'), 'staging');

export const loadProductionManifest = (file = PRODUCTION_MANIFEST_PATH): ProductionManifest =>
  parseManifest(readJson(file, 'production'), 'production');

function readJson(file: string, name: string): unknown {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw missing(`The ${name} manifest is missing`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw mismatch(`The ${name} manifest is not valid JSON`);
  }
}

/** Every change of a remote system passes here: first the reviewed permission, then the typed name. */
export async function confirmChange(
  manifest: Manifest,
  expected: string,
  deps: ConfirmDeps = {}
): Promise<void> {
  if (
    manifest.environment === 'production' &&
    (manifest as ProductionManifest).changesApproved !== true
  ) {
    throw mismatch(
      'Production is locked. A reviewed commit must set changesApproved in its manifest first'
    );
  }
  await confirmTarget(expected, deps);
}

export function manifestChecksum(manifest: Manifest): string {
  return sha256(JSON.stringify(manifest));
}
