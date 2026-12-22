const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value);
}

/** The canonical (lowercase) workspace ID, or null unless the value is already an exact UUID. */
export function canonicalWorkspaceId(value: unknown): string | null {
  return isValidUuid(value) ? value.toLowerCase() : null;
}

/**
 * Normalizes a workspace reference before it is used as a key. Anything that is not an
 * exact UUID is returned unchanged, so malformed input still fails validation and
 * daemon-local names keep their spelling.
 */
export function normalizeWorkspaceId(value: string): string {
  return canonicalWorkspaceId(value) ?? value;
}
