import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Icon } from '../components/common/Icon';
import { desktop, type Toolchain } from './bridge';
import { linkify, type OutputLine, type RunContext } from './terminalText';
import type { Runner } from './useRunner';
import './TerminalPanel.css';

export type TerminalTab = 'output' | 'toolchains';

export interface TerminalPanelProps {
  readonly runner: Runner;
  readonly filePath: string | null;
  readonly files: ReadonlySet<string>;
  readonly tab: TerminalTab;
  readonly onTab: (tab: TerminalTab) => void;
  readonly height: number;
  readonly onHeight: (px: number) => void;
  readonly args: string;
  readonly onArgs: (args: string) => void;
  readonly onRun: () => void;
  readonly onOpen: (path: string, line: number) => void;
  readonly onClose: () => void;
}

/** The bottom dock of the desktop app: program output and input, and which languages can run here. */
export function TerminalPanel({ runner, filePath, files, tab, onTab, height, onHeight, args, onArgs, onRun, onOpen, onClose }: TerminalPanelProps) {
  const { state, stop, send, clear } = runner;
  const busy = state.status === 'preparing' || state.status === 'running';
  const name = filePath?.split('/').pop() ?? null;

  const drag = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const start = height;
    const move = (ev: PointerEvent) => onHeight(clampHeight(start + startY - ev.clientY));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <section className="terminal-panel" style={{ height }} aria-label="Terminal">
      <div
        className="terminal-panel__grip"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize terminal"
        tabIndex={0}
        onPointerDown={drag}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp') onHeight(clampHeight(height + 24));
          if (e.key === 'ArrowDown') onHeight(clampHeight(height - 24));
        }}
        onDoubleClick={() => onHeight(260)}
      />
      <header className="terminal-panel__header">
        <div className="seg" role="tablist" aria-label="Terminal views">
          {(['output', 'toolchains'] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => onTab(t)}>
              {t === 'output' ? 'terminal' : 'toolchains'}
            </button>
          ))}
        </div>
        {tab === 'output' ? (
          <>
            <button type="button" className="btn btn--primary terminal-panel__run" onClick={onRun} disabled={!filePath} title="Run the open file (F5)">
              <Icon name="play" /> run {name ?? ''}
            </button>
            <input
              className="terminal-panel__args"
              value={args}
              onChange={(e) => onArgs(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && onRun()}
              placeholder="arguments"
              aria-label="Program arguments"
              spellCheck={false}
            />
            <button type="button" className="btn btn--ghost" onClick={stop} disabled={!busy} title="Stop (Shift+F5)">
              <span className="terminal-panel__stop" aria-hidden="true" /> stop
            </button>
            <button type="button" className="btn btn--ghost" onClick={clear} disabled={state.lines.length === 0}>
              clear
            </button>
            <span className="terminal-panel__status" role="status">
              {statusText(state.status, state.exit, state.path)}
            </span>
          </>
        ) : null}
        <button type="button" className="btn btn--icon btn--ghost terminal-panel__close" onClick={onClose} title="Hide terminal (Ctrl+`)" aria-label="Hide terminal">
          <Icon name="close" />
        </button>
      </header>
      {tab === 'output' ? (
        <Output lines={state.lines} context={state.context} files={files} onOpen={onOpen} running={state.status === 'running'} onSend={send} />
      ) : (
        <Toolchains />
      )}
    </section>
  );
}

const clampHeight = (px: number) => Math.min(Math.max(px, 120), Math.round(window.innerHeight * 0.75));

function statusText(status: Runner['state']['status'], exit: Runner['state']['exit'], path: string | null): string {
  switch (status) {
    case 'idle':
      return 'Press F5 to run the open file.';
    case 'preparing':
      return 'preparing…';
    case 'running':
      return `running ${path ?? ''}`;
    case 'finished':
      if (!exit) return 'finished';
      if (exit.signal === 'stopped') return 'stopped';
      if (exit.code === null) return 'could not run';
      return `exited with code ${exit.code}${exit.ms ? ` · ${formatMs(exit.ms)}` : ''}`;
  }
}

const formatMs = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`);

function Output({ lines, context, files, onOpen, running, onSend }: { lines: readonly OutputLine[]; context: RunContext | null; files: ReadonlySet<string>; onOpen: (path: string, line: number) => void; running: boolean; onSend: (text: string | null) => void }) {
  const box = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  const [input, setInput] = useState('');
  useLayoutEffect(() => {
    if (follow.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines]);
  const rendered = useMemo(
    () =>
      lines.map((line, i) => (
        <div key={i} className={`terminal-line terminal-line--${line.kind}`}>
          {linkify(line.text, context, files).map((seg, j) =>
            seg.target ? (
              <button key={j} type="button" className="terminal-link" onClick={() => onOpen(seg.target!.path, seg.target!.line)} title={`Open ${seg.target.path} at line ${seg.target.line}`}>
                {seg.text}
              </button>
            ) : (
              <span key={j}>{seg.text}</span>
            ),
          )}
          {line.text === '' ? '​' : null}
        </div>
      )),
    [lines, context, files, onOpen],
  );
  return (
    <div className="terminal-panel__output">
      <pre
        ref={box}
        className="terminal-panel__text"
        tabIndex={0}
        aria-label="Program output"
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {lines.length === 0 ? <span className="terminal-panel__hint">Output of the program appears here. Locations in errors can be clicked.</span> : rendered}
      </pre>
      <form
        className="terminal-panel__input"
        onSubmit={(e) => {
          e.preventDefault();
          onSend(input);
          setInput('');
        }}
      >
        <span aria-hidden="true">&gt;</span>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'd' && e.ctrlKey) {
              e.preventDefault();
              onSend(null);
            }
          }}
          disabled={!running}
          placeholder={running ? 'Input for the program: Enter sends a line, Ctrl+D ends input' : 'Input is available while a program runs'}
          aria-label="Input for the running program"
          spellCheck={false}
        />
      </form>
    </div>
  );
}

function Toolchains() {
  const [list, setList] = useState<readonly Toolchain[] | null>(null);
  const [loading, setLoading] = useState(false);
  const load = (refresh: boolean) => {
    if (!desktop) return;
    setLoading(true);
    desktop
      .toolchains(refresh)
      .then(setList)
      .finally(() => setLoading(false));
  };
  useEffect(() => load(false), []);
  const found = list?.filter((t) => t.tool).length ?? 0;
  return (
    <div className="terminal-panel__toolchains">
      <p className="terminal-panel__summary">
        {list ? `${found} of ${list.length} languages can run on this computer. Code runs with the programs installed here; nothing is downloaded.` : 'Looking for installed languages…'}
        <button type="button" className="btn btn--ghost" onClick={() => load(true)} disabled={loading}>
          {loading ? 'looking…' : 'refresh'}
        </button>
      </p>
      {list ? (
        <table className="toolchains">
          <thead>
            <tr>
              <th>Language</th>
              <th>Files</th>
              <th>Runs with</th>
            </tr>
          </thead>
          <tbody>
            {list.map((t) => (
              <tr key={t.id} className={t.tool ? '' : 'is-missing'}>
                <td>{t.language}</td>
                <td className="toolchains__ext">{t.extensions.map((e) => `.${e}`).join(' ')}</td>
                <td>
                  {t.tool ? (
                    <span title={t.tool.path}>
                      <span className="toolchains__ok">✓</span> {t.tool.name} {t.tool.version ? <span className="toolchains__version">· {t.tool.version}</span> : null}
                    </span>
                  ) : (
                    <span className="toolchains__missing">not found · {t.install}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}
