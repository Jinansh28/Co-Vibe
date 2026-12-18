// @vitest-environment jsdom
import React from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { HtmlPreview, externalPreviewDocument, PreviewUnavailable } from './HtmlPreview.js';
import { capturePreview, supportsPreviewCapture } from './capturePreview.js';

vi.mock('./capturePreview.js', () => ({
  capturePreview: vi.fn(),
  supportsPreviewCapture: vi.fn(),
}));

const mount = async (getContent: () => string | Promise<string> = () => '<h1>Hello</h1>') => {
  const onClose = vi.fn();
  const onCaptureSnapshot = vi.fn();
  const props = { filePath: 'src/index.html', getContent, onClose, onCaptureSnapshot };
  const view = render(<HtmlPreview {...props} />);
  const iframe = await screen.findByTestId('html-preview-iframe');
  fireEvent.load(iframe);
  return { ...view, props, iframe, onClose, onCaptureSnapshot };
};

describe('HtmlPreview', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(supportsPreviewCapture).mockReturnValue(true);
  });
  it('shows loading then the actual sandboxed source, and preserves iframe across close and reopen', async () => {
    let resolve!: (html: string) => void;
    const getContent = vi.fn(
      () =>
        new Promise<string>((done) => {
          resolve = done;
        })
    );
    const props = { filePath: 'src/index.html', getContent, onClose: vi.fn() };
    const view = render(<HtmlPreview {...props} />);
    expect(screen.getByRole('status').textContent).toContain('Loading preview');
    await act(async () => resolve('<h1>Hello</h1>'));
    const iframe = await screen.findByTestId('html-preview-iframe');
    expect(iframe.getAttribute('srcdoc')).toBe('<h1>Hello</h1>');
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts allow-modals');
    fireEvent.load(iframe);
    expect(screen.getByRole('status').textContent).toContain('HTML source loaded');
    fireEvent.change(screen.getByLabelText('Preview viewport'), { target: { value: 'phone' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(props.onClose).toHaveBeenCalledOnce();
    view.rerender(<HtmlPreview {...props} visible={false} />);
    expect(screen.getByTestId('html-preview-pane').hidden).toBe(true);
    view.rerender(<HtmlPreview {...props} />);
    expect(screen.getByTestId('html-preview-iframe')).toBe(iframe);
    expect(getContent).toHaveBeenCalledOnce();
  });
  it('reloads exactly once and accepts empty HTML', async () => {
    const getContent = vi.fn().mockResolvedValueOnce('<p>old</p>').mockResolvedValueOnce('');
    const { iframe } = await mount(getContent);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(screen.getByRole('status').textContent).toContain('Reloading');
    await waitFor(() => expect(screen.getByTestId('html-preview-iframe')).not.toBe(iframe));
    expect(screen.getByTestId('html-preview-iframe').getAttribute('srcdoc')).toBe('');
    expect(getContent).toHaveBeenCalledTimes(2);
    fireEvent.load(screen.getByTestId('html-preview-iframe'));
  });
  it('reports unavailable source, then retry failure and recovery', async () => {
    const getContent = vi
      .fn()
      .mockRejectedValueOnce(new PreviewUnavailable('Shared file not synchronized'))
      .mockRejectedValueOnce(new Error('Runtime offline'))
      .mockResolvedValueOnce('<p>Ready</p>');
    render(<HtmlPreview filePath="index.html" getContent={getContent} onClose={vi.fn()} />);
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('Shared file not synchronized')
    );
    expect(screen.queryByTestId('html-preview-iframe')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Runtime offline'));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByTestId('html-preview-iframe')).toBeTruthy();
  });
  it('opens a separate sandboxed document with no opener', async () => {
    const html = '<script>parent.localStorage.clear()</script><p title="quoted">&</p>';
    await mount(() => html);
    const wrapper = new DOMParser().parseFromString(externalPreviewDocument(html), 'text/html');
    expect(wrapper.querySelector('script')).toBeNull();
    expect(wrapper.querySelector('iframe')?.getAttribute('srcdoc')).toBe(html);
    expect(wrapper.querySelector('iframe')?.getAttribute('sandbox')).toBe(
      'allow-scripts allow-modals'
    );
    const create = vi.fn(() => 'blob:http://localhost/test');
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    vi.stubGlobal(
      'URL',
      Object.assign(class extends URL {}, { createObjectURL: create, revokeObjectURL: vi.fn() })
    );
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Open in New Tab' }));
      expect(create).toHaveBeenCalledOnce();
      expect(open).toHaveBeenCalledWith(
        'blob:http://localhost/test',
        '_blank',
        'noopener,noreferrer'
      );
    } finally {
      open.mockRestore();
      vi.unstubAllGlobals();
    }
  });
  it('passes the captured preview image and source to the composer', async () => {
    vi.mocked(capturePreview).mockResolvedValue('actual-image-from-capture-service');
    const { onCaptureSnapshot } = await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Snapshot to AI' }));
    await waitFor(() =>
      expect(onCaptureSnapshot).toHaveBeenCalledWith({
        filePath: 'src/index.html',
        base64: 'actual-image-from-capture-service',
      })
    );
  });
  it('does not create an attachment on capture failure or unsupported browser', async () => {
    vi.mocked(capturePreview).mockRejectedValue(new Error('Permission denied'));
    const { onCaptureSnapshot, props, rerender } = await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Snapshot to AI' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('Permission denied')
    );
    expect(onCaptureSnapshot).not.toHaveBeenCalled();
    vi.mocked(supportsPreviewCapture).mockReturnValue(false);
    rerender(<HtmlPreview {...props} />);
    expect(
      (screen.getByRole('button', { name: 'Snapshot to AI' }) as HTMLButtonElement).disabled
    ).toBe(true);
    expect(screen.getByText(/requires a browser with tab element capture/)).toBeTruthy();
  });
  it('disables snapshots without edit permission', async () => {
    render(
      <HtmlPreview filePath="index.html" getContent={() => '<p>Read-only</p>'} onClose={vi.fn()} />
    );
    fireEvent.load(await screen.findByTestId('html-preview-iframe'));
    expect(
      (screen.getByRole('button', { name: 'Snapshot to AI' }) as HTMLButtonElement).disabled
    ).toBe(true);
    expect(screen.getByText('Snapshot attachment requires workspace edit access.')).toBeTruthy();
    expect(capturePreview).not.toHaveBeenCalled();
  });

  it('aborts an in-flight capture on close and ignores late completion', async () => {
    let resolve!: (image: string) => void;
    vi.mocked(capturePreview).mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        })
    );
    const { props, rerender, onCaptureSnapshot } = await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Snapshot to AI' }));
    const signal = vi.mocked(capturePreview).mock.calls[0][1];
    rerender(<HtmlPreview {...props} visible={false} />);
    expect(signal.aborted).toBe(true);
    await act(async () => resolve('late-image'));
    expect(onCaptureSnapshot).not.toHaveBeenCalled();
  });
});
