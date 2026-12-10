// Which programs run which files. Every language names the tools it can use, in
// order of preference; the first one found on this computer is used.
//
// A plan is a list of steps: build steps first (a compiler), the program last.
// Nothing here runs anything; see runner.mjs.

import { existsSync, statSync } from 'node:fs';
import path from 'node:path';

const WIN = process.platform === 'win32';
const EXE = WIN ? '.exe' : '';

/**
 * @typedef {{ file: string, cwd: string, outDir: string, args: string[], bins: Record<string, string> }} PlanContext
 * @typedef {{ bin?: string, cmd?: string, args: string[], build?: boolean, open?: string }} Step
 * @typedef {{ needs: string[], plan: (c: PlanContext) => Step[] }} Tool
 * @typedef {{ id: string, language: string, extensions: string[], tools: Tool[], install: string }} Language
 */

const out = (c, name = 'main') => path.join(c.outDir, name + EXE);

/** @type {Language[]} */
export const LANGUAGES = [
  {
    id: 'python',
    language: 'Python',
    extensions: ['py', 'pyw'],
    install: 'Install Python from python.org (tick "Add python.exe to PATH").',
    // The `python` on PATH is the one the user chose; on Windows the py launcher is the fallback
    // (it can point at a Python that has since been removed). Elsewhere `python` may be Python 2.
    tools: (WIN ? ['python', 'py', 'python3'] : ['python3', 'python']).map((b) => ({ needs: [b], plan: (c) => [{ bin: b, args: [...(b === 'py' ? ['-3'] : []), '-u', c.file, ...c.args] }] })),
  },
  {
    id: 'javascript',
    language: 'JavaScript',
    extensions: ['js', 'mjs', 'cjs'],
    install: 'Install Node.js from nodejs.org.',
    tools: [
      { needs: ['node'], plan: (c) => [{ bin: 'node', args: [c.file, ...c.args] }] },
      { needs: ['bun'], plan: (c) => [{ bin: 'bun', args: ['run', c.file, ...c.args] }] },
      { needs: ['deno'], plan: (c) => [{ bin: 'deno', args: ['run', '-A', c.file, ...c.args] }] },
    ],
  },
  {
    id: 'typescript',
    language: 'TypeScript',
    extensions: ['ts', 'mts', 'cts'],
    install: 'Install Node.js 22.7 or newer (or Deno / Bun).',
    tools: [
      { needs: ['node'], plan: (c) => [{ bin: 'node', args: ['--experimental-transform-types', '--disable-warning=ExperimentalWarning', c.file, ...c.args] }] },
      { needs: ['deno'], plan: (c) => [{ bin: 'deno', args: ['run', '-A', c.file, ...c.args] }] },
      { needs: ['bun'], plan: (c) => [{ bin: 'bun', args: ['run', c.file, ...c.args] }] },
    ],
  },
  {
    id: 'java',
    language: 'Java',
    extensions: ['java'],
    install: 'Install a JDK 11 or newer (for example Eclipse Temurin).',
    tools: [{ needs: ['java'], plan: (c) => [{ bin: 'java', args: ['-Dfile.encoding=UTF-8', c.file, ...c.args] }] }],
  },
  {
    id: 'c',
    language: 'C',
    extensions: ['c'],
    install: 'Install GCC (MSYS2 / MinGW-w64 on Windows) or Clang.',
    tools: ['gcc', 'clang'].map((cc) => ({
      needs: [cc],
      plan: (c) => [
        { bin: cc, args: [c.file, '-o', out(c), '-lm'], build: true },
        { cmd: out(c), args: c.args },
      ],
    })),
  },
  {
    id: 'cpp',
    language: 'C++',
    extensions: ['cpp', 'cc', 'cxx', 'c++'],
    install: 'Install G++ (MSYS2 / MinGW-w64 on Windows) or Clang.',
    tools: ['g++', 'clang++'].map((cc) => ({
      needs: [cc],
      plan: (c) => [
        { bin: cc, args: ['-std=c++20', c.file, '-o', out(c)], build: true },
        { cmd: out(c), args: c.args },
      ],
    })),
  },
  {
    id: 'csharp',
    language: 'C#',
    extensions: ['cs'],
    install: 'Install the .NET 10 SDK (runs single .cs files).',
    tools: [{ needs: ['dotnet'], plan: (c) => [{ bin: 'dotnet', args: ['run', c.file, '--', ...c.args] }] }],
  },
  {
    id: 'go',
    language: 'Go',
    extensions: ['go'],
    install: 'Install Go from go.dev.',
    tools: [{ needs: ['go'], plan: (c) => [{ bin: 'go', args: ['run', c.file, ...c.args] }] }],
  },
  {
    id: 'rust',
    language: 'Rust',
    extensions: ['rs'],
    install: 'Install Rust with rustup (rustup.rs).',
    tools: [
      {
        needs: ['rustc'],
        plan: (c) => [
          { bin: 'rustc', args: ['--edition', '2021', '-o', out(c), c.file], build: true },
          { cmd: out(c), args: c.args },
        ],
      },
    ],
  },
  {
    id: 'kotlin',
    language: 'Kotlin',
    extensions: ['kt', 'kts'],
    install: 'Install the Kotlin compiler (kotlinc) and a JDK.',
    tools: [
      {
        needs: ['kotlinc', 'java'],
        plan: (c) =>
          c.file.endsWith('.kts')
            ? [{ bin: 'kotlinc', args: ['-script', c.file, ...c.args] }]
            : [
                { bin: 'kotlinc', args: [c.file, '-include-runtime', '-d', path.join(c.outDir, 'main.jar')], build: true },
                { bin: 'java', args: ['-jar', path.join(c.outDir, 'main.jar'), ...c.args] },
              ],
      },
    ],
  },
  { id: 'ruby', language: 'Ruby', extensions: ['rb'], install: 'Install Ruby (rubyinstaller.org on Windows).', tools: [{ needs: ['ruby'], plan: (c) => [{ bin: 'ruby', args: [c.file, ...c.args] }] }] },
  { id: 'php', language: 'PHP', extensions: ['php'], install: 'Install PHP from php.net.', tools: [{ needs: ['php'], plan: (c) => [{ bin: 'php', args: [c.file, ...c.args] }] }] },
  { id: 'perl', language: 'Perl', extensions: ['pl'], install: 'Install Perl (Strawberry Perl on Windows).', tools: [{ needs: ['perl'], plan: (c) => [{ bin: 'perl', args: [c.file, ...c.args] }] }] },
  {
    id: 'lua',
    language: 'Lua',
    extensions: ['lua'],
    install: 'Install Lua or LuaJIT.',
    tools: ['lua', 'luajit', 'lua54'].map((b) => ({ needs: [b], plan: (c) => [{ bin: b, args: [c.file, ...c.args] }] })),
  },
  { id: 'r', language: 'R', extensions: ['r'], install: 'Install R from cran.r-project.org.', tools: [{ needs: ['Rscript'], plan: (c) => [{ bin: 'Rscript', args: [c.file, ...c.args] }] }] },
  { id: 'julia', language: 'Julia', extensions: ['jl'], install: 'Install Julia from julialang.org.', tools: [{ needs: ['julia'], plan: (c) => [{ bin: 'julia', args: [c.file, ...c.args] }] }] },
  { id: 'swift', language: 'Swift', extensions: ['swift'], install: 'Install Swift from swift.org.', tools: [{ needs: ['swift'], plan: (c) => [{ bin: 'swift', args: [c.file, ...c.args] }] }] },
  { id: 'dart', language: 'Dart', extensions: ['dart'], install: 'Install the Dart SDK from dart.dev.', tools: [{ needs: ['dart'], plan: (c) => [{ bin: 'dart', args: ['run', c.file, ...c.args] }] }] },
  {
    id: 'scala',
    language: 'Scala',
    extensions: ['scala', 'sc'],
    install: 'Install Scala 3 (scala-cli) from scala-lang.org.',
    tools: ['scala-cli', 'scala'].map((b) => ({ needs: [b], plan: (c) => [{ bin: b, args: ['run', c.file, '--', ...c.args] }] })),
  },
  { id: 'haskell', language: 'Haskell', extensions: ['hs'], install: 'Install GHC with GHCup.', tools: [{ needs: ['runghc'], plan: (c) => [{ bin: 'runghc', args: [c.file, ...c.args] }] }] },
  { id: 'elixir', language: 'Elixir', extensions: ['ex', 'exs'], install: 'Install Elixir from elixir-lang.org.', tools: [{ needs: ['elixir'], plan: (c) => [{ bin: 'elixir', args: [c.file, ...c.args] }] }] },
  { id: 'fsharp', language: 'F# script', extensions: ['fsx'], install: 'Install the .NET SDK.', tools: [{ needs: ['dotnet'], plan: (c) => [{ bin: 'dotnet', args: ['fsi', c.file, ...c.args] }] }] },
  { id: 'groovy', language: 'Groovy', extensions: ['groovy'], install: 'Install Groovy from groovy-lang.org.', tools: [{ needs: ['groovy'], plan: (c) => [{ bin: 'groovy', args: [c.file, ...c.args] }] }] },
  { id: 'ocaml', language: 'OCaml', extensions: ['ml'], install: 'Install OCaml with opam.', tools: [{ needs: ['ocaml'], plan: (c) => [{ bin: 'ocaml', args: [c.file, ...c.args] }] }] },
  { id: 'zig', language: 'Zig', extensions: ['zig'], install: 'Install Zig from ziglang.org.', tools: [{ needs: ['zig'], plan: (c) => [{ bin: 'zig', args: ['run', c.file, '--', ...c.args] }] }] },
  { id: 'nim', language: 'Nim', extensions: ['nim'], install: 'Install Nim from nim-lang.org.', tools: [{ needs: ['nim'], plan: (c) => [{ bin: 'nim', args: ['r', '--hints:off', c.file, ...c.args] }] }] },
  { id: 'bash', language: 'Shell script', extensions: ['sh', 'bash'], install: WIN ? 'Install Git for Windows (it includes Git Bash).' : 'bash is part of the system.', tools: [{ needs: ['bash'], plan: (c) => [{ bin: 'bash', args: [c.file, ...c.args] }] }] },
  {
    id: 'powershell',
    language: 'PowerShell',
    extensions: ['ps1'],
    install: 'Install PowerShell 7 (pwsh).',
    tools: ['pwsh', 'powershell'].map((b) => ({ needs: [b], plan: (c) => [{ bin: b, args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', c.file, ...c.args] }] })),
  },
  ...(WIN ? [{ id: 'batch', language: 'Batch file', extensions: ['bat', 'cmd'], install: 'Part of Windows.', tools: [{ needs: ['cmd'], plan: (c) => [{ bin: 'cmd', args: ['/d', '/c', c.file, ...c.args] }] }] }] : []),
  { id: 'html', language: 'Web page', extensions: ['html', 'htm', 'svg'], install: 'Opens in your default browser.', tools: [{ needs: [], plan: (c) => [{ open: c.file, args: [] }] }] },
];

export function languageFor(file) {
  const ext = path.extname(file).slice(1).toLowerCase();
  return LANGUAGES.find((l) => l.extensions.includes(ext)) ?? null;
}

// ---- Finding programs -----------------------------------------------------------------

/** Places programs live that GUI apps often do not have on their PATH. */
function extraDirs() {
  if (WIN) {
    const pf = process.env.ProgramFiles ?? 'C:\\Program Files';
    const local = process.env.LOCALAPPDATA ?? '';
    return [path.join(pf, 'Git', 'bin'), path.join(pf, 'nodejs'), path.join(pf, 'dotnet'), path.join(local, 'Programs', 'Python', 'Launcher'), 'C:\\msys64\\ucrt64\\bin', 'C:\\msys64\\mingw64\\bin'];
  }
  const home = process.env.HOME ?? '';
  return ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', path.join(home, '.cargo', 'bin'), path.join(home, '.local', 'bin'), path.join(home, '.deno', 'bin'), path.join(home, '.bun', 'bin'), path.join(home, '.ghcup', 'bin')];
}

export function searchPath() {
  const own = (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter).filter(Boolean);
  return [...new Set([...own, ...extraDirs()])];
}

const cache = new Map();

/** Full path of a program, or null. Windows' "install Python from the Store" stubs do not count. */
export function which(bin) {
  if (cache.has(bin)) return cache.get(bin);
  const exts = WIN ? ['.exe', '.com', '.cmd', '.bat'] : [''];
  let found = null;
  // Git's own bash first on Windows: System32\bash.exe is WSL, which cannot see Windows paths the same way.
  const dirs = WIN && bin === 'bash' ? [path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin'), ...searchPath()] : searchPath();
  outer: for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, bin + ext);
      if (WIN && /\\WindowsApps\\/i.test(candidate) && /^python/i.test(bin)) continue;
      try {
        if (existsSync(candidate) && statSync(candidate).isFile()) {
          found = candidate;
          break outer;
        }
      } catch {
        /* unreadable folder on PATH */
      }
    }
  }
  cache.set(bin, found);
  return found;
}

export function forgetFound() {
  cache.clear();
}

/** A virtual environment next to the project, which `python` should come from. */
export function projectPython(cwd, fileDir) {
  const names = WIN ? ['.venv\\Scripts\\python.exe', 'venv\\Scripts\\python.exe', 'env\\Scripts\\python.exe'] : ['.venv/bin/python', 'venv/bin/python', 'env/bin/python'];
  for (const dir of [fileDir, cwd]) for (const n of names) if (existsSync(path.join(dir, n))) return path.join(dir, n);
  return null;
}

/** The first tool of a language whose programs are all present. */
export function pickTool(language) {
  for (const tool of language.tools) {
    const bins = {};
    let ok = true;
    for (const b of tool.needs) {
      const p = which(b);
      if (!p) {
        ok = false;
        break;
      }
      bins[b] = p;
    }
    if (ok) return { tool, bins };
  }
  return null;
}
