import { create } from 'zustand';

export interface CursorNavigationTarget {
  filePath: string;
  line: number;
  column: number;
  timestamp: number;
}

export interface FileStatus {
  state: 'loading' | 'ready' | 'error';
  dirty: boolean;
  saving: boolean;
  savedContent?: string;
  error?: string;
  syncError?: string;
}

interface ReviewBridge {
  workspaceId: string;
  read(workspaceId: string, path: string): string | undefined;
  replace(
    workspaceId: string,
    path: string,
    expected: string | undefined,
    content: string
  ): boolean;
}

interface EditorState {
  reviewBridge: ReviewBridge | null;
  registerReviewBridge: (bridge: ReviewBridge | null) => void;
  files: Record<string, FileStatus>;
  setFileStatus: (path: string, status: Partial<FileStatus>) => void;
  saveFile: ((path: string) => Promise<boolean>) | null;
  registerFileSaver: (saver: ((path: string) => Promise<boolean>) | null) => void;
  openFiles: string[];
  activeFilePath: string | null;
  openFile: (filePath: string) => void;
  closeFile: (filePath: string) => void;
  setActiveFile: (filePath: string) => void;
  /** Resolves with false if the changes of the file are not saved. */
  saveActiveFile: (() => Promise<boolean | void>) | null;
  registerSaveHandler: (handler: (() => Promise<boolean | void>) | null) => void;
  getActiveContent: (() => string) | null;
  registerGetActiveContent: (getter: (() => string) | null) => void;
  updateActiveContent: ((content: string) => void) | null;
  registerUpdateActiveContent: (updater: ((content: string) => void) | null) => void;
  pendingCursor: CursorNavigationTarget | null;
  navigateToPosition: (filePath: string, line: number, column?: number) => void;
  clearPendingCursor: () => void;
}

export const useEditorStore = create<EditorState>((set) => ({
  reviewBridge: null,
  registerReviewBridge: (reviewBridge) => set({ reviewBridge }),
  files: {},
  setFileStatus: (path, status) =>
    set((state) => ({
      files: {
        ...state.files,
        [path]: {
          ...(state.files[path] ?? { state: 'loading' as const, dirty: false, saving: false }),
          ...status,
        },
      },
    })),
  saveFile: null,
  registerFileSaver: (saver) => set({ saveFile: saver }),
  openFiles: [],
  activeFilePath: null,
  openFile: (filePath) =>
    set((state) => {
      const isAlreadyOpen = state.openFiles.includes(filePath);
      return {
        openFiles: isAlreadyOpen ? state.openFiles : [...state.openFiles, filePath],
        activeFilePath: filePath,
      };
    }),
  closeFile: (filePath) =>
    set((state) => {
      const newOpenFiles = state.openFiles.filter((f) => f !== filePath);
      let newActiveFilePath = state.activeFilePath;
      if (state.activeFilePath === filePath) {
        // Pick another active file
        newActiveFilePath = newOpenFiles.length > 0 ? newOpenFiles[newOpenFiles.length - 1] : null;
      }
      return {
        openFiles: newOpenFiles,
        activeFilePath: newActiveFilePath,
        files: Object.fromEntries(
          Object.entries(state.files).filter(([path]) => path !== filePath)
        ),
      };
    }),
  setActiveFile: (filePath) => set({ activeFilePath: filePath }),
  saveActiveFile: null,
  registerSaveHandler: (handler) => set({ saveActiveFile: handler }),
  getActiveContent: null,
  registerGetActiveContent: (getter) => set({ getActiveContent: getter }),
  updateActiveContent: null,
  registerUpdateActiveContent: (updater) => set({ updateActiveContent: updater }),
  pendingCursor: null,
  navigateToPosition: (filePath, line, column = 1) =>
    set((state) => {
      const isAlreadyOpen = state.openFiles.includes(filePath);
      return {
        openFiles: isAlreadyOpen ? state.openFiles : [...state.openFiles, filePath],
        activeFilePath: filePath,
        pendingCursor: { filePath, line, column, timestamp: Date.now() },
      };
    }),
  clearPendingCursor: () => set({ pendingCursor: null }),
}));
