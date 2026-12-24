/** The account that runs this runtime. Windows has no numbers for users. */
export interface HostAccount {
  platform: NodeJS.Platform;
  uid?: number;
  gid?: number;
  /** True if any real or effective user or group is root. */
  root: boolean;
}

export function currentAccount(): HostAccount {
  const [uid, gid] = [process.geteuid?.(), process.getegid?.()];
  return {
    platform: process.platform,
    uid,
    gid,
    root: [uid, gid, process.getuid?.(), process.getgid?.()].includes(0),
  };
}

/** The part of Docker's description of itself that matters here. */
interface EngineInfo {
  SecurityOptions?: string[] | null;
}

/**
 * The user for terminals and tests that a person starts, or null for the usual user of a sandbox.
 * Docker applies the rights of files only on Linux, so only there the person's own account is
 * needed to work on the project (BUG-043). Commands of the agent never use this.
 *
 * Throws if the numbers of the account would mean somebody else in the sandbox, or root.
 */
export async function projectUser(
  { platform, uid, gid, root }: HostAccount,
  engineInfo: () => Promise<EngineInfo>
): Promise<string | null> {
  if (platform !== 'linux') return null;
  if (root || uid === undefined || gid === undefined)
    throw new Error(
      'Terminals and tests do not run while the Co-Vibe runtime runs as root. Start the runtime with your own account, without sudo.'
    );
  const { SecurityOptions } = await engineInfo();
  const has = (name: string) =>
    (SecurityOptions ?? []).some((option) => option.split(',').includes(`name=${name}`));
  if (has('rootless'))
    throw new Error(
      'Terminals and tests do not support rootless Docker yet, because it changes who owns the files of your project. Start the Co-Vibe runtime with a Docker engine that is not rootless.'
    );
  if (has('userns'))
    throw new Error(
      'Terminals and tests do not support Docker with user namespaces, because it changes who owns the files of your project. Turn off "userns-remap" in the settings of the Docker engine, or use another engine.'
    );
  return `${uid}:${gid}`;
}
