// `npm run desktop:dev`: the Vite dev server (with hot reload) inside the desktop window.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'vite';

const server = await createServer({ server: { port: 5173, strictPort: false } });
await server.listen();
const url = server.resolvedUrls?.local[0] ?? 'http://localhost:5173/';
console.log(`Vite dev server at ${url}`);

const electron = createRequire(import.meta.url)('electron');
const child = spawn(electron, ['.'], { stdio: 'inherit', env: { ...process.env, ELECTRON_START_URL: url } });
child.on('close', async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
