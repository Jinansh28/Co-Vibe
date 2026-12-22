import { useState, useEffect, useRef, useCallback } from 'react';

type Panel = 'side' | 'agent' | 'terminal';
type Band = 'desktop' | 'narrow' | 'mobile';
const defaults = {
  side: true,
  agent: true,
  terminal: false,
  sidebarWidth: 240,
  agentWidth: 350,
  terminalHeight: 220,
  previewWidth: 440,
};
function restore(key: string | undefined) {
  const result = { ...defaults };
  if (!key) return result;
  try {
    const data = JSON.parse(localStorage.getItem(key) || '{}');
    for (const name of ['side', 'agent', 'terminal'] as const)
      if (typeof data?.[name] === 'boolean') result[name] = data[name];
    for (const name of ['sidebarWidth', 'agentWidth', 'terminalHeight', 'previewWidth'] as const)
      if (Number.isFinite(data?.[name])) result[name] = data[name];
  } catch {
    /* Browser storage is optional. */
  }
  return result;
}
export function useWorkspaceLayout(
  ownerId: string | undefined,
  width: number,
  height: number,
  initial: Partial<Record<Panel, boolean>>
) {
  const key = ownerId ? 'covibe.workspace-layout.v1.' + ownerId : undefined;
  const [prefs, setPrefs] = useState(() => ({ ...restore(key), ...initial }));
  const band: Band = width < 900 ? 'mobile' : width < 1200 ? 'narrow' : 'desktop';
  const compact = height < 480;
  const [temporary, setTemporary] = useState<Partial<Record<Panel, boolean>>>({});
  useEffect(() => setTemporary({}), [band]);
  useEffect(() => {
    if (band !== 'mobile') setTemporary({});
  }, [compact, band]);
  const current = useRef({ band, compact });
  current.current = { band, compact };
  useEffect(() => {
    try {
      if (key) localStorage.setItem(key, JSON.stringify(prefs));
    } catch {
      /* Optional preferences. */
    }
  }, [prefs, key]);
  const show = useCallback((panel: Panel, open: boolean) => {
    const { band, compact } = current.current;
    if (band === 'mobile') setTemporary(open ? { [panel]: true } : {});
    else if ((panel === 'agent' && band === 'narrow') || (panel === 'terminal' && compact))
      setTemporary((old) => ({ ...old, [panel]: open }));
    else setPrefs((old) => ({ ...old, [panel]: open }));
  }, []);
  const visible = (panel: Panel) =>
    band === 'mobile' ||
    (panel === 'agent' && band === 'narrow') ||
    (panel === 'terminal' && compact)
      ? temporary[panel] === true
      : prefs[panel];
  const resize = (
    name: 'sidebarWidth' | 'agentWidth' | 'terminalHeight' | 'previewWidth',
    size: number
  ) => setPrefs((old) => ({ ...old, [name]: size }));
  return {
    prefs,
    visible,
    show,
    resize,
    band,
    reset: () => {
      setPrefs({ ...defaults });
      setTemporary({});
    },
  };
}
