// Runs a project file with the program installed for its language, streaming its
// output to the window. Only ever started by the user (Run button / F5).

import { spawn, execFile } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { LANGUAGES, languageFor, pickTool, projectPython, which, forgetFound } from './toolchains.mjs';

const WIN = process.platform === 'win32';
const BUILD_ROOT = path.join(os.tmpdir(), 'code-playground-build');

/** @type {Map<string, { child: import('node:child_process').ChildProcess | null, stopped: boolean, outDir: string }>} */
const runs = new Map();

/** Every language, with the program that would run it here (or how to get one). */
export async function listToolchains(refresh) {
  if (refresh) forgetFound();
  return Promise.all(
    LANGUAGES.map(async (l) => {
      const picked = pickTool(l);
      const main = picked ? Object.values(picked.bins)[0] : null;
      return {
        id: l.id,
        language: l.language,
        extensions: l.extensions,
        install: l.install,
        tool: picked ? { name: picked.tool.needs.join(' + ') || 'default app', path: main ?? '', version: main ? await version(main) : '' } : null,
      };
    }),
  );
}

function version(bin) {
  return new Promise((resolve) => {
    const name = path.basename(bin).toLowerCase();
    if (/^(cmd|powershell)(\.exe)?$/.test(name)) return resolve('');
    const args = /^java/.test(name) ? ['-version'] : /^go(\.exe)?$/.test(name) ? ['version'] : ['--version'];
    try {
      const { file, args: a, opts } = command(bin, args);
      execFile(file, a, { ...opts, timeout: 4000, windowsHide: true }, (_err, stdout, stderr) => {
        const first = `${stdout || ''}\n${stderr || ''}`.split(/\r?\n/).map((s) => s.trim()).find(Boolean) ?? '';
        resolve(first.slice(0, 120));
      });
    } catch {
      resolve('');
    }
  });
}

/** .cmd/.bat programs cannot be started directly on Windows; they go through cmd.exe with every argument quoted. */
function command(bin, args) {
  if (WIN && /\.(cmd|bat)$/i.test(bin)) {
    if ([bin, ...args].some((a) => a.includes('"'))) throw new Error('An argument contains a double quote, which cannot be passed to a .cmd program safely.');
    const line = [bin, ...args].map((a) => `"${a}"`).join(' ');
    return { file: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], opts: { windowsVerbatimArguments: true } };
  }
  return { file: bin, args, opts: {} };
}

/**
 * Starts a run. `send` receives { kind: 'stdout' | 'stderr' | 'info' | 'exit', ... } events.
 * Resolves with the command line once it has started, or a message saying why it cannot.
 */
export async function startRun({ runId, file, cwd, args }, send, openPath) {
  const language = languageFor(file);
  if (!language) return { ok: false, message: `There is no runner for “${path.extname(file) || path.basename(file)}” files yet. See the Toolchains tab for what can run.` };
  let steps;
  const outDir = path.join(BUILD_ROOT, runId);
  const venv = language.id === 'python' ? projectPython(cwd, path.dirname(file)) : null;
  if (venv) steps = [{ cmd: venv, args: ['-u', file, ...args] }];
  else {
    const picked = pickTool(language);
    if (!picked) return { ok: false, message: `No ${language.language} toolchain was found on this computer. ${language.install} Then press “refresh” in the Toolchains tab.` };
    steps = picked.tool.plan({ file, cwd, outDir, args, bins: picked.bins }).map((s) => (s.bin ? { ...s, cmd: picked.bins[s.bin] ?? which(s.bin) } : s));
  }

  if (steps[0]?.open) {
    const error = await openPath(steps[0].open);
    if (error) return { ok: false, message: error };
    send({ runId, kind: 'info', text: `Opened ${path.basename(file)} in your default app.\n` });
    send({ runId, kind: 'exit', code: 0, signal: null });
    return { ok: true, command: `open ${file}` };
  }

  mkdirSync(outDir, { recursive: true });
  const state = { child: null, stopped: false, outDir };
  runs.set(runId, state);
  const show = (s) => [s.cmd, ...s.args].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ');
  void (async () => {
    let code = null;
    let signal = null;
    for (const step of steps) {
      if (state.stopped) break;
      if (step.build) send({ runId, kind: 'info', text: `Building: ${show(step)}\n` });
      const result = await spawnStep(runId, step, cwd, state, send);
      code = result.code;
      signal = result.signal;
      if (result.error) {
        send({ runId, kind: 'stderr', text: `${result.error}\n` });
        break;
      }
      if (step.build && code !== 0) {
        send({ runId, kind: 'info', text: 'The build failed, so the program was not run.\n' });
        break;
      }
    }
    runs.delete(runId);
    try {
      rmSync(outDir, { recursive: true, force: true });
    } catch {
      /* a program may still hold its file open; the temp folder is cleaned by the system */
    }
    send({ runId, kind: 'exit', code, signal: state.stopped ? 'stopped' : signal });
  })();
  return { ok: true, command: show(steps[steps.length - 1]) };
}

function spawnStep(runId, step, cwd, state, send) {
  return new Promise((resolve) => {
    let child;
    try {
      const { file, args, opts } = command(step.cmd, step.args);
      child = spawn(file, args, {
        ...opts,
        cwd,
        windowsHide: true,
        env: { ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', NO_COLOR: '1', FORCE_COLOR: '0' },
        stdio: ['pipe', 'pipe', 'pipe'],
        // Elsewhere a run gets its own process group, so Stop ends everything it started.
        detached: !WIN,
      });
    } catch (err) {
      resolve({ code: null, signal: null, error: err instanceof Error ? err.message : String(err) });
      return;
    }
    state.child = child;
    // Output is batched so a chatty program cannot flood the window.
    const pending = { stdout: '', stderr: '' };
    let timer = null;
    const flush = () => {
      timer = null;
      for (const kind of /** @type {const} */ (['stdout', 'stderr'])) {
        if (pending[kind]) send({ runId, kind, text: pending[kind] });
        pending[kind] = '';
      }
    };
    for (const kind of /** @type {const} */ (['stdout', 'stderr'])) {
      let decoder = null;
      child[kind].on('data', (chunk) => {
        // Some Windows programs (the py launcher, cmd's built-ins) write UTF-16 when their output is a pipe.
        decoder ??= new StringDecoder(chunk.length >= 2 && chunk[0] !== 0 && chunk[1] === 0 ? 'utf16le' : 'utf8');
        pending[kind] += decoder.write(chunk);
        timer ??= setTimeout(flush, 30);
      });
    }
    child.stdin.on('error', () => undefined);
    let failed = null;
    child.on('error', (err) => {
      failed = err.code === 'ENOENT' ? `Could not start ${step.cmd}: the program was not found.` : err.message;
    });
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      flush();
      state.child = null;
      resolve({ code, signal, error: failed });
    });
  });
}

export function writeInput(runId, text) {
  const child = runs.get(runId)?.child;
  if (!child?.stdin || child.stdin.destroyed) return false;
  if (text === null) child.stdin.end();
  else child.stdin.write(text);
  return true;
}

export function stopRun(runId) {
  const state = runs.get(runId);
  if (!state) return;
  state.stopped = true;
  killTree(state.child);
}

export function stopAll() {
  for (const id of [...runs.keys()]) stopRun(id);
}

function killTree(child) {
  if (!child || child.exitCode !== null || child.pid === undefined) return;
  if (WIN) {
    // Compilers and launchers (py.exe, dotnet, go run) start children of their own: end the whole tree.
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => undefined);
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      child.kill('SIGTERM');
    }
  }
}
