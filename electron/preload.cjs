// The only door between the page and this computer: a small, fixed set of calls.
// The page never gets Node.js or Electron itself.
const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel) => (callback) => {
  const handler = (_event, value) => callback(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('codePlaygroundDesktop', {
  platform: process.platform,
  pickFolder: () => ipcRenderer.invoke('desktop:pick-folder'),
  linkProject: (projectId, token) => ipcRenderer.invoke('desktop:link-project', projectId, token),
  unlinkProject: (projectId) => ipcRenderer.invoke('desktop:unlink-project', projectId),
  projectLocation: (projectId) => ipcRenderer.invoke('desktop:project-location', projectId),
  materialize: (projectId, batch) => ipcRenderer.invoke('desktop:materialize', projectId, batch),
  writeFile: (projectId, path, text) => ipcRenderer.invoke('desktop:write-file', projectId, path, text),
  reveal: (projectId, path) => ipcRenderer.invoke('desktop:reveal', projectId, path),
  toolchains: (refresh) => ipcRenderer.invoke('desktop:toolchains', refresh),
  run: (request) => ipcRenderer.invoke('desktop:run', request),
  input: (runId, text) => ipcRenderer.invoke('desktop:run-input', runId, text),
  stop: (runId) => ipcRenderer.invoke('desktop:run-stop', runId),
  onRunEvent: listen('desktop:run-event'),
  onMenu: listen('desktop:menu'),
});
