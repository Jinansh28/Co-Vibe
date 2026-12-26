import { useCallback, useEffect, useRef, useState } from 'react';

interface Turnstile {
  render(
    element: HTMLElement,
    options: {
      sitekey: string;
      theme: 'dark';
      size: 'flexible';
      appearance: 'interaction-only';
      callback: (token: string) => void;
      'expired-callback': () => void;
      'error-callback': () => void;
    }
  ): string;
  reset(widget: string): void;
  remove(widget: string): void;
}
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

const source = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let loading: Promise<Turnstile> | undefined;

function load(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = source;
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error()));
    script.onerror = () => reject(new Error());
    document.head.append(script);
  }).catch((err) => {
    loading = undefined;
    throw err;
  });
  return loading;
}

/**
 * The bot check of Cloudflare. Supabase verifies the token, so this page decides nothing. Without
 * a site key, as in development and on staging, there is no check and no token.
 */
export function useCaptcha() {
  const siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY || undefined;
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [token, setToken] = useState<string>();
  const [failed, setFailed] = useState(false);
  const widget = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!siteKey || !element) return;
    let active = true;
    const fail = () => {
      if (!active) return;
      setToken(undefined);
      setFailed(true);
    };
    load().then((turnstile) => {
      if (!active) return;
      widget.current = turnstile.render(element, {
        sitekey: siteKey,
        theme: 'dark',
        size: 'flexible',
        appearance: 'interaction-only',
        callback: (next) => {
          if (!active) return;
          setFailed(false);
          setToken(next);
        },
        'expired-callback': () => active && setToken(undefined),
        'error-callback': fail,
      });
    }, fail);
    return () => {
      active = false;
      if (widget.current) window.turnstile?.remove(widget.current);
      widget.current = undefined;
      setToken(undefined);
      setFailed(false);
    };
  }, [siteKey, element]);

  /** A token works once, so each attempt needs a new one. */
  const renew = useCallback(() => {
    setToken(undefined);
    if (widget.current) window.turnstile?.reset(widget.current);
  }, []);

  return { required: Boolean(siteKey), setElement, token, failed, renew };
}
