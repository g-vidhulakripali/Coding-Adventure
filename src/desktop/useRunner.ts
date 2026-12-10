import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProjectSource } from '../core/repository/types';
import { desktop, ensureOnDisk, splitArgs } from './bridge';
import { appendOutput, type OutputLine, type RunContext } from './terminalText';

export interface RunState {
  readonly status: 'idle' | 'preparing' | 'running' | 'finished';
  readonly runId: string | null;
  readonly path: string | null;
  readonly lines: readonly OutputLine[];
  readonly context: RunContext | null;
  readonly exit: { readonly code: number | null; readonly signal: string | null; readonly ms: number } | null;
}

const IDLE: RunState = { status: 'idle', runId: null, path: null, lines: [], context: null, exit: null };

/** One program at a time per workspace: start, feed input, stop, and its output. */
export function useRunner(project: ProjectSource | null, beforeRun: () => Promise<void>) {
  const [state, setState] = useState<RunState>(IDLE);
  const current = useRef<string | null>(null);
  const startedAt = useRef(0);
  const before = useRef(beforeRun);
  before.current = beforeRun;

  useEffect(() => {
    if (!desktop) return;
    return desktop.onRunEvent((e) => {
      if (e.runId !== current.current) return;
      if (e.kind === 'exit') {
        current.current = null;
        setState((s) => ({ ...s, status: 'finished', exit: { code: e.code, signal: e.signal, ms: performance.now() - startedAt.current } }));
      } else setState((s) => ({ ...s, lines: appendOutput(s.lines, e.kind, e.text) }));
    });
  }, []);

  // Leaving the project stops what it started.
  useEffect(
    () => () => {
      if (current.current) void desktop?.stop(current.current);
    },
    [],
  );

  const run = useCallback(
    async (path: string, argLine: string) => {
      if (!desktop || !project) return;
      if (current.current) await desktop.stop(current.current);
      const runId = crypto.randomUUID();
      current.current = runId;
      startedAt.current = performance.now();
      setState({ status: 'preparing', runId, path, lines: [{ kind: 'info', text: `Preparing ${path}…`, done: true }], context: null, exit: null });
      try {
        await before.current();
        await ensureOnDisk(project);
        const started = await desktop.run({ runId, projectId: project.id, path, args: splitArgs(argLine) });
        if (current.current !== runId) return;
        if (!started.ok) {
          current.current = null;
          setState((s) => ({ ...s, status: 'finished', lines: appendOutput([], 'stderr', `${started.message}\n`), exit: { code: null, signal: null, ms: 0 } }));
          return;
        }
        startedAt.current = performance.now();
        const context: RunContext = { root: started.root, prefix: started.prefix, windows: desktop.platform === 'win32' };
        setState((s) => ({ ...s, status: s.status === 'finished' ? 'finished' : 'running', context, lines: appendOutput([], 'command', `${started.command}\n`).concat(s.lines.slice(1)) }));
      } catch (err) {
        if (current.current !== runId) return;
        current.current = null;
        setState((s) => ({ ...s, status: 'finished', lines: appendOutput(s.lines, 'stderr', `${err instanceof Error ? err.message : String(err)}\n`), exit: { code: null, signal: null, ms: 0 } }));
      }
    },
    [project],
  );

  const stop = useCallback(() => {
    if (current.current) void desktop?.stop(current.current);
  }, []);

  /** Sends a line to the program; null closes its input (end of file). */
  const send = useCallback((text: string | null) => {
    if (!current.current || !desktop) return;
    void desktop.input(current.current, text === null ? null : `${text}\n`);
    if (text !== null) setState((s) => ({ ...s, lines: appendOutput(s.lines, 'info', `${text}\n`) }));
  }, []);

  const clear = useCallback(() => setState((s) => ({ ...s, lines: [] })), []);

  return { state, run, stop, send, clear };
}

export type Runner = ReturnType<typeof useRunner>;
