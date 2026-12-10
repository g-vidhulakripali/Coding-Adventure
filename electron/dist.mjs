// `npm run dist` / `dist:win`: runs electron-builder with its download cache and temp
// folder inside release/. Two Windows problems are avoided this way:
//  - a user folder with spaces in its name breaks the NSIS step (it copies through 8.3 short paths);
//  - this project is "type": "module", so the cache gets its own package.json saying its
//    downloaded tools are CommonJS.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cache = path.join(root, 'release', '.cache');
const temp = path.join(root, 'release', '.tmp');
mkdirSync(cache, { recursive: true });
mkdirSync(temp, { recursive: true });
writeFileSync(path.join(cache, 'package.json'), '{"type":"commonjs"}\n');

const bin = path.join(root, 'node_modules', 'electron-builder', 'cli.js');
const result = spawnSync(process.execPath, [bin, ...process.argv.slice(2)], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, ELECTRON_BUILDER_CACHE: cache, TEMP: temp, TMP: temp },
});
process.exit(result.status ?? 1);
