import { describe, it, expect, vi } from 'vitest';
import * as Y from 'yjs';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { YjsMonacoAdapter } from '../src/YjsMonacoBinding.js';
import type { editor } from 'monaco-editor';

const binding = vi.hoisted(() => ({ destroy: vi.fn() }));
vi.mock('y-monaco', () => ({
  MonacoBinding: class {
    destroy = binding.destroy;
  },
}));
describe('managed Monaco awareness', () => {
  it('positions and updates remote cursors, selects ranges, and disposes on removal and tab switch', () => {
    vi.useFakeTimers();
    vi.stubGlobal('document', {
      createElement: () => ({ textContent: '', className: '', dataset: {} }),
    });
    const doc = new Y.Doc(),
      peerDoc = new Y.Doc();
    const text = doc.getText('src/a.ts');
    text.insert(0, 'const hello = 1;');
    const other = doc.getText('src/b.ts');
    other.insert(0, 'unrelated');
    Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(doc));
    const awareness = new Awareness(doc),
      peer = new Awareness(peerDoc);
    const decorations = { set: vi.fn(), clear: vi.fn() };
    const cursor = { dispose: vi.fn() };
    const model = {
      isDisposed: () => false,
      getValue: () => text.toString(),
      setValue: vi.fn(),
      getEOL: () => '\n',
      getEndOfLineSequence: () => 0,
      getPositionAt: (n: number) => ({ lineNumber: 1, column: n + 1 }),
      getOffsetAt: (p: { column: number }) => p.column - 1,
    };
    const e = {
      getModel: () => model,
      getSelection: () => ({
        getSelectionStart: () => ({ column: 1 }),
        getPosition: () => ({ column: 1 }),
      }),
      onDidChangeCursorSelection: () => cursor,
      createDecorationsCollection: () => decorations,
      addContentWidget: vi.fn(),
      layoutContentWidget: vi.fn(),
      removeContentWidget: vi.fn(),
    };
    const adapter = new YjsMonacoAdapter(
      text,
      e as unknown as editor.IStandaloneCodeEditor,
      awareness,
      'src/a.ts'
    );
    try {
      adapter.bind();
      expect(awareness.getLocalState()?.activeFile).toBe('src/a.ts');
      function move(path: string, start: number, end: number) {
        const t = peerDoc.getText(path);
        peer.setLocalState({
          user: { name: 'Grace', userId: 'grace' },
          activeFile: path,
          selection: {
            anchor: Y.createRelativePositionFromTypeIndex(t, start),
            head: Y.createRelativePositionFromTypeIndex(t, end),
          },
        });
        applyAwarenessUpdate(awareness, encodeAwarenessUpdate(peer, [peerDoc.clientID]), 'test');
      }
      move('src/a.ts', 1, 5);
      expect(decorations.set).toHaveBeenLastCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            range: { startLineNumber: 1, startColumn: 2, endLineNumber: 1, endColumn: 6 },
            options: expect.objectContaining({
              className: expect.stringContaining('cv-remote-selection'),
            }),
          }),
        ])
      );
      const widget = e.addContentWidget.mock.calls[0][0] as editor.IContentWidget;
      expect(widget.getDomNode().textContent).toBe('Grace');
      expect(widget.getDomNode().dataset.active).toBe('true');
      vi.advanceTimersByTime(5000);
      expect(widget.getDomNode().dataset.active).toBe('false');
      expect(widget.getPosition()?.position).toEqual({ lineNumber: 1, column: 6 });
      move('src/a.ts', 2, 7);
      expect(e.layoutContentWidget).toHaveBeenCalledWith(widget);
      expect(widget.getDomNode().dataset.active).toBe('true');
      move('src/b.ts', 1, 2);
      expect(e.removeContentWidget).toHaveBeenCalledWith(widget);
      expect(decorations.set).toHaveBeenLastCalledWith([]);
      move('src/a.ts', 2, 3);
      const peerMeta = awareness.meta.get(peerDoc.clientID)!;
      peerMeta.lastUpdated -= 31000;
      vi.advanceTimersByTime(3000);
      expect(decorations.set).toHaveBeenLastCalledWith([]);
      adapter.destroy();
      expect(cursor.dispose).toHaveBeenCalledTimes(1);
      expect(decorations.clear).toHaveBeenCalledTimes(1);
      expect(awareness.getLocalState()?.activeFile).toBeNull();
      expect(binding.destroy).toHaveBeenCalledTimes(1);
    } finally {
      adapter.destroy();
      peer.destroy();
      awareness.destroy();
      peerDoc.destroy();
      doc.destroy();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
  it('applies viewer updates without writing to Yjs and preserves the relative selection', () => {
    const doc = new Y.Doc();
    const text = doc.getText('src/read.ts');
    text.insert(0, 'abc');
    const awareness = new Awareness(doc);
    let value = '';
    let column = 2;
    const model = {
      isDisposed: () => false,
      getValue: () => value,
      setValue: (next: string) => {
        value = next;
      },
      getPositionAt: (index: number) => ({ lineNumber: 1, column: index + 1 }),
      getOffsetAt: (position: { column: number }) => position.column - 1,
      applyEdits: (
        edits: { range: { startColumn: number; endColumn: number }; text: string }[]
      ) => {
        for (const edit of edits)
          value =
            value.slice(0, edit.range.startColumn - 1) +
            edit.text +
            value.slice(edit.range.endColumn - 1);
      },
    };
    const editorInstance = {
      getModel: () => model,
      getSelection: () => ({
        getSelectionStart: () => ({ column }),
        getPosition: () => ({ column }),
      }),
      setSelection: vi.fn((selection: { positionColumn: number }) => {
        column = selection.positionColumn;
      }),
      createDecorationsCollection: () => ({ set: vi.fn(), clear: vi.fn() }),
      onDidChangeCursorSelection: () => ({ dispose: vi.fn() }),
    };
    const adapter = new YjsMonacoAdapter(
      text,
      editorInstance as unknown as editor.IStandaloneCodeEditor,
      awareness,
      'src/read.ts',
      true
    );
    try {
      adapter.bind();
      expect(value).toBe('abc');
      text.insert(0, 'X');
      expect(value).toBe('Xabc');
      expect(editorInstance.setSelection).toHaveBeenLastCalledWith(
        expect.objectContaining({ positionColumn: 3, selectionStartColumn: 3 })
      );
      value = 'local model change';
      expect(text.toString()).toBe('Xabc');
    } finally {
      adapter.destroy();
      awareness.destroy();
      doc.destroy();
    }
  });
});
