import { describe, it, expect } from 'vitest';
import { WorkspaceRoomHarness } from './doHarness.js';

const DEFAULT_SOAK_MS = 400;
const SOAK_DURATION_MS = Math.max(0, Number(process.env.SOAK_DURATION_MS ?? DEFAULT_SOAK_MS));
const MIN_SMOKE_CYCLES = Number(process.env.SOAK_MIN_CYCLES ?? 20);
const DO_MEMORY_BUDGET_BYTES = 128 * 1024 * 1024;
const SOAK_TEST_TIMEOUT_MS = SOAK_DURATION_MS + 30000;

describe('WorkspaceRoom Durable Object Memory & Connection Stability Soak', () => {
  it(
    'maintains bounded heap/Y.Doc size and cleans up all WebSockets across edit/connect/disconnect cycles',
    async () => {
      const harness = new WorkspaceRoomHarness();
      const startTime = Date.now();
      const initialHeap = process.memoryUsage().heapUsed;
      let peakHeapDelta = 0;
      let cycleCount = 0;

      while (cycleCount < MIN_SMOKE_CYCLES || Date.now() - startTime < SOAK_DURATION_MS) {
        cycleCount++;
        const clientA = await harness.connectClient(`soak-a-${cycleCount}`);
        const clientB = await harness.connectClient(`soak-b-${cycleCount}`);

        await Promise.all([clientA.waitForSync(), clientB.waitForSync()]);

        const textA = clientA.doc.getText('src/soak.ts');
        const textB = clientB.doc.getText('src/soak.ts');

        // Keep file content realistic by overwriting previous cycle's buffer periodically
        if (textA.length > 2048) {
          textA.delete(0, textA.length);
        }
        textA.insert(0, `// cycle ${cycleCount} A\n`);
        textB.insert(textB.length, `export const v${cycleCount} = ${cycleCount};\n`);

        // Wait for both clients to converge on the cycle's concurrent edits
        const convergeDeadline = Date.now() + 1000;
        while (textA.toString() !== textB.toString() && Date.now() < convergeDeadline) {
          await new Promise((r) => setTimeout(r, 5));
        }

        expect(textA.toString()).toBe(textB.toString());
        expect(harness.sockets.size).toBe(2);

        clientA.disconnect();
        clientB.disconnect();
        expect(harness.sockets.size).toBe(0);

        if (cycleCount % 10 === 0) {
          if (typeof globalThis.gc === 'function') {
            globalThis.gc();
          }
          const delta = process.memoryUsage().heapUsed - initialHeap;
          if (delta > peakHeapDelta) {
            peakHeapDelta = delta;
          }
        }
      }

      const persistedBytes = harness.getPersistedByteLength();
      console.info(
        `[DO Soak] durationMs=${Date.now() - startTime} targetMs=${SOAK_DURATION_MS} cycles=${cycleCount} persistedBytes=${persistedBytes} peakHeapDeltaMB=${(peakHeapDelta / (1024 * 1024)).toFixed(2)}`
      );

      expect(harness.sockets.size).toBe(0);
      expect(persistedBytes).toBeGreaterThan(0);
      expect(persistedBytes).toBeLessThan(1024 * 1024);
      expect(peakHeapDelta).toBeLessThan(DO_MEMORY_BUDGET_BYTES);
    },
    SOAK_TEST_TIMEOUT_MS
  );
});
