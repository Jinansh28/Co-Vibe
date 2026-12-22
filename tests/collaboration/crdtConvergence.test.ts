import { describe, it, expect } from 'vitest';
import { WorkspaceRoomHarness } from './doHarness.js';

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

describe('CRDT Multi-Client Convergence SLA (< 300ms p95)', () => {
  it('converges 5 concurrent clients editing through WorkspaceRoom under < 300ms p95 latency', async () => {
    const numClients = 5;
    const editsPerClient = 15;
    const networkDelayMs = Number(process.env.CRDT_NETWORK_DELAY_MS ?? 0);
    const jitterMs = Number(process.env.CRDT_JITTER_MS ?? 0);
    const authorizationDelayMs = Number(process.env.CRDT_AUTH_DELAY_MS ?? 0);
    const harness = new WorkspaceRoomHarness({ networkDelayMs, jitterMs, authorizationDelayMs });

    const clients = await Promise.all(
      Array.from({ length: numClients }, (_, idx) => harness.connectClient(`client-${idx}`))
    );

    try {
      await Promise.all(clients.map((c) => c.waitForSync()));

      const pendingMarkers = new Map<string, { sentAt: number; seenBy: Set<number> }>();
      const convergenceLatenciesMs: number[] = [];

      const recordConvergence = () => {
        const now = performance.now();
        for (let i = 0; i < clients.length; i++) {
          const text = clients[i].doc.getText('src/App.tsx').toString();
          for (const [marker, entry] of pendingMarkers.entries()) {
            if (!entry.seenBy.has(i) && text.includes(marker)) {
              entry.seenBy.add(i);
              if (entry.seenBy.size === numClients) {
                convergenceLatenciesMs.push(now - entry.sentAt);
                pendingMarkers.delete(marker);
              }
            }
          }
        }
      };

      for (const client of clients) {
        client.doc.on('update', recordConvergence);
      }

      // Issue concurrent edits across all 5 clients in staggered bursts
      const editTasks: Promise<void>[] = [];
      const staggerBaseMs = networkDelayMs > 0 ? 12 : 2;
      const clientStepMs = networkDelayMs > 0 ? 2 : 0;
      for (let seq = 0; seq < editsPerClient; seq++) {
        for (let cIdx = 0; cIdx < numClients; cIdx++) {
          editTasks.push(
            new Promise<void>((resolve) => {
              const delay = seq * staggerBaseMs + cIdx * clientStepMs;
              setTimeout(() => {
                const marker = `[c${cIdx}:${seq}]`;
                const seenBy = new Set<number>([cIdx]);
                pendingMarkers.set(marker, { sentAt: performance.now(), seenBy });
                const yText = clients[cIdx].doc.getText('src/App.tsx');
                // Concurrent edits at alternating positions (start vs end)
                const insertAt = seq % 2 === 0 ? 0 : yText.length;
                yText.insert(insertAt, marker);
                resolve();
              }, delay);
            })
          );
        }
      }

      await Promise.all(editTasks);

      // Wait for all edits across all 5 clients to converge
      const deadline = Date.now() + 5000;
      while (pendingMarkers.size > 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 15));
        recordConvergence();
      }

      expect(pendingMarkers.size).toBe(0);
      expect(convergenceLatenciesMs).toHaveLength(numClients * editsPerClient);

      const baseline = clients[0].doc.getText('src/App.tsx').toString();
      for (let i = 1; i < clients.length; i++) {
        expect(clients[i].doc.getText('src/App.tsx').toString()).toBe(baseline);
      }

      const sorted = [...convergenceLatenciesMs].sort((a, b) => a - b);
      const p50 = percentile(sorted, 50);
      const p95 = percentile(sorted, 95);
      const max = sorted[sorted.length - 1];

      console.info(
        `[CRDT Benchmark] clients=${numClients} edits=${sorted.length} membershipQueries=${harness.membershipQueries} p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms max=${max.toFixed(1)}ms`
      );

      expect(p95).toBeLessThan(300);
    } finally {
      for (const client of clients) {
        client.disconnect();
      }
    }
  });
});
