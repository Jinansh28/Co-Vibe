// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  useDiagnosticsStore,
  extractDiagnosticsFromMarkers,
  syncMonacoMarkers,
} from './useDiagnosticsStore.js';

describe('useDiagnosticsStore & Marker Extraction', () => {
  beforeEach(() => {
    useDiagnosticsStore.getState().clearDiagnostics();
  });

  it('extracts error, warning, and info markers while filtering hints and normalizing paths', () => {
    expect(extractDiagnosticsFromMarkers(null as any)).toEqual([]);

    const items = extractDiagnosticsFromMarkers([
      {
        severity: 1, // Hint - filtered out
        message: 'Unused hint',
        resource: { path: '/src/hint.ts' },
        startLineNumber: 1,
        startColumn: 1,
      },
      {
        severity: 8, // Error
        message: 'Type mismatch',
        resource: { path: '/src/app.ts' },
        code: 2322,
        source: 'ts',
        startLineNumber: 10,
        startColumn: 5,
        endLineNumber: 10,
        endColumn: 12,
      },
      {
        severity: 4, // Warning
        message: 'Prefer const',
        filePath: 'src/utils.ts',
        code: { value: 'prefer-const' },
        startLineNumber: 3,
        startColumn: 1,
      },
      {
        severity: 2, // Info
        message: '',
        resource: { path: 123 },
      },
    ]);

    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      filePath: 'src/app.ts',
      severity: 'error',
      code: 'ts(2322)',
      source: 'ts',
      startLineNumber: 10,
      endColumn: 12,
    });
    expect(items[1]).toMatchObject({
      filePath: 'src/utils.ts',
      severity: 'warning',
      code: 'prefer-const',
      endLineNumber: 3,
      endColumn: 1,
    });
    expect(items[2]).toMatchObject({
      filePath: '123',
      severity: 'info',
      message: '',
      startLineNumber: 1,
      startColumn: 1,
      code: undefined,
    });
  });

  it('synchronizes Monaco markers into Zustand store and handles invalid/throwing instances', () => {
    syncMonacoMarkers(null);
    expect(useDiagnosticsStore.getState().diagnostics).toEqual([]);

    syncMonacoMarkers({
      editor: {
        getModelMarkers: () => [
          {
            severity: 8,
            message: 'Missing semicolon',
            filePath: 'index.ts',
            startLineNumber: 2,
            startColumn: 8,
          },
        ],
      },
    });
    expect(useDiagnosticsStore.getState().diagnostics).toHaveLength(1);

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    syncMonacoMarkers({
      editor: {
        getModelMarkers: () => {
          throw new Error('Monaco disposed');
        },
      },
    });
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });
});
