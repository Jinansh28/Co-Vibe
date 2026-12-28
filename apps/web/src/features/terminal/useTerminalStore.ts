import { create } from 'zustand';
import { fetchRuntime } from '../../lib/runtimeConfig.js';

export interface TerminalLine {
  stream: 'stdout' | 'stderr' | 'system' | 'exit';
  chunk?: string;
  exitCode?: number;
  executionId?: string;
}

/** A command that never stops writing must not fill the memory of the page. */
export const MAX_TERMINAL_LINES = 5000;
const OMITTED: TerminalLine = { stream: 'system', chunk: '[Earlier output is not shown.]\n' };

function withLine(lines: TerminalLine[], line: TerminalLine): TerminalLine[] {
  if (lines.length < MAX_TERMINAL_LINES) return [...lines, line];
  // Dropping many at once keeps most of the following lines cheap.
  return [OMITTED, ...lines.slice(MAX_TERMINAL_LINES / 5), line];
}

export interface TerminalSession {
  id: string;
  title: string;
  lines: TerminalLine[];
  isRunning: boolean;
  executionId: string | null;
  workspaceId?: string | null;
  runType: 'terminal' | 'tests';
  abortController: AbortController | null;
  command?: string[];
  cwd?: string;
  startedAt?: number;
  endedAt?: number;
  outcome?: { kind: 'exited'; exitCode: number } | { kind: 'error' | 'stopped'; message: string };
}
export type DrawerTab = 'terminal' | 'tests' | 'problems' | 'output';

interface TerminalState {
  sessions: TerminalSession[];
  activeSessionId: string;
  activeTestSessionId: string | null;
  drawerTab: DrawerTab;
  scope?: string;
  setDrawerTab: (tab: DrawerTab) => void;
  activateScope: (scope: string) => void;
  createSession: (title?: string, runType?: 'terminal' | 'tests') => string;
  startExecution: (
    id: string,
    command: string[],
    cwd: string,
    controller: AbortController,
    workspaceId?: string | null
  ) => void;
  finishExecution: (
    id: string,
    controller: AbortController,
    outcome: NonNullable<TerminalSession['outcome']>
  ) => void;
  stopSession: (id: string) => Promise<void>;
  closeSession: (id: string) => void;
  setActiveSession: (id: string) => void;
  appendLine: (sessionId: string, line: TerminalLine) => void;
  clearSession: (sessionId: string) => void;
  setSessionRunning: (
    sessionId: string,
    isRunning: boolean,
    executionId?: string | null,
    abortController?: AbortController | null,
    workspaceId?: string | null
  ) => void;
  setSessionTitle: (sessionId: string, title: string) => void;
  setSessionRunType: (sessionId: string, runType: 'terminal' | 'tests') => void;
  resetSessions: () => void;
}

const createDefaultSession = (): TerminalSession => ({
  id: 'default',
  title: 'Terminal 1',
  lines: [],
  isRunning: false,
  executionId: null,
  runType: 'terminal',
  abortController: null,
});

function generateSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `term-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function getNextDefaultTitle(sessions: TerminalSession[]): string {
  const existingTitles = new Set(sessions.map((s) => s.title));
  let num = sessions.filter((session) => session.runType === 'terminal').length + 1;
  while (existingTitles.has(`Terminal ${num}`)) {
    num += 1;
  }
  return `Terminal ${num}`;
}

export const useTerminalStore = create<TerminalState>((set, get) => ({
  sessions: [createDefaultSession()],
  activeSessionId: 'default',
  activeTestSessionId: null,
  drawerTab: 'terminal',
  setDrawerTab: (drawerTab) => set({ drawerTab }),
  activateScope: (scope) => {
    if (get().scope === scope) return;
    set({
      scope,
      sessions: [createDefaultSession()],
      activeSessionId: 'default',
      activeTestSessionId: null,
      drawerTab: 'terminal',
    });
  },

  createSession: (title, runType = 'terminal') => {
    const id = generateSessionId();
    set((state) => {
      const nextTitle = title?.trim() || getNextDefaultTitle(state.sessions);
      const newSession: TerminalSession = {
        id,
        title: nextTitle,
        lines: [],
        isRunning: false,
        executionId: null,
        runType,
        abortController: null,
      };
      return {
        sessions: [...state.sessions, newSession],
        ...(runType === 'tests' ? { activeTestSessionId: id } : { activeSessionId: id }),
        drawerTab: runType,
      };
    });
    return id;
  },

  startExecution: (id, command, cwd, controller, workspaceId) => {
    set((state) => ({
      sessions: state.sessions.map((session) =>
        session.id === id
          ? {
              ...session,
              command,
              cwd,
              workspaceId,
              startedAt: Date.now(),
              endedAt: undefined,
              outcome: undefined,
              lines: [{ stream: 'system', chunk: '$ ' + command.join(' ') + '\n' }],
              isRunning: true,
              executionId: null,
              abortController: controller,
            }
          : session
      ),
    }));
  },

  finishExecution: (id, controller, outcome) => {
    set((state) => ({
      sessions: state.sessions.map((session) =>
        session.id === id && session.abortController === controller
          ? {
              ...session,
              outcome,
              endedAt: Date.now(),
              isRunning: false,
              executionId: null,
              abortController: null,
            }
          : session
      ),
    }));
  },

  stopSession: async (id) => {
    const target = get().sessions.find((s) => s.id === id);
    if (!target?.isRunning) return;
    const current = () =>
      get().sessions.find((s) => s.id === id)?.abortController === target.abortController;
    try {
      if (target.executionId) {
        const response = await fetchRuntime(
          '/api/v1/exec/' + encodeURIComponent(target.executionId) + '/kill',
          { method: 'POST' },
          target.workspaceId || undefined
        );
        if (!response.ok)
          throw new Error('Runtime could not stop this process (' + response.status + ').');
        // The existing execution stream reports the final outcome.
      } else if (target.abortController) {
        get().finishExecution(id, target.abortController, {
          kind: 'stopped',
          message: 'Execution cancelled before start was confirmed.',
        });
        target.abortController.abort();
      }
    } catch (error) {
      if (current())
        get().appendLine(id, {
          stream: 'system',
          chunk:
            '[Error] ' +
            (error instanceof Error ? error.message : 'Could not stop the process.') +
            '\n',
        });
    }
  },

  closeSession: (id) => {
    const target = get().sessions.find((s) => s.id === id);
    if (!target) return;

    if (target.abortController) {
      try {
        target.abortController.abort();
      } catch {
        // Ignore abort errors
      }
    }

    if (target.isRunning && target.executionId && typeof fetch === 'function') {
      fetchRuntime(
        `/api/v1/exec/${target.executionId}/kill`,
        {
          method: 'POST',
        },
        target.workspaceId || undefined
      ).catch(() => {
        // Ignore network errors if runtime already exited or is unreachable
      });
    }

    set((state) => {
      const remainingTerminals = state.sessions.filter(
        (s) => s.id !== id && s.runType === 'terminal'
      );
      if (target.runType === 'terminal' && remainingTerminals.length === 0) {
        return {
          sessions: state.sessions.map((session) =>
            session.id === id ? { ...createDefaultSession(), id } : session
          ),
          activeSessionId: id,
        };
      }

      const removedIndex = state.sessions.findIndex((s) => s.id === id);
      const remaining = state.sessions.filter((s) => s.id !== id);
      let nextActiveId = state.activeSessionId;

      if (state.activeSessionId === id) {
        const nearestIndex = Math.min(Math.max(0, removedIndex), remaining.length - 1);
        nextActiveId =
          remaining[nearestIndex]?.runType === 'terminal'
            ? remaining[nearestIndex].id
            : remainingTerminals[0].id;
      }

      return {
        sessions: remaining,
        activeSessionId: nextActiveId,
        activeTestSessionId:
          state.activeTestSessionId === id
            ? ([...remaining].reverse().find((s) => s.runType === 'tests')?.id ?? null)
            : state.activeTestSessionId,
      };
    });
  },

  setActiveSession: (id) =>
    set((state) => {
      const session = state.sessions.find((s) => s.id === id);
      if (!session) return state;
      return session.runType === 'tests' ? { activeTestSessionId: id } : { activeSessionId: id };
    }),

  appendLine: (sessionId, line) =>
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === sessionId ? { ...s, lines: withLine(s.lines, line) } : s
      ),
    })),

  clearSession: (sessionId) =>
    set((state) => ({
      sessions: state.sessions.map((s) => (s.id === sessionId ? { ...s, lines: [] } : s)),
    })),

  setSessionRunning: (sessionId, isRunning, executionId, abortController, workspaceId) =>
    set((state) => ({
      sessions: state.sessions.map((s) => {
        if (s.id !== sessionId) return s;
        return {
          ...s,
          isRunning,
          executionId: executionId !== undefined ? executionId : s.executionId,
          abortController: abortController !== undefined ? abortController : s.abortController,
          workspaceId: workspaceId !== undefined ? workspaceId : s.workspaceId,
        };
      }),
    })),

  setSessionTitle: (sessionId, title) =>
    set((state) => ({
      sessions: state.sessions.map((s) => (s.id === sessionId ? { ...s, title } : s)),
    })),

  setSessionRunType: (sessionId, runType) =>
    set((state) => ({
      sessions: state.sessions.map((s) => (s.id === sessionId ? { ...s, runType } : s)),
    })),

  resetSessions: () => {
    set({
      sessions: [createDefaultSession()],
      activeSessionId: 'default',
      activeTestSessionId: null,
      drawerTab: 'terminal',
      scope: undefined,
    });
  },
}));
