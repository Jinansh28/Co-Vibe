import { fetchRuntime } from '../../lib/runtimeConfig.js';
import { getEditorModel } from '../editor/editorModels.js';
import { useEditorStore } from '../editor/useEditorStore.js';

async function readDisk(path: string, workspaceId: string) {
  const response = await fetchRuntime(
    '/api/v1/files/content?path=' + encodeURIComponent(path),
    {},
    workspaceId
  );
  if (response.status === 404) return null;
  const result = await response.json();
  if (!response.ok || result.ok !== true || typeof result.content !== 'string')
    throw new Error('Could not read ' + path);
  return result.content as string;
}

type Snapshot = {
  path: string;
  model: ReturnType<typeof getEditorModel>;
  version?: number;
  shared?: string;
};

export async function prepareReviewFiles(paths: string[], workspaceId: string) {
  const snapshots: Snapshot[] = [];
  for (const path of paths) {
    const disk = await readDisk(path, workspaceId);
    const store = useEditorStore.getState();
    const model = getEditorModel(path);
    const state = store.files[path];
    if (
      state &&
      (state.dirty ||
        state.saving ||
        state.state !== 'ready' ||
        (model && model.getValue() !== disk))
    )
      throw new Error(
        'Save or resolve your open edits to ' + path + ' before applying this proposal.'
      );
    const shared = store.reviewBridge?.read(workspaceId, path);
    if (shared !== undefined && shared !== (disk ?? ''))
      throw new Error(
        'Shared edits to ' + path + ' differ from disk. Resolve them before applying this proposal.'
      );
    snapshots.push({ path, model, version: model?.getVersionId(), shared });
  }
  return snapshots;
}

export async function refreshApprovedFiles(snapshots: Snapshot[], workspaceId: string) {
  const warnings: string[] = [];
  for (const snapshot of snapshots) {
    const { path } = snapshot;
    try {
      const disk = await readDisk(path, workspaceId);
      const store = useEditorStore.getState();
      if (store.reviewBridge && store.reviewBridge.workspaceId !== workspaceId) {
        warnings.push(path + ': active workspace changed; refresh when reopened');
        continue;
      }
      const model = getEditorModel(path);
      const file = store.files[path];
      const changed =
        model !== snapshot.model ||
        (model && model.getVersionId() !== snapshot.version) ||
        file?.dirty ||
        file?.saving;
      const shared = store.reviewBridge?.read(workspaceId, path);
      if (
        changed ||
        shared !== snapshot.shared ||
        (store.reviewBridge &&
          !store.reviewBridge.replace(workspaceId, path, snapshot.shared, disk ?? ''))
      ) {
        if (file)
          store.setFileStatus(path, {
            savedContent: disk ?? undefined,
            dirty: true,
            syncError:
              'Applied on disk. Your local edits were preserved. Reconcile them before saving.',
          });
        warnings.push(path + ': newer editor or shared changes preserved');
        continue;
      }
      if (disk === null) {
        if (file) store.closeFile(path);
        continue;
      }
      if (model && model.getValue() !== disk) model.setValue(disk);
      if (file)
        store.setFileStatus(path, {
          savedContent: disk,
          dirty: false,
          syncError: undefined,
          error: undefined,
        });
    } catch {
      warnings.push(path + ': could not refresh the confirmed disk content');
    }
  }
  return warnings;
}
