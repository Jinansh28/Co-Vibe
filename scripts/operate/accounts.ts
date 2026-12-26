import { randomBytes } from 'node:crypto';
import { GuardError, mismatch } from '../lib/guard.ts';

export interface AuthProject {
  supabase: string;
  secretKey: string;
  /** The address of the site, where a person sets the password. */
  site: string;
  fetch?: typeof fetch;
}

function checkEmail(value: string): string {
  const email = value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw mismatch('This is not an e-mail address');
  return email;
}

async function post(project: AuthProject, path: string, body: unknown) {
  const response = await (project.fetch ?? fetch)(project.supabase + path, {
    method: 'POST',
    // A new secret key is not a JWT, so it must not be sent as a bearer token.
    headers: { apikey: project.secretKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const answer = (await response.json().catch(() => ({}))) as Record<string, any>;
  return { ok: response.ok, status: response.status, answer };
}

/**
 * A link that opens the page for a new password. Nothing is sent. It works once, and whoever has
 * it can take over the account, so it goes only to its person.
 */
export async function passwordLink(project: AuthProject, address: string): Promise<string> {
  const email = checkEmail(address);
  const page = `${project.site}/reset-password`;
  const { ok, status, answer } = await post(project, '/auth/v1/admin/generate_link', {
    type: 'recovery',
    email,
    redirect_to: page,
  });
  if (status === 404) throw mismatch('No account has this address');
  if (!ok) throw new GuardError('failed', `Creating the link returned HTTP ${status}`);
  const link = new URL(String(answer.action_link ?? answer.properties?.action_link));
  // Supabase uses its default page if the address is not on its list of allowed ones.
  if (link.origin !== project.supabase || link.searchParams.get('redirect_to') !== page)
    throw mismatch(`Supabase does not allow ${page} as a redirect address`);
  return link.href;
}

/** Creates an account with a password that nobody knows. The person sets one with the link. */
export async function createAccount(project: AuthProject, address: string): Promise<void> {
  const { ok, status, answer } = await post(project, '/auth/v1/admin/users', {
    email: checkEmail(address),
    password: randomBytes(32).toString('base64url'),
    email_confirm: true,
  });
  if (answer.error_code === 'email_exists')
    throw mismatch('This address has an account already. Use account:link for a new password');
  if (!ok) throw new GuardError('failed', `Creating the account returned HTTP ${status}`);
}
