import { contextBridge, ipcRenderer } from 'electron';
import { STARTUP_CHANNELS, type StartupApi } from './startup-bridge.ts';
import type { StartupView } from './startup-view.ts';

// Sandboxed preload for the startup window only. It exposes these few calls and nothing else:
// no Node, no file system, no arbitrary IPC.
const api: StartupApi = {
  splashFinished: () => ipcRenderer.invoke(STARTUP_CHANNELS.splashFinished),
  splashUnavailable: () => ipcRenderer.invoke(STARTUP_CHANNELS.splashUnavailable),
  onView(listener) {
    ipcRenderer.on(STARTUP_CHANNELS.view, (_event, view: StartupView) => listener(view));
  },
  retry: () => ipcRenderer.invoke(STARTUP_CHANNELS.retry),
  cleanUpAndRetry: () => ipcRenderer.invoke(STARTUP_CHANNELS.cleanUpAndRetry),
  showDetails: () => ipcRenderer.invoke(STARTUP_CHANNELS.details),
  copyPrompt: () => ipcRenderer.invoke(STARTUP_CHANNELS.copyPrompt),
};

contextBridge.exposeInMainWorld('heyheyStartup', api);
