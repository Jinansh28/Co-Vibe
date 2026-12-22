import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DiffReviewModal, type DiffData } from './DiffReviewModal.js';
vi.mock('@monaco-editor/react', () => ({
  DiffEditor: () => <div data-testid="mock-diff-editor">Diff Editor</div>,
}));
const sampleDiff: DiffData = {
  changeSetId: 'cs-456',
  filePath: 'src/utils/math.ts',
  originalContent: 'old',
  modifiedContent: 'new',
};

describe('DiffReviewModal', () => {
  beforeEach(() => vi.stubGlobal('fetch', vi.fn()));
  afterEach(() => vi.unstubAllGlobals());
  it('opens a named dialog and supports dismissal by keyboard', () => {
    const onClose = vi.fn();
    render(<DiffReviewModal diffData={sampleDiff} onClose={onClose} />);
    expect(screen.getByRole('dialog', { name: 'Review changes' })).toBeTruthy();
    fireEvent.keyDown(screen.getByTestId('diff-review-modal'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });
  it('blocks dismissal during approval and retains a confirmed outcome until return', async () => {
    let release!: (value: Response) => void;
    vi.mocked(fetch).mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      })
    );
    const onClose = vi.fn();
    render(<DiffReviewModal diffData={sampleDiff} onClose={onClose} />);
    fireEvent.click(screen.getByTestId('accept-button'));
    fireEvent.keyDown(screen.getByTestId('diff-review-modal'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    await act(async () =>
      release(new Response(JSON.stringify({ ok: true, success: true, status: 'accepted' })))
    );
    expect(screen.getByText('Applied')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Return to editor'));
    expect(onClose).toHaveBeenCalledOnce();
  });
  it('read-only users can inspect without action controls', () => {
    render(<DiffReviewModal diffData={sampleDiff} onClose={vi.fn()} readOnly />);
    expect(screen.getByText('Read-only review')).toBeTruthy();
    expect(screen.queryByTestId('accept-button')).toBeNull();
  });
});
