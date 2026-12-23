import app, { WorkspaceRoom as Room } from '../../../apps/api/src/index.js';

/** How often each object was created in this process. It hibernates and starts again. */
const starts = new Map<string, number>();

/**
 * The real Worker and its objects. The local Workers engine does not enforce Cloudflare's hosted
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
    const id = ctx.id.toString();
    starts.set(id, (starts.get(id) ?? 0) + 1);
  }

  /** The Worker never forwards these paths. Only a test can reach them. */
  async fetch(request: Request): Promise<Response> {
    const { hostname, pathname } = new URL(request.url);
    if (hostname !== 'simulate') return super.fetch(request);
    if (pathname === '/crash') this.ctx.abort('Simulated crash');
    return Response.json({ starts: starts.get(this.ctx.id.toString()) });
  }
}

export default app;
