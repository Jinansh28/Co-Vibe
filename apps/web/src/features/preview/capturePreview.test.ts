// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { capturePreview, supportsPreviewCapture } from './capturePreview.js';

describe('restricted preview capture', () => {
  const target = document.createElement('div');
  let track: {
    restrictTo: ReturnType<typeof vi.fn>;
    getSettings: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  };
  let media: ReturnType<typeof vi.fn>;
  let grab: ReturnType<typeof vi.fn>;
  let close: ReturnType<typeof vi.fn>;
  const originalMedia = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');

  beforeEach(() => {
    const order: string[] = [];
    close = vi.fn();
    track = {
      restrictTo: vi.fn(async () => {
        order.push('restricted');
      }),
      getSettings: vi.fn(() => ({ displaySurface: 'browser' })),
      stop: vi.fn(),
    };
    media = vi.fn(async () => ({ getVideoTracks: () => [track], getTracks: () => [track] }));
    grab = vi.fn(async () => {
      expect(order).toEqual(['restricted']);
      return { width: 300, height: 200, close };
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getDisplayMedia: media },
    });
    vi.stubGlobal('RestrictionTarget', {
      fromElement: vi.fn(async (element: Element) => {
        expect(element).toBe(target);
        return 'restricted-target';
      }),
    });
    vi.stubGlobal(
      'ImageCapture',
      class {
        grabFrame() {
          return grab();
        }
      }
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) =>
      callback(new Blob(['encoded fixture'], { type: 'image/png' }))
    );
  });
  afterEach(() => {
    if (originalMedia) Object.defineProperty(navigator, 'mediaDevices', originalMedia);
    else Reflect.deleteProperty(navigator, 'mediaDevices');
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  it('isolates the requested element before requesting pixels and releases the capture', async () => {
    expect(supportsPreviewCapture()).toBe(true);
    const result = await capturePreview(target, new AbortController().signal);
    expect(track.restrictTo).toHaveBeenCalledWith('restricted-target');
    expect(result).toBe(btoa('encoded fixture'));
    expect(grab).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });
  it('rejects other surfaces without requesting pixels', async () => {
    track.getSettings.mockReturnValue({ displaySurface: 'monitor' });
    await expect(capturePreview(target, new AbortController().signal)).rejects.toThrow(
      'Other sources'
    );
    expect(grab).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalled();
  });
  it('rejects failed isolation without ever reading a frame', async () => {
    track.restrictTo.mockRejectedValue(new DOMException('Wrong tab', 'NotAllowedError'));
    await expect(capturePreview(target, new AbortController().signal)).rejects.toThrow(
      'Could not isolate'
    );
    expect(grab).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalled();
  });
  it('handles denial without creating a frame', async () => {
    media.mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
    await expect(capturePreview(target, new AbortController().signal)).rejects.toThrow(
      'cancelled or denied'
    );
    expect(grab).not.toHaveBeenCalled();
  });
  it('releases streams granted after cancellation', async () => {
    const controller = new AbortController();
    let resolve!: (stream: unknown) => void;
    media.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      })
    );
    const pending = capturePreview(target, controller.signal);
    controller.abort();
    resolve({ getVideoTracks: () => [track], getTracks: () => [track] });
    await expect(pending).rejects.toThrow();
    expect(track.restrictTo).not.toHaveBeenCalled();
    expect(grab).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalled();
  });
});
