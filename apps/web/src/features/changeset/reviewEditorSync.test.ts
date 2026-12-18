import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareReviewFiles, refreshApprovedFiles } from './reviewEditorSync.js';
import { useEditorStore } from '../editor/useEditorStore.js';
import { getEditorModel } from '../editor/editorModels.js';
import { fetchRuntime } from '../../lib/runtimeConfig.js';
vi.mock('../editor/editorModels.js', () => ({ getEditorModel: vi.fn() }));
vi.mock('../../lib/runtimeConfig.js', () => ({ fetchRuntime: vi.fn() }));
const path = 'src/example.ts',
  workspace = 'workspace';
const disk = (content: string) => new Response(JSON.stringify({ ok: true, content }));
function editorFixture(value = 'baseline') {
  let version = 1;
  return {
    getValue: () => value,
    getVersionId: () => version,
    setValue: vi.fn((text: string) => {
      value = text;
      version++;
    }),
  };
}
describe('confirmed review editor synchronization', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useEditorStore.setState({ files: {}, openFiles: [], activeFilePath: null, reviewBridge: null });
  });
  afterEach(() =>
    useEditorStore.setState({ files: {}, openFiles: [], activeFilePath: null, reviewBridge: null })
  );
  it('refreshes real disk content into exactly the affected clean model without PUT', async () => {
    const model = editorFixture();
    vi.mocked(getEditorModel).mockReturnValue(
      model as unknown as ReturnType<typeof getEditorModel>
    );
    useEditorStore.getState().setFileStatus(path, { state: 'ready', savedContent: 'baseline' });
    vi.mocked(fetchRuntime)
      .mockResolvedValueOnce(disk('baseline'))
      .mockResolvedValueOnce(disk('selected content'));
    const snapshots = await prepareReviewFiles([path], workspace);
    expect(await refreshApprovedFiles(snapshots, workspace)).toEqual([]);
    expect(model.getValue()).toBe('selected content');
    expect(useEditorStore.getState().files[path].dirty).toBe(false);
    expect(vi.mocked(fetchRuntime).mock.calls.every((call) => !call[1]?.method)).toBe(true);
  });
  it('preserves a newer editor draft and records the authoritative applied baseline', async () => {
    const model = editorFixture();
    vi.mocked(getEditorModel).mockReturnValue(
      model as unknown as ReturnType<typeof getEditorModel>
    );
    useEditorStore.getState().setFileStatus(path, { state: 'ready', savedContent: 'baseline' });
    vi.mocked(fetchRuntime)
      .mockResolvedValueOnce(disk('baseline'))
      .mockResolvedValueOnce(disk('selected content'));
    const snapshots = await prepareReviewFiles([path], workspace);
    model.setValue('new draft');
    expect(await refreshApprovedFiles(snapshots, workspace)).toHaveLength(1);
    expect(model.getValue()).toBe('new draft');
    expect(useEditorStore.getState().files[path]).toMatchObject({
      dirty: true,
      savedContent: 'selected content',
    });
  });
  it('blocks pre-existing shared edits and dirty editor files', async () => {
    vi.mocked(fetchRuntime).mockImplementation(async () => disk('baseline'));
    useEditorStore
      .getState()
      .setFileStatus(path, { state: 'ready', dirty: true, savedContent: 'baseline' });
    await expect(prepareReviewFiles([path], workspace)).rejects.toThrow('Save or resolve');
    useEditorStore.setState({
      files: {},
      reviewBridge: { workspaceId: workspace, read: () => 'peer draft', replace: vi.fn() },
    });
    await expect(prepareReviewFiles([path], workspace)).rejects.toThrow('Shared edits');
  });
});
