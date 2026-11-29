import { describe, it, expect, vi } from 'vitest';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';

vi.mock('y-monaco', () => ({
  MonacoBinding: class {
    destroy() {}
  },
}));

import { AwarenessManager, YjsMonacoAdapter } from '../src/index.js';

describe('AwarenessManager & Barrel Exports', () => {
  it('exports AwarenessManager and YjsMonacoAdapter from package index', () => {
    expect(AwarenessManager).toBeDefined();
    expect(YjsMonacoAdapter).toBeDefined();
  });

  it('sets, reads, and exposes underlying Yjs Awareness state', () => {
    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    const manager = new AwarenessManager(awareness);

    expect(manager.getLocalState()).toBeUndefined();

    const userState = { name: 'Alice', color: '#6366f1' };
    manager.setLocalState(userState);

    expect(manager.getLocalState()).toEqual(userState);
    expect(manager.getAwareness()).toBe(awareness);

    awareness.destroy();
    doc.destroy();
  });
});
