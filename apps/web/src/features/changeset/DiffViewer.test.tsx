import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DiffViewer } from './DiffViewer.js';
import { makeReviewModel, type DiffData } from './reviewModel.js';

vi.mock('@monaco-editor/react', () => ({
  DiffEditor: ({ original, modified }: { original: string; modified: string }) => (
    <div data-testid="mock-diff-editor">
      <pre>{original}</pre>
      <pre>{modified}</pre>
    </div>
  ),
}));
const raw: DiffData = {
  changeSetId: 'cs-1',
  filePath: 'src/test.ts',
  originalContent: 'old\n',
  modifiedContent: 'new\n',
};
const patch = [
  'diff --git a/src/test.ts b/src/test.ts',
  '--- a/src/test.ts',
  '+++ b/src/test.ts',
  '@@ -1 +1 @@',
  '-old',
  '+new',
  '@@ -10 +10 @@',
  '-before',
  '+after',
  'diff --git a/src/added.ts b/src/added.ts',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/src/added.ts',
  '@@ -0,0 +1 @@',
  '+added',
  'diff --git a/src/deleted.ts b/src/deleted.ts',
  'deleted file mode 100644',
  '--- a/src/deleted.ts',
  '+++ /dev/null',
  '@@ -1 +0,0 @@',
  '-removed',
  '',
].join('\n');
const git: DiffData = {
  ...raw,
  patch,
  baseRevision: 'abcdef',
  changedFiles: ['src/test.ts', 'src/added.ts', 'src/deleted.ts'],
};
const result = (status = 'accepted') =>
  new Response(JSON.stringify({ ok: true, success: true, status }));

describe('DiffViewer', () => {
  beforeEach(() => vi.stubGlobal('fetch', vi.fn()));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  it('renders original and proposed contents and uses whole-file review for non-Git proposals', () => {
    render(<DiffViewer {...raw} />);
    expect(screen.getByText('old')).toBeTruthy();
    expect(screen.getByText('new')).toBeTruthy();
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.getByText('Pending approval')).toBeTruthy();
  });
  it('confirms whole application and prevents duplicate in-flight requests', async () => {
    let release!: (value: Response) => void;
    vi.mocked(fetch).mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      })
    );
    const outcome = vi.fn();
    render(<DiffViewer {...raw} onOutcome={outcome} />);
    fireEvent.click(screen.getByTestId('accept-button'));
    fireEvent.click(screen.getByTestId('accept-button'));
    expect(screen.getByText('Applying changes…')).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)).toEqual({});
    await act(async () => release(result()));
    expect(screen.getByText('Applied')).toBeTruthy();
    expect(outcome).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'accepted', affectedFiles: ['src/test.ts'] })
    );
  });
  it('navigates real patch files, counts and sends only selected exact hunk IDs', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(result());
    const selection = vi.fn();
    render(<DiffViewer {...git} onSelectionChange={selection} />);
    expect(screen.getByText('3 files changed')).toBeTruthy();
    expect(screen.getByText('+3')).toBeTruthy();
    expect(screen.getByText('−3')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /src\/added.ts/ }));
    expect(screen.getByText('added', { selector: 'pre' })).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include src/added.ts' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include src/deleted.ts' }));
    fireEvent.click(screen.getByRole('button', { name: /src\/test.ts/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include hunk 2 of src/test.ts' }));
    expect(screen.getByText('1 of 4 hunks selected')).toBeTruthy();
    fireEvent.click(screen.getByTestId('accept-button'));
    await screen.findByText('Applied');
    expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)).toEqual({
      acceptedHunks: ['src/test.ts #1 @@ -1 +1 @@'],
      expectedBaseRevision: 'abcdef',
    });
    expect(selection).toHaveBeenCalled();
  });
  it('requires explicit rejection confirmation and shows success only after the service', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(result('rejected'));
    render(<DiffViewer {...raw} />);
    fireEvent.click(screen.getByTestId('reject-button'));
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Cancel'));
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('reject-button'));
    fireEvent.click(screen.getByTestId('confirm-reject-button'));
    await screen.findByText('Rejected');
  });
  it.each([
    [
      'conflict',
      () =>
        new Response(JSON.stringify({ status: 'conflicted', message: 'Original changed' }), {
          status: 409,
        }),
      'Conflict detected',
    ],
    ['unconfirmed', () => new Response('{}'), 'Review action failed'],
    [
      'network',
      () => {
        throw new Error('Offline');
      },
      'Result not confirmed',
    ],
  ] as const)('retains review on %s', async (_, response, label) => {
    vi.mocked(fetch).mockImplementationOnce(async () => response());
    const accept = vi.fn();
    render(<DiffViewer {...raw} onAccept={accept} />);
    fireEvent.click(screen.getByTestId('accept-button'));
    await screen.findByText(label);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(accept).not.toHaveBeenCalled();
    expect(screen.getByTestId('accept-button')).toBeTruthy();
  });
  it('shows an approval without a result, and offers no rejection of it', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({ success: false, status: 'applying', message: 'No answer yet' }),
        {
          status: 504,
        }
      )
    );
    const outcome = vi.fn();
    render(<DiffViewer {...raw} onOutcome={outcome} />);
    fireEvent.click(screen.getByTestId('accept-button'));
    await screen.findByText('Result not confirmed');
    expect(outcome).toHaveBeenCalledWith(expect.objectContaining({ status: 'unconfirmed' }));
    expect(screen.queryByText('Applied')).toBeNull();
    expect(screen.queryByTestId('reject-button')).toBeNull();
    vi.mocked(fetch).mockResolvedValueOnce(result());
    fireEvent.click(screen.getByTestId('accept-button'));
    await screen.findByText('Applied');
  });
  it('does not call a rejection confirmed after a lost connection', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error('Offline'));
    render(<DiffViewer {...raw} />);
    fireEvent.click(screen.getByTestId('reject-button'));
    fireEvent.click(screen.getByTestId('confirm-reject-button'));
    await screen.findByText('Review action failed');
    expect(screen.getByTestId('reject-button')).toBeTruthy();
  });
  it('offers no decision about a change that is locked', () => {
    render(<DiffViewer {...raw} context={{ status: 'unconfirmed', locked: true }} />);
    expect(screen.queryByTestId('accept-button')).toBeNull();
    expect(screen.queryByTestId('reject-button')).toBeNull();
  });
  it('blocks read-only decisions and empty changesets', () => {
    const view = render(<DiffViewer {...raw} readOnly />);
    expect(screen.queryByTestId('accept-button')).toBeNull();
    expect(screen.queryByTestId('reject-button')).toBeNull();
    view.unmount();
    render(<DiffViewer {...raw} modifiedContent={raw.originalContent} />);
    expect((screen.getByTestId('accept-button') as HTMLButtonElement).disabled).toBe(true);
  });
  it('preserves restored selection and blocks a dirty editor before the request', async () => {
    const beforeApply = vi.fn().mockResolvedValueOnce('Save your draft before review');
    render(
      <DiffViewer
        {...git}
        beforeApply={beforeApply}
        initialSelection={{ filePath: 'src/deleted.ts', hunkIds: [] }}
      />
    );
    expect(screen.getByText('removed', { selector: 'pre' })).toBeTruthy();
    expect((screen.getByTestId('accept-button') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include src/deleted.ts' }));
    fireEvent.click(screen.getByTestId('accept-button'));
    await screen.findByText('Save your draft before review');
    expect(fetch).not.toHaveBeenCalled();
  });
  it('routes authenticated Worker fallback using configured URL', async () => {
    vi.stubEnv('VITE_API_URL', 'https://co-vibe-api.workers.dev/');
    vi.mocked(fetch).mockResolvedValueOnce(result());
    render(<DiffViewer {...raw} accessToken="fixture" />);
    fireEvent.click(screen.getByTestId('accept-button'));
    await screen.findByText('Applied');
    expect(fetch).toHaveBeenCalledWith(
      'https://co-vibe-api.workers.dev/api/v1/changesets/cs-1/accept',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer fixture' }),
      })
    );
  });
  it('retains large original/proposed snapshots and flags unreviewable binary patches', () => {
    const original = Array.from({ length: 5000 }, (_, i) => 'line ' + i).join('\n');
    const model = makeReviewModel({
      ...raw,
      originalContent: original,
      modifiedContent: original + '\nnew',
    });
    expect(model.files[0].original).toBe(original);
    expect(model.wholeAllowed).toBe(true);
    expect(
      makeReviewModel({
        ...raw,
        baseRevision: 'abc',
        patch: 'diff --git a/a.png b/a.png\nBinary files a/a.png and b/a.png differ\n',
      }).wholeAllowed
    ).toBe(false);
  });
  it('does not render protected environment contents or offer approval', () => {
    render(
      <DiffViewer
        {...raw}
        filePath=".env.local"
        originalContent="FIXTURE_SECRET=old"
        modifiedContent="FIXTURE_SECRET=new"
      />
    );
    expect(screen.getByText('This file may contain protected environment values.')).toBeTruthy();
    expect(screen.queryByTestId('mock-diff-editor')).toBeNull();
    expect((screen.getByTestId('accept-button') as HTMLButtonElement).disabled).toBe(true);
  });
  it('displays an unconfirmed unavailable proposal without retrying a mutation', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('{}', { status: 404 }));
    const outcome = vi.fn();
    render(<DiffViewer {...raw} onOutcome={outcome} />);
    fireEvent.click(screen.getByTestId('accept-button'));
    await screen.findByText('Proposal unavailable');
    expect(outcome).toHaveBeenCalledWith(expect.objectContaining({ status: 'unavailable' }));
    expect(screen.queryByTestId('accept-button')).toBeNull();
  });
});
