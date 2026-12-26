import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startLocalWorker, type LocalWorker } from './localWorker.ts';

vi.setConfig({ testTimeout: 45_000, hookTimeout: 45_000 });

describe('SIMULATED: a restarted Worker', () => {
  let worker: LocalWorker;
  beforeAll(async () => {
    worker = await startLocalWorker();
  });
  afterAll(() => worker?.stop());

  it('keeps its address, even if another program wants the port', async () => {
    const { api } = worker.target;
    const port = Number(new URL(api).port);
    let restarting = true;
    let taken: net.Server | undefined;
    const take = async () => {
      while (restarting && !taken) {
        const server = net.createServer();
        await new Promise<void>((resolve) => {
          server.once('error', () => setTimeout(resolve, 1));
          server.listen(port, '127.0.0.1', () => {
            taken = server;
            resolve();
          });
        });
      }
    };
    const other = take();
    try {
      await worker.restart();
    } finally {
      restarting = false;
      await other;
      taken?.close();
    }
    expect(taken).toBeUndefined();
    expect(worker.target.api).toBe(api);
    expect((await fetch(`${api}/api/v1/projects`)).status).toBe(401);
  });
});
