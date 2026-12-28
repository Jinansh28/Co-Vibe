// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useFiles, useFileTreeStore, flattenFileTree } from './useFiles.js';
import type { FileItem } from './FileTree.js';

describe('useFiles Hook', () => {
  beforeEach(() => {
    useFileTreeStore.getState().reset();
    vi.restoreAllMocks();
  });

  it('initializes with an empty fileTree and does not hardcode React starter files', () => {
    const { result } = renderHook(() => useFiles('ws-test'));
    expect(result.current.fileTree).toEqual([]);
    expect(result.current.isLoading).toBe(false);
  });

  it('fetches real file tree from runtime and updates state', async () => {
    const mockFiles = [
      { id: 'README.md', name: 'README.md', type: 'file' as const },
      { id: 'index.js', name: 'index.js', type: 'file' as const },
    ];

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, files: mockFiles }),
    } as any);

    const { result } = renderHook(() => useFiles('ws-test'));

    await act(async () => {
      await result.current.fetchTree();
    });

    expect(result.current.fileTree).toEqual(mockFiles);
  });

  it.each([
    ['is not connected', async () => Response.json({ ok: false }, { status: 401 }), 'Connect your'],
    [
      'cannot be reached',
      async () => {
        throw new TypeError('Failed to fetch');
      },
      'did not answer',
    ],
  ])('says what to do when the runtime %s', async (_, answer, expected) => {
    global.fetch = vi.fn(answer);
    const { result } = renderHook(() => useFiles('ws-test'));
    await act(async () => {
      await result.current.fetchTree();
    });
    expect(useFileTreeStore.getState().errorByWorkspace['ws-test']).toContain(expected);
  });

  it('keeps the newest list if an older answer arrives later (BUG-095)', async () => {
    const answers: Array<(response: Response) => void> = [];
    global.fetch = vi.fn(() => new Promise<Response>((resolve) => answers.push(resolve)));
    const list = (...names: string[]) =>
      Response.json({ ok: true, files: names.map((id) => ({ id, name: id, type: 'file' })) });
    const { result } = renderHook(() => useFiles('ws-test'));
    await act(async () => {
      const older = result.current.fetchTree();
      const newer = result.current.fetchTree();
      await vi.waitFor(() => expect(answers).toHaveLength(2));
      answers[1](list('kept.ts'));
      await newer;
      answers[0](list('deleted.ts', 'kept.ts'));
      await older;
    });
    expect(result.current.fileTree.map(({ id }) => id)).toEqual(['kept.ts']);
    expect(result.current.isLoading).toBe(false);
  });

  it('gives a large project ten seconds, then says that the runtime did not answer (BUG-077)', async () => {
    vi.useFakeTimers();
    try {
      global.fetch = vi.fn(
        (_url, init) =>
          new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
          })
      );
      const { result } = renderHook(() => useFiles('ws-test'));
      let done!: Promise<void>;
      act(() => void (done = result.current.fetchTree()));
      await act(() => vi.advanceTimersByTimeAsync(9_900));
      expect(result.current.isLoading).toBe(true);
      expect(result.current.error).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(200));
      await act(() => done);
      expect(result.current.isLoading).toBe(false);
      expect(result.current.error).toContain('did not answer');
    } finally {
      vi.useRealTimers();
    }
  });

  it('optimistically removes deleted file and syncs with runtime', async () => {
    const mockFiles = [
      { id: 'README.md', name: 'README.md', type: 'file' as const },
      { id: 'index.js', name: 'index.js', type: 'file' as const },
    ];

    global.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: true, files: mockFiles }),
      } as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: true }),
      } as any)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          ok: true,
          files: [{ id: 'index.js', name: 'index.js', type: 'file' }],
        }),
      } as any);

    const { result } = renderHook(() => useFiles('ws-test'));

    await act(async () => {
      await result.current.fetchTree();
    });

    expect(result.current.fileTree.length).toBe(2);

    await act(async () => {
      await result.current.deleteFileOrFolder('README.md');
    });

    expect(result.current.fileTree).toEqual([{ id: 'index.js', name: 'index.js', type: 'file' }]);
  });

  it('names the workspace when it saves a file (BUG-008)', async () => {
    const request = vi.fn(async (_url: URL | string, _init?: RequestInit) =>
      Response.json({ ok: true })
    );
    global.fetch = request as typeof fetch;
    const { result } = renderHook(() => useFiles('ws-test'));
    await act(async () => result.current.saveFileContent('src/a b.ts', 'text'));
    const [url, init] = request.mock.calls[0];
    expect(String(url)).toMatch(/\/api\/v1\/files\/content\?path=src%2Fa%20b\.ts$/);
    expect(new Headers(init?.headers).get('X-Workspace-Id')).toBe('ws-test');
  });

  it('shares fetched fileTree across independent useFiles consumers for the same workspace', async () => {
    const mockFiles = [
      {
        id: 'src',
        name: 'src',
        type: 'folder' as const,
        children: [{ id: 'src/app.ts', name: 'app.ts', type: 'file' as const }],
      },
    ];

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, files: mockFiles }),
    } as any);

    const { result: consumerA } = renderHook(() => useFiles('ws-shared'));
    const { result: consumerB } = renderHook(() => useFiles('ws-shared'));

    await act(async () => {
      await consumerA.current.fetchTree();
    });

    expect(consumerB.current.fileTree).toEqual(mockFiles);
  });

  describe('flattenFileTree helper', () => {
    it('returns empty array when given an empty item list', () => {
      expect(flattenFileTree([])).toEqual([]);
    });

    it('recursively extracts file paths and ignores folder nodes', () => {
      const tree: FileItem[] = [
        {
          id: 'src',
          name: 'src',
          type: 'folder',
          children: [
            {
              id: 'src/components',
              name: 'components',
              type: 'folder',
              children: [{ id: 'src/components/Button.tsx', name: 'Button.tsx', type: 'file' }],
            },
            { id: 'src/index.ts', name: 'index.ts', type: 'file' },
          ],
        },
        { id: 'README.md', name: 'README.md', type: 'file' },
      ];

      expect(flattenFileTree(tree)).toEqual([
        'src/components/Button.tsx',
        'src/index.ts',
        'README.md',
      ]);
    });
  });
});
