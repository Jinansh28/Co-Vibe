// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { useEditorStore } from './useEditorStore.js';

describe('useEditorStore', () => {
  beforeEach(() => {
    useEditorStore.setState({
      openFiles: [],
      activeFilePath: null,
      saveActiveFile: null,
      getActiveContent: null,
      updateActiveContent: null,
      pendingCursor: null,
    });
  });

  it('opens, activates, navigates, and closes files safely updating activeFilePath', () => {
    const store = useEditorStore.getState();

    store.openFile('src/a.ts');
    store.openFile('src/b.ts');
    store.openFile('src/a.ts'); // already open
    expect(useEditorStore.getState().openFiles).toEqual(['src/a.ts', 'src/b.ts']);
    expect(useEditorStore.getState().activeFilePath).toBe('src/a.ts');

    store.navigateToPosition('src/a.ts', 12, 4);
    expect(useEditorStore.getState().pendingCursor).toMatchObject({
      filePath: 'src/a.ts',
      line: 12,
      column: 4,
    });
    store.navigateToPosition('src/c.ts', 1);
    expect(useEditorStore.getState().openFiles).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts']);
    store.clearPendingCursor();
    expect(useEditorStore.getState().pendingCursor).toBeNull();

    // Closing non-active file leaves activeFilePath unchanged
    store.closeFile('src/a.ts');
    expect(useEditorStore.getState().activeFilePath).toBe('src/c.ts');

    // Closing active file falls back to last remaining open file, then null
    store.closeFile('src/c.ts');
    expect(useEditorStore.getState().activeFilePath).toBe('src/b.ts');
    store.closeFile('src/b.ts');
    expect(useEditorStore.getState().activeFilePath).toBeNull();

    store.setActiveFile('src/x.ts');
    expect(useEditorStore.getState().activeFilePath).toBe('src/x.ts');
  });

  it('registers save, getter, and updater callbacks', async () => {
    const save = async () => {};
    const getter = () => 'content';
    const updater = () => {};

    useEditorStore.getState().registerSaveHandler(save);
    useEditorStore.getState().registerGetActiveContent(getter);
    useEditorStore.getState().registerUpdateActiveContent(updater);

    expect(useEditorStore.getState().saveActiveFile).toBe(save);
    expect(useEditorStore.getState().getActiveContent?.()).toBe('content');
    expect(useEditorStore.getState().updateActiveContent).toBe(updater);
  });
});
