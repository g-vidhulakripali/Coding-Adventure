import type { SourceRequest } from '../core/import/sources';
import type { ProjectSource } from '../core/repository/types';

/**
 * The desktop app (Electron) adds a few abilities the browser does not have:
 * opening a folder where it is, saving edits back to it, and running code with
 * the languages installed on the computer. In the browser `desktop` is null and
 * the app behaves exactly as before.
 */

export interface DesktopFolder {
  readonly token: string;
  readonly root: string;
  readonly name: string;
  /** URL prefix the files can be read from (only this session, only this folder). */
  readonly base: string;
  readonly files: ReadonlyArray<{ readonly path: string; readonly rel: string; readonly size: number }>;
  readonly unopened: readonly string[];
}

export interface ProjectLocation {
  /** Folder holding the project files whose path starts with `prefix`. */
  readonly root: string;
  readonly prefix: string;
  /** True when this is the user's own folder (edits are saved there); false for a temporary copy. */
  readonly linked: boolean;
}

export interface Toolchain {
  readonly id: string;
  readonly language: string;
  readonly extensions: readonly string[];
  readonly install: string;
  readonly tool: { readonly name: string; readonly path: string; readonly version: string } | null;
}

export type RunEvent =
  | { readonly runId: string; readonly kind: 'stdout' | 'stderr' | 'info'; readonly text: string }
  | { readonly runId: string; readonly kind: 'exit'; readonly code: number | null; readonly signal: string | null };

export type RunStart =
  | { readonly ok: true; readonly command: string; readonly cwd: string; readonly root: string; readonly prefix: string }
  | { readonly ok: false; readonly message: string };

export type MenuCommand = 'open-folder' | 'save' | 'home' | 'reveal' | 'run' | 'stop' | 'toggle-terminal' | 'toolchains';

export interface DesktopApi {
  readonly platform: string;
  pickFolder(): Promise<DesktopFolder | null>;
  linkProject(projectId: string, token: string): Promise<boolean>;
  unlinkProject(projectId: string): Promise<boolean>;
  projectLocation(projectId: string): Promise<ProjectLocation | null>;
  materialize(projectId: string, batch: { top: string; reset: boolean; files: Array<{ path: string; data: ArrayBuffer }> }): Promise<boolean>;
  writeFile(projectId: string, path: string, text: string): Promise<boolean>;
  reveal(projectId: string, path: string | null): Promise<boolean>;
  toolchains(refresh?: boolean): Promise<Toolchain[]>;
  run(request: { runId: string; projectId: string; path: string; args: string[] }): Promise<RunStart>;
  input(runId: string, text: string | null): Promise<boolean>;
  stop(runId: string): Promise<void>;
  onRunEvent(callback: (event: RunEvent) => void): () => void;
  onMenu(callback: (command: MenuCommand) => void): () => void;
}

export const desktop: DesktopApi | null = typeof window !== 'undefined' ? ((window as unknown as { codePlaygroundDesktop?: DesktopApi }).codePlaygroundDesktop ?? null) : null;

export const isDesktop = desktop !== null;

// ---- Menu commands --------------------------------------------------------------------

/** "Open Folder…" chosen while not on the start page: the start page picks it up when it opens. */
let openFolderPending = false;
export function requestOpenFolder(): void {
  openFolderPending = true;
}
export function takeOpenFolderRequest(): boolean {
  const pending = openFolderPending;
  openFolderPending = false;
  return pending;
}

// ---- Opening a folder -----------------------------------------------------------------

/** Asks for a folder with the system dialog. The import reads it through the app, without copying it first. */
export async function pickDesktopFolder(): Promise<SourceRequest | null> {
  if (!desktop) return null;
  const folder = await desktop.pickFolder();
  if (!folder) return null;
  return { kind: 'disk', name: folder.name, base: folder.base, token: folder.token, files: folder.files, unopened: folder.unopened };
}

// ---- Putting a project on disk so it can run ------------------------------------------

const BATCH_BYTES = 16 * 1024 ** 2;
const onDisk = new WeakMap<ProjectSource, Promise<ProjectLocation>>();

/** The common top folder of every path ('' when there is none). */
export function commonTop(paths: readonly string[]): string {
  const first = paths[0]?.split('/')[0] ?? '';
  return first && paths.every((p) => p.startsWith(`${first}/`)) ? first : '';
}

/**
 * Where the project is on disk. A linked folder is used as it is; anything else
 * (the sample, a ZIP) is written to a private working copy once per session.
 */
export function ensureOnDisk(project: ProjectSource): Promise<ProjectLocation> {
  if (!desktop) return Promise.reject(new Error('Running code needs the desktop app.'));
  let pending = onDisk.get(project);
  if (!pending) {
    pending = (async () => {
      const existing = await desktop.projectLocation(project.id);
      if (existing?.linked) return existing;
      const top = commonTop(project.files.map((f) => f.path));
      let files: Array<{ path: string; data: ArrayBuffer }> = [];
      let bytes = 0;
      let reset = true;
      const flush = async () => {
        await desktop.materialize(project.id, { top, reset, files });
        reset = false;
        files = [];
        bytes = 0;
      };
      for (const f of project.files) {
        let blob: Blob;
        try {
          blob = await project.readBlob(f.path);
        } catch {
          continue; // Not stored (too large, unreadable): the run will not have it either.
        }
        files.push({ path: f.path, data: await blob.arrayBuffer() });
        bytes += blob.size;
        if (bytes > BATCH_BYTES) await flush();
      }
      await flush();
      const loc = await desktop.projectLocation(project.id);
      if (!loc) throw new Error('The working copy could not be written.');
      return loc;
    })();
    pending.catch(() => onDisk.delete(project));
    onDisk.set(project, pending);
  }
  return pending;
}

/** Splits an argument line the way a shell would for simple cases: spaces, and "quoted parts". */
export function splitArgs(line: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let m = re.exec(line); m; m = re.exec(line)) out.push(m[1] ?? m[2] ?? m[3] ?? '');
  return out;
}
