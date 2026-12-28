// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import * as monaco from 'monaco-editor';
import * as Y from 'yjs';
import { unifyLineEndings } from '../../../../../packages/collaboration/src/lineEndings.js';

vi.unmock('@co-vibe/collaboration');
const { YjsMonacoAdapter } = await vi.importActual<
  typeof import('../../../../../packages/collaboration/src/YjsMonacoBinding.js')
>('../../../../../packages/collaboration/src/YjsMonacoBinding.ts');

const stop: Array<() => void> = [];
afterEach(() => stop.splice(0).forEach((end) => end()));

/** Two people with their own document. Every change reaches the other one at once. */
function pair(start: string, eols: [number, number]) {
  const docs = [new Y.Doc(), new Y.Doc()];
  docs[0].getText('a').insert(0, start);
  Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0]));
  docs.forEach((doc, i) =>
    doc.on('update', (update, origin) => {
      if (origin !== 'peer') Y.applyUpdate(docs[1 - i], update, 'peer');
    })
  );
  return docs.map((doc, i) => {
    const model = monaco.editor.createModel('', 'plaintext');
    model.setEOL(eols[i]);
    const editor = {
      getModel: () => model,
      getSelection: () => null,
      setSelection() {},
      onDidChangeCursorSelection: () => ({ dispose() {} }),
      createDecorationsCollection: () => ({ set() {}, clear() {} }),
    } as unknown as monaco.editor.IStandaloneCodeEditor;
    const awareness = {
      clientID: i,
      getStates: () => new Map(),
      getLocalState: () => null,
      setLocalStateField() {},
      on() {},
      off() {},
    };
    const binding = new YjsMonacoAdapter(doc.getText('a'), editor, awareness as never);
    binding.bind();
    stop.push(() => {
      binding.destroy();
      model.dispose();
    });
    return {
      model,
      shared: () => doc.getText('a').toString(),
      insertShared: (at: number, text: string) => doc.getText('a').insert(at, text),
      type: (line: number, column: number, text: string) =>
        model.applyEdits([{ range: new monaco.Range(line, column, line, column), text }]),
    };
  });
}
const { LF, CRLF } = monaco.editor.EndOfLineSequence;

it.each([
  ['a new file on Windows and on Linux', '', [CRLF, LF]],
  ['a file with both kinds of line endings', 'one\r\ntwo\nthree\n', [LF, CRLF]],
  ['a Windows file', 'one\r\ntwo\r\n', [LF, LF]],
] as Array<[string, string, [number, number]]>)(
  'keeps %s equal for both',
  async (_, start, eols) => {
    const [a, b] = pair(start, eols);
    const steps = [
      () => a.type(1, 1, 'first\nsecond\nthird'),
      () => b.type(3, 1, 'X'),
      () => a.type(2, 7, 'Y'),
      () => b.model.setValue(b.model.getValue() + 'end\nlast'),
      () => a.type(1, 1, '\n'),
      () => b.type(4, 2, 'Z'),
    ];
    for (const step of steps) {
      step();
      // Each key press is an event of its own in the browser.
      await Promise.resolve();
      expect(a.shared()).toBe(b.shared());
      for (const { model, shared } of [a, b]) expect(model.getValue()).toBe(shared());
    }
    const lines = a.shared().split(/\r\n|\n/);
    expect(lines.slice(0, 4)).toEqual(['', 'first', 'secondY', expect.stringMatching(/^XZ?third/)]);
  }
);

it('repairs what a page without this check inserts', async () => {
  const [a, b] = pair('', [LF, LF]);
  a.insertShared(0, 'one\r\ntwo\r\n');
  await Promise.resolve();
  a.insertShared(0, 'zero\n');
  await Promise.resolve();
  b.type(3, 4, '!');
  for (const { model, shared } of [a, b]) {
    expect(shared()).toBe('zero\none\ntwo!\n');
    expect(model.getValue()).toBe(shared());
  }
});

it('gives the same text if two people repair it at the same moment', () => {
  const docs = [new Y.Doc(), new Y.Doc()];
  docs[0].getText('a').insert(0, 'one\r\ntwo\nthree\r\n');
  Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0]));
  for (const doc of docs) unifyLineEndings(doc.getText('a'));
  Y.applyUpdate(docs[0], Y.encodeStateAsUpdate(docs[1]));
  Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0]));
  for (const doc of docs) expect(doc.getText('a').toString()).toBe('one\ntwo\nthree\n');
});
