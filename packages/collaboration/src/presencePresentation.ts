// Stable finite palette classes keep untrusted awareness values out of CSS.
export function presenceName(value: string) {
  const name = value
    .trim()
    .split('')
    .filter((character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127)
    .join('')
    .slice(0, 64);
  return (name.includes('@') ? name.split('@')[0] : name) || 'Collaborator';
}
export function presenceColorIndex(identity: string) {
  let hash = 0;
  for (const character of identity) hash = (Math.imul(hash, 31) + character.charCodeAt(0)) >>> 0;
  return hash % 8;
}

/** Assign each visible participant a distinct palette color when slots are available. */
export function presenceColors(
  states: Map<number, unknown>,
  local?: { clientId: number; user: { name: string; userId?: string } }
) {
  const identities = new Map<number, string>();
  for (const [clientId, raw] of states) {
    if (!raw || typeof raw !== 'object') continue;
    const user = (raw as { user?: { name?: unknown; userId?: unknown } }).user;
    if (typeof user?.name !== 'string' || !user.name.trim()) continue;
    identities.set(
      clientId,
      typeof user.userId === 'string' && user.userId.length > 0 && user.userId.length <= 128
        ? 'user:' + user.userId
        : 'client:' + clientId
    );
  }
  if (local)
    identities.set(
      local.clientId,
      local.user.userId ? 'user:' + local.user.userId : 'client:' + local.clientId
    );
  const used = new Set<number>();
  const assigned = new Map<string, number>();
  for (const identity of [...new Set(identities.values())].sort()) {
    let index = presenceColorIndex(identity);
    while (used.size < 8 && used.has(index)) index = (index + 1) % 8;
    used.add(index);
    assigned.set(identity, index);
  }
  return new Map([...identities].map(([id, identity]) => [id, assigned.get(identity)!]));
}
