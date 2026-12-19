/**
 * Loads the built renderer inside a hidden Electron window and verifies that
 * React mounted and the preload bridge is available.
 *
 * Run: npx electron scripts/ui-smoke.cjs
 */
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');

ipcMain.handle('settings:get', () => ({
  outputDir: '',
  silenceThresholdDb: -35,
  minSilenceSeconds: 0.5,
  paddingMs: 150,
  repeatSensitivity: 6
}));
ipcMain.handle('app:info', () => ({ version: '0.4.0', platform: process.platform, arch: process.arch, electron: process.versions.electron }));
ipcMain.handle('app:setTitle', () => undefined);
ipcMain.handle('app:checkUpdates', () => null);
ipcMain.handle('app:checkUpdatesOnline', () => null);
ipcMain.handle('app:downloadUpdate', () => '');
ipcMain.handle('app:installUpdate', () => true);
ipcMain.handle('app:confirmClose', () => true);

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'dist-electron', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  win.webContents.on('console-message', (_event, level, message) => {
    console.log(`[renderer:${level}] ${message}`);
  });
  win.webContents.on('preload-error', (_event, preloadPath, error) => {
    console.error('[preload-error]', preloadPath, error);
  });

  try {
    await win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
    const result = await win.webContents.executeJavaScript(`({
      title: document.title,
      studioType: typeof window.studio,
      hasOpenVideo: typeof window.studio?.openVideo,
      hasGetPathForFile: typeof window.studio?.getPathForFile,
      rootChildren: document.getElementById('root')?.children.length || 0,
      heading: document.querySelector('h1')?.textContent || ''
    })`);
    console.log('UI STATE', JSON.stringify(result));
    if (result.studioType !== 'object') throw new Error('Preload bridge missing.');
    if (result.rootChildren < 1) throw new Error('React did not mount.');
    if (result.heading !== 'Cut, caption and export like a studio.') throw new Error('Unexpected heading.');
    console.log('UI SMOKE TEST PASSED');
    app.exit(0);
  } catch (error) {
    console.error('UI SMOKE TEST FAILED', error);
    app.exit(1);
  }
});
