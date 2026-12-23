import app, { WorkspaceRoom as Room } from '../../../apps/api/src/index.js';

/**
 * The real Worker and room. The local Workers engine does not enforce Cloudflare's hosted
 * value limits, so the test can state one here. It is applied where the room saves.
 */
export class WorkspaceRoom extends Room {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    const limit = Number((env as { SIMULATED_VALUE_LIMIT?: string }).SIMULATED_VALUE_LIMIT);
    if (limit) {
      const put = ctx.storage.put.bind(ctx.storage) as (key: string, value: any) => Promise<void>;
      ctx.storage.put = (async (key: string, value: any) => {
        if (value?.byteLength > limit)
          throw new RangeError(`Values cannot be larger than ${limit} bytes.`);
        return put(key, value);
      }) as typeof ctx.storage.put;
    }
    super(ctx, env);
  }
}

export default app;
