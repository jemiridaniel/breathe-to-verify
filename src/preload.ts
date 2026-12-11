// Preload, bundled by esbuild into dist/preload.js so it runs in a
// sandboxed renderer. It installs the SmartSpectra bridge and exposes one
// read-only call for the app's config.

import { contextBridge, ipcRenderer } from 'electron';
import '@smartspectra/node-sdk/preload';

contextBridge.exposeInMainWorld('btv', {
  getConfig: (): Promise<{ apiKey: string; simulate: boolean; simulateScenario: string }> =>
    ipcRenderer.invoke('btv:config'),
});
