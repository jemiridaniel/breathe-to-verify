// Main process for Breathe to Verify.
//
// 1. Loads SMARTSPECTRA_API_KEY from the environment or a local .env file.
// 2. Opens one window with a sandboxed, context-isolated renderer.
// 3. Wires the SmartSpectra IPC bridge (bindSmartSpectraIpc).
// 4. Grants camera-only permission to the bundled local page, nothing else.

'use strict';

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain, session } = require('electron');

// In a packaged build the native runtime ships as an extra resource, not in
// app.asar (a .dylib/.dll cannot be loaded from inside an asar). Point the
// SDK at it before the SDK is required.
if (app.isPackaged && !process.env.SMARTSPECTRA_CAPI_PATH) {
  const LIB = {
    darwin: 'libsmartspectra_capi.dylib',
    win32: 'smartspectra_capi.dll',
    linux: 'libsmartspectra_capi.so',
  }[process.platform];
  if (LIB) process.env.SMARTSPECTRA_CAPI_PATH = path.join(process.resourcesPath, 'smartspectra', LIB);
}

const SIMULATE = process.argv.includes('--simulate') || process.env.BTV_SIMULATE === '1';

// The SDK is only needed for live sessions. Loading it lazily lets
// `npm run simulate` work on machines where the native runtime is missing.
let bindSmartSpectraIpc = null;
if (!SIMULATE) {
  ({ bindSmartSpectraIpc } = require('@smartspectra/node-sdk/main'));
}

/** Minimal .env reader: KEY=value lines, # comments, optional quotes. */
function loadDotEnv(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
      if (!m || line.trim().startsWith('#')) continue;
      const value = m[2].replace(/^["']|["']$/g, '');
      if (!(m[1] in process.env)) process.env[m[1]] = value;
    }
  } catch {
    // No .env file: rely on the real environment.
  }
}

loadDotEnv(path.join(__dirname, '.env'));

function createWindow() {
  const win = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 900,
    minHeight: 640,
    backgroundColor: '#0e1116',
    title: 'Breathe to Verify',
    webPreferences: {
      // Our preload bundles the SmartSpectra bridge plus a tiny config API.
      preload: path.join(__dirname, 'dist', 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  if (bindSmartSpectraIpc) bindSmartSpectraIpc(win);

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.loadFile(path.join(__dirname, 'index.html'));
  if (process.env.SMARTSPECTRA_DIAGNOSTICS === '1') win.webContents.openDevTools({ mode: 'detach' });
}

// The key stays in the main process until the renderer asks for it at
// session start; it is never written into the bundled renderer code.
ipcMain.handle('btv:config', () => ({
  apiKey: process.env.SMARTSPECTRA_API_KEY || '',
  simulate: SIMULATE,
  simulateScenario: process.env.BTV_SCENARIO || 'live',
}));

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const url = (details && details.requestingUrl) || (wc && wc.getURL()) || '';
    const mediaTypes = (details && details.mediaTypes) || [];
    const cameraOnly = mediaTypes.length === 1 && mediaTypes[0] === 'video';
    callback(permission === 'media' && cameraOnly && url.startsWith('file://'));
  });

  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
