import type { Database } from './backupDatabase.ts';

/** Free limits, read on 2026-12-26 from the pages that `docs/production-launch-plan.md` links. */
const DAY = 'resets at 00:00 UTC';
const MB = 1024 * 1024;
export const WARN_AT = 0.7;

export interface Reading {
  name: string;
  /** `undefined`: the service did not tell. This is never shown as fine. */
  used?: number;
  limit: number;
  unit: string;
  note?: string;
}

interface CloudflareMetric extends Omit<Reading, 'used'> {
  dataset: string;
  field: string;
  kind: 'sum' | 'max';
}
// Cloudflare documents only some of these fields. Each one is asked for alone, so a name that it
// does not know leaves one line unknown and not the whole report.
const CLOUDFLARE: CloudflareMetric[] = [
  {
    name: 'Worker requests today',
    dataset: 'workersInvocationsAdaptive',
    field: 'requests',
    kind: 'sum',
    limit: 100_000,
    unit: '',
    note: DAY,
  },
  {
    name: 'Room requests today',
    dataset: 'durableObjectsInvocationsAdaptiveGroups',
    field: 'requests',
    kind: 'sum',
    limit: 100_000,
    unit: '',
    note: DAY,
  },
  {
    name: 'Room duration today',
    dataset: 'durableObjectsPeriodicGroups',
    field: 'duration',
    kind: 'sum',
    limit: 13_000,
    unit: 'GB-s',
    note: DAY,
  },
  {
    name: 'Room rows written today',
    dataset: 'durableObjectsPeriodicGroups',
    field: 'rowsWritten',
    kind: 'sum',
    limit: 100_000,
    unit: '',
    note: DAY,
  },
  {
    name: 'Room rows read today',
    dataset: 'durableObjectsPeriodicGroups',
    field: 'rowsRead',
    kind: 'sum',
    limit: 5_000_000,
    unit: '',
    note: DAY,
  },
  {
    name: 'Room storage',
    dataset: 'durableObjectsSqlStorageGroups',
    field: 'storedBytes',
    kind: 'max',
    limit: 5 * 1024 * MB,
    unit: 'bytes',
  },
];

/** Reads the whole account, because its limits are shared by staging and production. */
export async function readCloudflare(
  account: string,
  token: string,
  now = new Date(),
  fetchFn: typeof fetch = fetch
): Promise<Reading[]> {
  const today = now.toISOString().slice(0, 10);
  return Promise.all(
    CLOUDFLARE.map(async ({ dataset, field, kind, ...reading }) => {
      const filter =
        dataset === 'workersInvocationsAdaptive'
          ? `datetime_geq: "${today}T00:00:00Z"`
          : `date_geq: "${today}"`;
      const query = `query ($account: string) { viewer { accounts(filter: { accountTag: $account }) {
        rows: ${dataset}(limit: 1000, filter: { ${filter} }) { ${kind} { ${field} } } } } }`;
      try {
        const response = await fetchFn('https://api.cloudflare.com/client/v4/graphql', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ query, variables: { account } }),
          signal: AbortSignal.timeout(30_000),
        });
        const { data, errors } = (await response.json()) as any;
        const rows = data?.viewer?.accounts?.[0]?.rows;
        if (!response.ok || errors?.length || !Array.isArray(rows)) return reading;
        const values = rows.map((row: any) => row[kind]?.[field]);
        if (values.some((value) => typeof value !== 'number')) return reading;
        const used = values.reduce((a, b) => (kind === 'sum' ? a + b : Math.max(a, b)), 0);
        return { ...reading, used };
      } catch {
        return reading;
      }
    })
  );
}

export async function readSupabase(db: Database): Promise<Reading[]> {
  const { rows } = await db.query(
    `SELECT pg_database_size(current_database())::float8 AS size,
       (SELECT count(*)::int FROM auth.users
        WHERE last_sign_in_at >= date_trunc('month', now())) AS active`
  );
  return [
    { name: 'Database size', used: rows[0].size, limit: 500 * MB, unit: 'bytes' },
    { name: 'People who signed in this month', used: rows[0].active, limit: 50_000, unit: '' },
  ];
}

export async function readHealth(api: string, fetchFn: typeof fetch = fetch): Promise<string> {
  try {
    const response = await fetchFn(`${api}/health`, { signal: AbortSignal.timeout(30_000) });
    const { status } = (await response.json()) as { status?: string };
    return response.ok && status === 'ok' ? 'ok' : (status ?? `HTTP ${response.status}`);
  } catch {
    return 'no answer';
  }
}

const show = (value: number, unit: string) =>
  unit === 'bytes'
    ? `${(value / MB).toFixed(1)} MB`
    : `${Math.round(value).toLocaleString('en-US')} ${unit}`.trim();

/** One line for each reading, and what needs attention. It changes nothing and buys nothing. */
export function reportUsage(readings: Reading[]): { lines: string[]; problems: string[] } {
  const problems: string[] = [];
  const lines = readings.map(({ name, used, limit, unit, note }) => {
    const end = `of ${show(limit, unit)}${note ? `, ${note}` : ''}`;
    if (used === undefined) {
      problems.push(`${name}: unknown. Look at it in the dashboard`);
      return `??  ${name}: unknown ${end}`;
    }
    const share = used / limit;
    const text = `${name}: ${show(used, unit)} ${end} (${Math.round(share * 100)} %)`;
    if (share < WARN_AT) return `ok  ${text}`;
    problems.push(text);
    return `!!  ${text}`;
  });
  return { lines, problems };
}
