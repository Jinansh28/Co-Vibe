import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DiffViewer } from './DiffViewer.js';

// Mock monaco-editor diff editor
vi.mock('@monaco-editor/react', () => ({
  DiffEditor: () => <div data-testid="mock-diff-editor">Diff Editor</div>,
}));

describe('DiffViewer', () => {
  let originalFetch: typeof global.fetch;

  beforeEach(() => {
    vi.resetAllMocks();
    originalFetch = global.fetch;
    global.fetch = vi.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('renders diff viewer with correct layout', () => {
    render(
      <DiffViewer
        changeSetId="123"
        originalContent="old"
        modifiedContent="new"
        filePath="src/test.ts"
        onAccept={vi.fn()}
        onReject={vi.fn()}
      />
    );

    expect(screen.getByTestId('diff-viewer')).toBeTruthy();
    expect(screen.getByText('src/test.ts')).toBeTruthy();
    expect(screen.getByTestId('mock-diff-editor')).toBeTruthy();
    expect(screen.getByText('Changed Hunks')).toBeTruthy();
  });

  it('calls onAccept and API when accept is clicked', async () => {
    const onAccept = vi.fn();
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: true });

    render(
      <DiffViewer
        changeSetId="123"
        originalContent="old"
        modifiedContent="new"
        filePath="src/test.ts"
        onAccept={onAccept}
        onReject={vi.fn()}
      />
    );

    fireEvent.click(screen.getByTestId('accept-button'));

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/v1/changesets/123/accept',
        expect.objectContaining({
          method: 'POST',
        })
      );
      expect(onAccept).toHaveBeenCalledWith('123', ['src/test.ts #1 @@ -1,1 +1,1 @@']);
    });
  });

  it('renders empty hunk list when originalContent and modifiedContent are identical', () => {
    render(
      <DiffViewer
        changeSetId="cs-same"
        originalContent="const a = 1;"
        modifiedContent="const a = 1;"
        filePath="src/same.ts"
        onAccept={vi.fn()}
        onReject={vi.fn()}
      />
    );

    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  });

  it('calls onReject and API when reject is clicked', async () => {
    const onReject = vi.fn();
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: true });

    render(
      <DiffViewer
        changeSetId="123"
        originalContent="old"
        modifiedContent="new"
        filePath="src/test.ts"
        onAccept={vi.fn()}
        onReject={onReject}
      />
    );

    fireEvent.click(screen.getByTestId('reject-button'));

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/v1/changesets/123/reject',
        expect.objectContaining({
          method: 'POST',
        })
      );
      expect(onReject).toHaveBeenCalledWith('123');
    });
  });

  it('renders real parsed hunks from unified diff patch and sends only selected hunks on accept', async () => {
    const onAccept = vi.fn();
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: true });

    const patch = [
      'diff --git a/src/math.ts b/src/math.ts',
      '--- a/src/math.ts',
      '+++ b/src/math.ts',
      '@@ -1,3 +1,3 @@',
      ' const a = 1;',
      '-const b = 2;',
      '+const b = 3;',
      '@@ -10,3 +10,3 @@',
      ' const c = 4;',
      '-const d = 5;',
      '+const d = 6;',
    ].join('\n');

    render(
      <DiffViewer
        changeSetId="cs-real"
        originalContent="old"
        modifiedContent="new"
        filePath="src/math.ts"
        patch={patch}
        onAccept={onAccept}
        onReject={vi.fn()}
      />
    );

    const hunk1Label = 'src/math.ts #1 @@ -1,3 +1,3 @@';
    const hunk2Label = 'src/math.ts #2 @@ -10,3 +10,3 @@';
    expect(screen.getByText(hunk1Label)).toBeTruthy();
    expect(screen.getByText(hunk2Label)).toBeTruthy();

    // Uncheck second hunk
    const checkboxes = screen.getAllByRole('checkbox');
    fireEvent.click(checkboxes[1]);
    fireEvent.click(screen.getByTestId('accept-button'));

    await waitFor(() => {
      expect(onAccept).toHaveBeenCalledWith('cs-real', [hunk1Label]);
    });
  });

  it('displays conflict error banner when server returns 409 Conflict', async () => {
    const onAccept = vi.fn();
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({
        status: 'conflicted',
        message: 'Merge conflict detected in src/math.ts',
      }),
    });

    render(
      <DiffViewer
        changeSetId="cs-409"
        originalContent="old"
        modifiedContent="new"
        filePath="src/math.ts"
        hunks={['src/math.ts #1 @@ -1,1 +1,1 @@']}
        onAccept={onAccept}
        onReject={vi.fn()}
      />
    );

    fireEvent.click(screen.getByTestId('accept-button'));

    await waitFor(() => {
      expect(screen.getByTestId('diff-viewer-error').textContent).toContain(
        'Merge conflict detected'
      );
    });
    expect(onAccept).not.toHaveBeenCalled();
  });

  it('routes Worker fallback changeset requests through VITE_API_URL when configured', async () => {
    vi.stubEnv('VITE_API_URL', 'https://co-vibe-api.workers.dev/');
    const onAccept = vi.fn();
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: true });

    try {
      render(
        <DiffViewer
          changeSetId="cs-prod"
          originalContent="old"
          modifiedContent="new"
          filePath="src/test.ts"
          onAccept={onAccept}
          onReject={vi.fn()}
        />
      );

      fireEvent.click(screen.getByTestId('accept-button'));

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(
          'https://co-vibe-api.workers.dev/api/v1/changesets/cs-prod/accept',
          expect.objectContaining({ method: 'POST' })
        );
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
