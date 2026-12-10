// Code Playground desktop: the web app in its own window, plus what a browser
// cannot do: open folders where they are, save edits back to disk, and run code
// with the languages installed on this computer.
//
// The page is served from app://bundle/ (a private, secure origin), never from
// file://, so its workers, IndexedDB and content policy behave as on the web.

import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { listToolchains, startRun, stopAll, stopRun, writeInput } from './runner.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(HERE, '..', 'dist');
const DEV_URL = process.env.ELECTRON_START_URL ?? null;
const ORIGIN = 'app://bundle';

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true } }]);

if (!app.requestSingleInstanceLock()) app.quit();

// ---- Files served to the page ---------------------------------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const inside = (root, target) => {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** Folders the user picked in this session, by an unguessable token. Only these are readable by the page. */
const picked = new Map();

async function serve(request) {
  const url = new URL(request.url);
  if (url.host !== 'bundle') return new Response('Not found', { status: 404 });
  const pathname = decodeURIComponent(url.pathname);
  const disk = /^\/__disk\/([0-9a-f-]{36})\/(.+)$/.exec(pathname);
  if (disk) {
    const root = picked.get(disk[1]);
    const file = root ? path.resolve(root, disk[2]) : null;
    if (!file || !inside(root, file)) return new Response('Not found', { status: 404 });
    try {
      const s = await stat(file);
      if (!s.isFile()) throw new Error('not a file');
      return new Response(Readable.toWeb(createReadStream(file)), { headers: { 'content-type': 'application/octet-stream', 'content-length': String(s.size), 'access-control-allow-origin': '*' } });
    } catch {
      return new Response('Not found', { status: 404, headers: { 'access-control-allow-origin': '*' } });
    }
  }
  const file = path.resolve(DIST, `.${pathname === '/' ? '/index.html' : pathname}`);
  if (!inside(DIST, file)) return new Response('Not found', { status: 404 });
  try {
    const body = await readFile(file);
    return new Response(body, { headers: { 'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream' } });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}

// ---- Projects on disk -----------------------------------------------------------------

/** Kept in step with src/core/import/limits.ts: tool and cache folders are not imported. */
const LEFT_OUT = new Set(['.git', '.hg', '.svn', 'node_modules', '__pycache__', 'venv', 'site-packages', '.mypy_cache', '.pytest_cache', '.ruff_cache', '.ipynb_checkpoints', '.tox', '.nox', '.eggs', '.cache', '__MACOSX']);
const isLeftOut = (name) => LEFT_OUT.has(name) || name.startsWith('.venv');
const MAX_FILES = 20_001;

async function listFolder(root) {
  const name = path.basename(root) || 'drive';
  const files = [];
  const unopened = [];
  const walk = async (dir, rel) => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (files.length >= MAX_FILES) return;
      const r = rel ? `${rel}/${e.name}` : e.name;
      // Links are not followed: they could lead out of the project.
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (isLeftOut(e.name)) unopened.push(`${name}/${r}`);
        else await walk(path.join(dir, e.name), r);
      } else if (e.isFile()) {
        try {
          files.push({ path: `${name}/${r}`, rel: r, size: (await stat(path.join(dir, e.name))).size });
        } catch {
          /* vanished while listing */
        }
      }
    }
  };
  await walk(root, '');
  return { name, files, unopened };
}

const LINKS_FILE = () => path.join(app.getPath('userData'), 'project-links.json');
let links = null;
function readLinks() {
  if (links) return links;
  try {
    links = JSON.parse(readFileSync(LINKS_FILE(), 'utf8'));
  } catch {
    links = {};
  }
  return links;
}
function saveLinks() {
  writeFileSync(LINKS_FILE(), JSON.stringify(links ?? {}, null, 2));
}

/** Copies of projects that are not linked to a folder (the sample, ZIPs), written so they can run. */
const copies = new Map();
const copyDir = (id) => path.join(app.getPath('userData'), 'workspaces', id.replace(/[^\w.-]/g, '_'));

/** Where a project's files are on disk: `root` holds the files whose project path starts with `prefix`. */
function locate(projectId) {
  const link = readLinks()[projectId];
  if (link && existsSync(link.root)) return { root: link.root, prefix: link.top ? `${link.top}/` : '', linked: true };
  const copy = copies.get(projectId);
  if (copy) return { root: copy.top ? path.join(copy.dir, copy.top) : copy.dir, prefix: copy.top ? `${copy.top}/` : '', linked: false };
  return null;
}

function diskPath(loc, projectPath) {
  if (typeof projectPath !== 'string' || !projectPath.startsWith(loc.prefix)) return null;
  const file = path.resolve(loc.root, projectPath.slice(loc.prefix.length));
  return inside(loc.root, file) ? file : null;
}

// ---- Messages from the page -----------------------------------------------------------

/** Only our own page may ask for anything. */
function trusted(event) {
  const url = event.senderFrame?.url ?? '';
  return url.startsWith(`${ORIGIN}/`) || (DEV_URL !== null && url.startsWith(DEV_URL));
}
function handle(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!trusted(event)) throw new Error('Refused: not the Code Playground window.');
    return fn(event, ...args);
  });
}

handle('desktop:pick-folder', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(win, { title: 'Open a project folder', properties: ['openDirectory'] });
  if (result.canceled || !result.filePaths[0]) return null;
  const root = result.filePaths[0];
  const token = randomUUID();
  picked.set(token, root);
  const listing = await listFolder(root);
  return { token, root, base: `${ORIGIN}/__disk/${token}/`, ...listing };
});

handle('desktop:link-project', (_e, projectId, token) => {
  const root = picked.get(token);
  if (!root || typeof projectId !== 'string') return false;
  readLinks()[projectId] = { root, top: path.basename(root) || 'drive', linkedAt: Date.now() };
  saveLinks();
  return true;
});

handle('desktop:unlink-project', (_e, projectId) => {
  if (readLinks()[projectId]) {
    delete links[projectId];
    saveLinks();
  }
  const copy = copies.get(projectId);
  if (copy) rmSync(copy.dir, { recursive: true, force: true });
  copies.delete(projectId);
  return true;
});

handle('desktop:project-location', (_e, projectId) => {
  const loc = locate(projectId);
  return loc ? { root: loc.root, prefix: loc.prefix, linked: loc.linked } : null;
});

handle('desktop:materialize', async (_e, projectId, { top, reset, files }) => {
  const dir = copyDir(projectId);
  if (reset) rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const f of files) {
    const file = path.resolve(dir, f.path);
    if (!inside(dir, file)) continue;
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, Buffer.from(f.data));
  }
  copies.set(projectId, { dir, top: top || '' });
  return true;
});

handle('desktop:write-file', async (_e, projectId, projectPath, text) => {
  const loc = locate(projectId);
  if (!loc?.linked) throw new Error('This project is not linked to a folder on disk, so it cannot be saved there.');
  const file = diskPath(loc, projectPath);
  if (!file) throw new Error(`“${projectPath}” is outside the project folder.`);
  await writeFile(file, String(text), 'utf8');
  return true;
});

handle('desktop:reveal', (_e, projectId, projectPath) => {
  const loc = locate(projectId);
  const file = loc && (projectPath ? diskPath(loc, projectPath) : loc.root);
  if (file) shell.showItemInFolder(file);
  return !!file;
});

handle('desktop:toolchains', (_e, refresh) => listToolchains(!!refresh));

handle('desktop:run', async (event, { runId, projectId, path: projectPath, args }) => {
  const loc = locate(projectId);
  if (!loc) return { ok: false, message: 'The project is not on disk yet.' };
  const file = diskPath(loc, projectPath);
  if (!file || !existsSync(file) || !statSync(file).isFile()) return { ok: false, message: `“${projectPath}” is not in the project folder on disk.` };
  const sender = event.sender;
  const send = (m) => {
    if (!sender.isDestroyed()) sender.send('desktop:run-event', m);
  };
  const openPath = async (p) => {
    const error = await shell.openPath(p);
    return error || null;
  };
  const started = await startRun({ runId: String(runId), file, cwd: loc.root, args: Array.isArray(args) ? args.map(String) : [] }, send, openPath);
  return { ...started, cwd: loc.root, root: loc.root, prefix: loc.prefix };
});

handle('desktop:run-input', (_e, runId, text) => writeInput(String(runId), text === null ? null : String(text)));
handle('desktop:run-stop', (_e, runId) => stopRun(String(runId)));

// ---- Window and menu ------------------------------------------------------------------

/** @type {BrowserWindow | null} */
let win = null;
const command = (name) => win?.webContents.send('desktop:menu', name);

function buildMenu() {
  const mac = process.platform === 'darwin';
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const template = [
    ...(mac ? [{ role: 'appMenu' }] : []),
    {
      label: '&File',
      submenu: [
        { label: 'Open Folder…', accelerator: 'CmdOrCtrl+O', click: () => command('open-folder') },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => command('save') },
        { type: 'separator' },
        { label: 'Start Page', accelerator: 'CmdOrCtrl+Shift+H', click: () => command('home') },
        { label: 'Reveal File in Explorer', click: () => command('reveal') },
        { type: 'separator' },
        mac ? { role: 'close' } : { role: 'quit', label: 'Exit' },
      ],
    },
    { label: '&Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    {
      label: '&Run',
      submenu: [
        { label: 'Run Current File', accelerator: 'F5', click: () => command('run') },
        { label: 'Stop', accelerator: 'Shift+F5', click: () => command('stop') },
        { type: 'separator' },
        { label: 'Toggle Terminal', accelerator: 'CmdOrCtrl+`', click: () => command('toggle-terminal') },
        { label: 'Toolchains…', click: () => command('toolchains') },
      ],
    },
    {
      label: '&View',
      submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }],
    },
    {
      label: '&Help',
      submenu: [
        {
          label: 'About Code Playground',
          click: () =>
            dialog.showMessageBox(win, {
              type: 'info',
              title: 'Code Playground',
              message: `Code Playground ${app.getVersion()}`,
              detail: `Explore, edit and run code on this computer.\nElectron ${process.versions.electron} · Node ${process.versions.node} · Chromium ${process.versions.chrome}`,
            }),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1500,
    height: 950,
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: '#0d1117',
    title: 'Code Playground',
    icon: path.join(HERE, '..', 'build', 'icon.png'),
    webPreferences: { preload: path.join(HERE, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  win.once('ready-to-show', () => win?.show());
  // Links to the web open in the real browser; the window itself never leaves the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(`${ORIGIN}/`) && !(DEV_URL && url.startsWith(DEV_URL))) e.preventDefault();
  });
  win.on('closed', () => {
    win = null;
  });
  void win.loadURL(DEV_URL ?? `${ORIGIN}/index.html`);
}

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.whenReady().then(() => {
  protocol.handle('app', serve);
  buildMenu();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', stopAll);
app.on('window-all-closed', () => {
  stopAll();
  if (process.platform !== 'darwin') app.quit();
});

