import app, { WorkspaceRoom as Room } from '../../../apps/api/src/index.js';

/** How often each object was created in this process. It hibernates and starts again. */
const starts = new Map<string, number>();
/** How often each object wrote to its storage in this process. */
const writes = new Map<string, number>();

/**
 * The real Worker and its objects. The local Workers engine does not enforce Cloudflare's hosted
 * value limits, so the test can state one here. It is applied where the room saves.
 */
export class WorkspaceRoom extends Room {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    const limit = Number((env as { SIMULATED_VALUE_LIMIT?: string }).SIMULATED_VALUE_LIMIT);
    if (limit) {
      const limited = (storage: DurableObjectTransaction | DurableObjectStorage) => {
        const put = storage.put.bind(storage) as (...args: any[]) => Promise<void>;
        return (async (entries: any, value: any) => {
          for (const entry of typeof entries === 'string' ? [value] : Object.values<any>(entries))
            if (entry?.byteLength > limit)
              throw new RangeError(`Values cannot be larger than ${limit} bytes.`);
          return typeof entries === 'string' ? put(entries, value) : put(entries);
        }) as typeof storage.put;
      };
      const transaction = ctx.storage.transaction.bind(ctx.storage);
      ctx.storage.put = limited(ctx.storage);
      ctx.storage.transaction = (work) =>
        transaction((storage) => {
          storage.put = limited(storage);
          return work(storage);
        });
    }
    const id = ctx.id.toString();
    const put = ctx.storage.put;
    ctx.storage.put = function (this: DurableObjectStorage, ...args: any[]) {
      writes.set(id, (writes.get(id) ?? 0) + 1);
      return (put as any).apply(ctx.storage, args);
    } as typeof ctx.storage.put;
    super(ctx, env);
    starts.set(id, (starts.get(id) ?? 0) + 1);
  }

  /** The Worker never forwards these paths. Only a test can reach them. */
  async fetch(request: Request): Promise<Response> {
    const { hostname, pathname } = new URL(request.url);
    if (hostname !== 'simulate') return super.fetch(request);
    if (pathname === '/crash') this.ctx.abort('Simulated crash');
    // As if the rooms of this owner had saved so much today that they save every 5 seconds.
    if (pathname === '/busy-owner')
      return super.fetch(
        new Request('https://room/internal/owner-rows', {
          method: 'POST',
          body: JSON.stringify({ need: 8000, wanted: 8000 }),
        })
      );
    const id = this.ctx.id.toString();
    return Response.json({ starts: starts.get(id), writes: writes.get(id) ?? 0 });
  }
}

export default app;
