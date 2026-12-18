type RestrictedTrack = MediaStreamTrack & {
  restrictTo?: (target: unknown) => Promise<void>;
};
type CaptureApis = {
  RestrictionTarget?: { fromElement(element: Element): Promise<unknown> };
  ImageCapture?: new (track: MediaStreamTrack) => { grabFrame(): Promise<ImageBitmap> };
};
const captureApis = () => window as unknown as CaptureApis;

export function supportsPreviewCapture() {
  const { RestrictionTarget, ImageCapture } = captureApis();
  return (
    typeof navigator.mediaDevices?.getDisplayMedia === 'function' &&
    typeof RestrictionTarget?.fromElement === 'function' &&
    typeof ImageCapture === 'function'
  );
}

function abortable<T>(operation: Promise<T>, signal: AbortSignal, timeout = 8000): Promise<T> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      window.clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    };
    const abort = () => {
      cleanup();
      reject(new DOMException('Capture cancelled', 'AbortError'));
    };
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error('Preview capture timed out. Try again.'));
    }, timeout);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    operation.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (reason) => {
        cleanup();
        reject(reason);
      }
    );
  });
}

function encodePng(bitmap: ImageBitmap, limit: number): Promise<Blob> {
  const scale = Math.min(1, limit / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  if (!context) return Promise.reject(new Error('Image encoding is unavailable.'));
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Unable to encode the preview image.'))),
      'image/png'
    )
  );
}

/** Capture only the displayed preview element. Frames are never read before restriction succeeds. */
export async function capturePreview(element: Element, signal: AbortSignal): Promise<string> {
  const { RestrictionTarget, ImageCapture } = captureApis();
  if (!supportsPreviewCapture() || !RestrictionTarget || !ImageCapture)
    throw new Error('This browser does not support isolated preview capture.');
  const options = {
    video: { displaySurface: 'browser' },
    audio: false,
    preferCurrentTab: true,
    selfBrowserSurface: 'include',
    surfaceSwitching: 'exclude',
    monitorTypeSurfaces: 'exclude',
  } as DisplayMediaStreamOptions;
  let stream: MediaStream;
  try {
    // Start permission selection directly from the user's click.
    stream = await navigator.mediaDevices.getDisplayMedia(options);
  } catch {
    throw new Error(
      'Tab capture was cancelled or denied. Select the current Co-Vibe tab to retry.'
    );
  }
  const stop = () => stream.getTracks().forEach((track) => track.stop());
  signal.addEventListener('abort', stop, { once: true });
  let bitmap: ImageBitmap | undefined;
  let finished = false;
  try {
    signal.throwIfAborted();
    const track = stream.getVideoTracks()[0] as RestrictedTrack | undefined;
    if (
      !track?.restrictTo ||
      (track.getSettings().displaySurface && track.getSettings().displaySurface !== 'browser')
    )
      throw new Error('Select the current Co-Vibe browser tab. Other sources cannot be captured.');
    const target = await abortable(RestrictionTarget.fromElement(element), signal);
    await abortable(track.restrictTo(target), signal);
    signal.throwIfAborted();
    const frame = await abortable(
      new ImageCapture(track).grabFrame().then((frame) => {
        if (signal.aborted || finished) {
          frame.close();
          throw new DOMException('Capture cancelled', 'AbortError');
        }
        return frame;
      }),
      signal
    );
    bitmap = frame;
    stop();
    if (!frame.width || !frame.height) throw new Error('The preview has no visible pixels.');
    let blob = await abortable(encodePng(frame, 1280), signal);
    if (blob.size > 1024 * 1024) blob = await abortable(encodePng(frame, 640), signal);
    if (blob.size > 1024 * 1024)
      throw new Error('The preview image exceeds the 1 MB attachment limit.');
    return await abortable(
      new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Unable to read the encoded preview.'));
        reader.onload = () => {
          const result = typeof reader.result === 'string' ? reader.result : '';
          const base64 = result.split(',')[1];
          if (base64 && result.startsWith('data:image/png;base64,')) resolve(base64);
          else reject(new Error('Unable to read the encoded preview.'));
        };
        reader.readAsDataURL(blob);
      }),
      signal
    );
  } catch (reason) {
    if (signal.aborted) throw reason;
    if (reason instanceof DOMException)
      throw new Error('Could not isolate the preview. Select the current Co-Vibe tab and retry.');
    throw reason;
  } finally {
    finished = true;
    bitmap?.close();
    stop();
    signal.removeEventListener('abort', stop);
  }
}
