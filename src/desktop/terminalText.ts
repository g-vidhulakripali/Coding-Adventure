/**
 * Program output as lines, and the places in it that point at project files
 * (tracebacks, compiler errors), so they can be opened with a click.
 */

export type OutputKind = 'stdout' | 'stderr' | 'info' | 'command';

export interface OutputLine {
  readonly kind: OutputKind;
  readonly text: string;
  /** False while the program may still add to this line. */
  readonly done: boolean;
}

export const MAX_LINES = 10_000;

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g;

/** Appends a chunk of output. Colour codes are dropped; a carriage return keeps only what follows it. */
export function appendOutput(lines: readonly OutputLine[], kind: OutputKind, chunk: string): OutputLine[] {
  const parts = chunk.replace(ANSI, '').split('\n');
  const out = lines.slice();
  parts.forEach((raw, i) => {
    const isLast = i === parts.length - 1;
    if (isLast && raw === '') {
      // The chunk ended with a newline: the line before is complete.
      return;
    }
    const prev = out[out.length - 1];
    const text = clean(raw);
    if (i === 0 && prev && !prev.done && prev.kind === kind) out[out.length - 1] = { kind, text: overwrite(prev.text, raw), done: !isLast };
    else out.push({ kind, text, done: !isLast });
  });
  // Mark the final line complete when the chunk ended with a newline.
  if (parts.length > 1 && parts[parts.length - 1] === '') {
    const last = out[out.length - 1];
    if (last && !last.done) out[out.length - 1] = { ...last, done: true };
  }
  return out.length > MAX_LINES ? out.slice(out.length - MAX_LINES) : out;
}

function clean(raw: string): string {
  const text = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
  const cr = text.lastIndexOf('\r');
  return cr === -1 ? text : text.slice(cr + 1);
}

function overwrite(previous: string, raw: string): string {
  const text = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
  return text.includes('\r') ? clean(text) : previous + text;
}

// ---- Links to project files -----------------------------------------------------------

export interface RunContext {
  /** Folder (on disk) holding the project files whose path starts with `prefix`. */
  readonly root: string;
  readonly prefix: string;
  readonly windows: boolean;
}

export interface Segment {
  readonly text: string;
  readonly target?: { readonly path: string; readonly line: number };
}

const PATTERNS: readonly RegExp[] = [
  // Python: File "C:\x\app.py", line 12
  /File "([^"]+)", line (\d+)/g,
  // C#: in C:\x\Program.cs:line 12
  /((?:[A-Za-z]:)?[^\s:"'()<>,]*[^\s:"'()<>,.]\.[A-Za-z0-9+]+):line (\d+)/g,
  // MSVC / Visual Studio: app.cpp(12,5)
  /((?:[A-Za-z]:)?[^\s:"'()<>,]*[^\s:"'()<>,.]\.[A-Za-z0-9+]+)\((\d+)(?:,\d+)?\)/g,
  // GCC, Node, Go, Rust, Java and most others: path/to/file.ext:12(:5)
  /((?:[A-Za-z]:)?[^\s:"'()<>,]*[^\s:"'()<>,.]\.[A-Za-z0-9+]+):(\d+)/g,
];

const rootPatterns = new Map<string, RegExp>();

/**
 * Paths inside the project folder, found by the folder itself, so they may contain spaces
 * (C:\Users\Jane Doe\…). The other patterns stop at a space.
 */
function rootPattern(ctx: RunContext): RegExp {
  const key = `${ctx.windows}|${ctx.root}`;
  let re = rootPatterns.get(key);
  if (!re) {
    const root = ctx.root
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\/** Splits a line of output into text and links to project files. */'))
      .join('[\\\\/]');
    re = new RegExp(`((?:file:///?)?${root}[\\\\/][^"'()<>|*?\\r\\n]*?\\.[A-Za-z0-9+]+)(?::(\\d+)|", line (\\d+)|:line (\\d+)|\\((\\d+))`, ctx.windows ? 'gi' : 'g');
    rootPatterns.set(key, re);
  }
  return re;
}

/** Splits a line of output into text and links to project files. */
export function linkify(text: string, ctx: RunContext | null, files: ReadonlySet<string>): Segment[] {
  if (!ctx || text.length > 2000) return [{ text }];
  const found: Array<{ start: number; end: number; path: string; line: number }> = [];
  for (const re of [rootPattern(ctx), ...PATTERNS]) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const start = m.index + m[0].indexOf(m[1]!);
      const end = m.index + m[0].length;
      if (found.some((f) => start < f.end && end > f.start)) continue;
      const path = toProjectPath(m[1]!, ctx, files);
      const line = Number(m.slice(2).find((g) => g !== undefined));
      if (path && line > 0) found.push({ start, end, path, line });
    }
  }
  if (found.length === 0) return [{ text }];
  found.sort((a, b) => a.start - b.start);
  const out: Segment[] = [];
  let at = 0;
  for (const f of found) {
    if (f.start > at) out.push({ text: text.slice(at, f.start) });
    out.push({ text: text.slice(f.start, f.end), target: { path: f.path, line: f.line } });
    at = f.end;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

/** The project path a file named in the output refers to, or null when it is not a project file. */
export function toProjectPath(raw: string, ctx: RunContext, files: ReadonlySet<string>): string | null {
  let name = raw.replace(/^file:\/\/\/?/, '').replace(/\\/g, '/');
  if (ctx.windows && /^\/[A-Za-z]:\//.test(name)) name = name.slice(1);
  const root = ctx.root.replace(/\\/g, '/').replace(/\/+$/, '');
  const same = (a: string, b: string) => (ctx.windows ? a.toLowerCase() === b.toLowerCase() : a === b);
  let rel: string | null = null;
  if (/^[A-Za-z]:\//.test(name) || name.startsWith('/')) {
    if (name.length > root.length && same(name.slice(0, root.length), root) && name[root.length] === '/') rel = name.slice(root.length + 1);
    else return null;
  } else rel = name;
  const parts: string[] = [];
  for (const p of rel.split('/')) {
    if (p === '' || p === '.') continue;
    if (p === '..') {
      if (parts.pop() === undefined) return null;
    } else parts.push(p);
  }
  const candidate = ctx.prefix + parts.join('/');
  if (files.has(candidate)) return candidate;
  if (ctx.windows) for (const f of files) if (f.toLowerCase() === candidate.toLowerCase()) return f;
  // A bare file name (Java prints "Main.java:5"): only when exactly one project file has that name.
  if (parts.length === 1) {
    const matches = [...files].filter((f) => f === parts[0] || f.endsWith(`/${parts[0]}`));
    if (matches.length === 1) return matches[0]!;
  }
  return null;
}
