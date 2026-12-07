import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
import path from 'node:path';
import { readFile, copyFile, mkdir, writeFile, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { probeMedia, probeVideo } from './video/probe';
import { generateThumbnail } from './video/thumbnail';
import { detectTrimRegions } from './video/trim';
import { renderVideo } from './video/render';
import { generateSubtitles } from './video/subtitles';
import { translateCues } from './video/translate';
import { getSettings, setSettings } from './store/settings';
import { handleMediaProtocol, registerMediaScheme } from './media/protocol';
import type { AudioLayer, ProjectFile, RenderOptions, ReportAttachment, ReportPayload, ReportSendResult, SubtitleCue } from '../shared/types';
import { decodeSubtitleBytes, cuesToSubtitleText, type SubtitleFileFormat } from '../shared/subtitles';
import { isProjectFile, projectFileName, projectNameFromPath, sanitizeFileName } from '../shared/project';
import { assetRoot } from './util/assets';
import { buildReportEml, reportMediaType, REPORT_ATTACHMENT_MAX_BYTES, REPORT_EMAIL } from './report';

registerMediaScheme();
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let win: BrowserWindow | null = null;
let rendererReady = false;
let allowClose = false;

// Keep caches/settings off synced folders (OneDrive can deny Chromium's cache moves).
const localAppData = process.env.LOCALAPPDATA || app.getPath('appData');
app.setPath('userData', path.join(localAppData, 'Thumbnail Studio'));

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: '#08090d',
    autoHideMenuBar: true,
    title: 'Thumbnail Studio',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false
    }
  });

  rendererReady = false;
  allowClose = false;

  win.webContents.on('did-finish-load', () => { rendererReady = true; });

  // Ask the renderer whether the current project needs saving before the window
  // actually closes. The renderer answers with `app:confirmClose`.
  win.on('close', event => {
    if (allowClose || !rendererReady || !win || win.webContents.isDestroyed()) return;
    event.preventDefault();
    win.webContents.send('app:closeRequested');
  });

  win.on('closed', () => { win = null; });

  win.webContents.on('did-fail-load', (_event, code, description, url) => {
    console.error('Renderer failed to load:', code, description, url);
  });
  win.webContents.on('preload-error', (_event, preloadPath, error) => {
    console.error('Preload failed:', preloadPath, error);
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    win.loadFile(path.join(__dirname, '../../dist/index.html'));
  }
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  app.whenReady().then(() => {
    // The app ships its own File/Help menu inside the window.
    Menu.setApplicationMenu(null);
    handleMediaProtocol();
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
}

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

ipcMain.handle('dialog:openVideo', async () => {
  const res = await dialog.showOpenDialog(win!, {
    properties: ['openFile'],
    filters: [{ name: 'Video', extensions: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v'] }]
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('dialog:pickOutputDir', async () => {
  const res = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'] });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('dialog:addMedia', async () => {
  const res = await dialog.showOpenDialog(win!, {
    properties: ['openFile'],
    filters: [
      { name: 'Media', extensions: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus', 'wma', 'mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'avif', 'heic', 'heif'] },
      { name: 'Audio', extensions: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus', 'wma'] },
      { name: 'Video', extensions: ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi'] },
      { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'avif', 'heic', 'heif'] }
    ]
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('dialog:pickThumbnail', async () => {
  const res = await dialog.showOpenDialog(win!, {
    properties: ['openFile'],
    filters: [
      { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif'] },
      { name: 'All files', extensions: ['*'] }
    ]
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('dialog:openSubtitle', async () => {
  const res = await dialog.showOpenDialog(win!, {
    properties: ['openFile'],
    filters: [
      { name: 'Subtitles', extensions: ['srt', 'vtt'] },
      { name: 'All files', extensions: ['*'] }
    ]
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('settings:get', () => getSettings());
ipcMain.handle('settings:set', (_e, next) => setSettings(next));

/**
 * When the app is started from a script (tests) Electron cannot find the
 * project package.json and reports its own version instead. Fall back to the
 * bundled package metadata so the UI and update check always show the app
 * version.
 */
function resolveAppVersion(): string {
  const reported = app.getVersion();
  if (reported && reported !== process.versions.electron) return reported;
  const candidates = [
    path.join(__dirname, '../../package.json'),
    path.join(app.getAppPath(), 'package.json')
  ];
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(readFileSync(candidate, 'utf8'));
      if (typeof parsed.version === 'string' && /^\d+\./.test(parsed.version)) return parsed.version;
    } catch {
      // Try the next candidate.
    }
  }
  return reported || '0.4.0';
}

ipcMain.handle('app:info', () => ({
  version: resolveAppVersion(),
  platform: process.platform,
  arch: process.arch,
  electron: process.versions.electron
}));

ipcMain.handle('app:setTitle', (_e, title: string) => {
  if (win && typeof title === 'string' && title.trim()) win.setTitle(title.slice(0, 200));
  return true;
});

ipcMain.handle('app:confirmClose', () => {
  allowClose = true;
  win?.close();
  return true;
});

ipcMain.handle('app:checkUpdates', async () => {
  const currentVersion = resolveAppVersion();
  let manifest: { version?: string; notes?: string; downloadUrl?: string } = {};
  try {
    manifest = JSON.parse(await readFile(path.join(assetRoot(), 'app', 'latest.json'), 'utf8'));
  } catch {
    // A missing manifest simply means this is the newest bundled build.
  }
  const parse = (value: string) => value.split(/[.+-]/).slice(0, 3).map(part => Number.parseInt(part, 10) || 0);
  const compare = (a: string, b: string) => {
    const left = parse(a);
    const right = parse(b);
    for (let index = 0; index < 3; index += 1) {
      if (left[index] !== right[index]) return left[index] - right[index];
    }
    return 0;
  };
  const latestVersion = manifest.version && /^\d+(\.\d+){1,3}/.test(manifest.version)
    ? manifest.version
    : currentVersion;
  return {
    currentVersion,
    latestVersion,
    upToDate: compare(currentVersion, latestVersion) >= 0,
    notes: manifest.notes ?? 'You are running the newest offline release of Thumbnail Studio.',
    downloadUrl: manifest.downloadUrl ?? '',
    checkedAt: new Date().toISOString(),
    offline: true
  };
});

ipcMain.handle('shell:openExternal', async (_e, url: string) => {
  if (!/^(https?:|mailto:)/i.test(url)) throw new Error('Only web and email links can be opened.');
  await shell.openExternal(url);
  return true;
});

async function reportAttachmentInfo(filePath: string): Promise<ReportAttachment> {
  const media = reportMediaType(filePath);
  if (!media) throw new Error('Choose a photo (PNG/JPG/WebP/GIF) or a video (MP4/MOV/MKV/WebM/AVI).');
  const info = await stat(filePath);
  if (!info.isFile()) throw new Error('That attachment is not a file.');
  if (info.size > REPORT_ATTACHMENT_MAX_BYTES) {
    const limit = Math.round(REPORT_ATTACHMENT_MAX_BYTES / (1024 * 1024));
    throw new Error(`That file is larger than ${limit} MB. Choose a smaller screenshot or a shorter clip.`);
  }
  return { path: filePath, name: path.basename(filePath), size: info.size, kind: media.kind };
}

ipcMain.handle('contact:pickAttachment', async () => {
  const res = await dialog.showOpenDialog(win!, {
    title: 'Attach a photo or video to the report',
    properties: ['openFile'],
    filters: [
      {
        name: 'Photos and videos',
        extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi']
      },
      { name: 'Photos', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif'] },
      { name: 'Videos', extensions: ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi'] }
    ]
  });
  if (res.canceled || !res.filePaths[0]) return null;
  return reportAttachmentInfo(res.filePaths[0]);
});

ipcMain.handle('contact:attachmentInfo', (_e, filePath: string) => reportAttachmentInfo(filePath));

ipcMain.handle('contact:sendReport', async (_e, payload: ReportPayload): Promise<ReportSendResult> => {
  const subject = (payload?.subject || 'Thumbnail Studio report').replace(/[\r\n]+/g, ' ').trim();
  const body = payload?.body || '';
  const reportDir = path.join(app.getPath('userData'), 'reports');
  await mkdir(reportDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const base = `report-${stamp}`;

  let attachmentPath = '';
  let attachment: { name: string; mime: string; data: Buffer } | null = null;
  if (payload?.attachmentPath?.trim()) {
    const info = await reportAttachmentInfo(payload.attachmentPath);
    const media = reportMediaType(info.path)!;
    const data = await readFile(info.path);
    const safeName = info.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/[. ]+$/, '') || 'attachment';
    attachmentPath = path.join(reportDir, `${base}-${safeName}`);
    await writeFile(attachmentPath, data);
    attachment = { name: info.name, mime: media.mime, data };
  }

  const reportPath = path.join(reportDir, `${base}.eml`);
  await writeFile(reportPath, buildReportEml({ to: REPORT_EMAIL, subject, body, attachment }), 'utf8');

  let error = '';
  try {
    error = await shell.openPath(reportPath);
  } catch (cause: any) {
    error = cause?.message || String(cause);
  }

  const mailtoUrl = `mailto:${REPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  return {
    opened: !error,
    reportPath,
    attachmentPath,
    mailtoUrl,
    error: error || undefined
  };
});

ipcMain.handle('dialog:openProject', async () => {
  const res = await dialog.showOpenDialog(win!, {
    title: 'Open Thumbnail Studio project',
    properties: ['openFile'],
    filters: [
      { name: 'Thumbnail Studio project', extensions: ['tstudio'] },
      { name: 'Project JSON', extensions: ['json'] },
      { name: 'All files', extensions: ['*'] }
    ]
  });
  if (res.canceled || !res.filePaths[0]) return null;
  const filePath = res.filePaths[0];
  const project = JSON.parse(await readFile(filePath, 'utf8'));
  if (!isProjectFile(project)) throw new Error('That file is not a Thumbnail Studio project.');
  return { path: filePath, project };
});

ipcMain.handle('project:read', async (_e, filePath: string) => {
  const project = JSON.parse(await readFile(filePath, 'utf8'));
  if (!isProjectFile(project)) throw new Error('That file is not a Thumbnail Studio project.');
  return project as ProjectFile;
});

ipcMain.handle('project:save', async (_e, project: ProjectFile, targetPath?: string) => {
  const requestedName = sanitizeFileName(
    project?.projectName || projectNameFromPath(project?.videoPath ?? '') || 'Untitled project'
  );
  let filePath = targetPath?.trim() ?? '';
  if (!filePath) {
    const res = await dialog.showSaveDialog(win!, {
      title: 'Save Thumbnail Studio project',
      defaultPath: path.join(app.getPath('documents'), projectFileName(requestedName)),
      filters: [
        { name: 'Thumbnail Studio project', extensions: ['tstudio'] },
        { name: 'Project JSON', extensions: ['json'] }
      ]
    });
    if (res.canceled || !res.filePath) return null;
    filePath = res.filePath;
  }
  if (!path.extname(filePath)) filePath += '.tstudio';
  await mkdir(path.dirname(filePath), { recursive: true });
  const savedAt = new Date().toISOString();
  await writeFile(filePath, JSON.stringify({ ...project, savedAt }, null, 2), 'utf8');
  return { path: filePath, name: projectNameFromPath(filePath), savedAt };
});

ipcMain.handle('video:probe', (_e, filePath: string) => probeVideo(filePath));
ipcMain.handle('media:probe', (_e, filePath: string) => probeMedia(filePath));
ipcMain.handle('subtitle:read', async (_e, filePath: string) => decodeSubtitleBytes(await readFile(filePath)));
ipcMain.handle('subtitle:generate', async (e, filePath: string) => {
  const v = await probeVideo(filePath);
  return generateSubtitles(v, message => e.sender.send('subtitle:progress', message));
});
ipcMain.handle('subtitle:translate', async (e, cues: SubtitleCue[], sourceLanguage: string, targetLanguage: string) => {
  return translateCues(cues ?? [], sourceLanguage, targetLanguage, message =>
    e.sender.send('subtitle:translateProgress', message)
  );
});
ipcMain.handle('subtitle:export', async (_e, cues: SubtitleCue[], suggestedName: string) => {
  const res = await dialog.showSaveDialog(win!, {
    title: 'Export subtitles',
    defaultPath: path.join(getSettings().outputDir, suggestedName || 'captions.srt'),
    filters: [
      { name: 'SubRip subtitle', extensions: ['srt'] },
      { name: 'WebVTT subtitle', extensions: ['vtt'] }
    ]
  });
  if (res.canceled || !res.filePath) return null;
  const ext = path.extname(res.filePath).toLowerCase();
  const format: SubtitleFileFormat = ext === '.vtt' ? 'vtt' : 'srt';
  const target = ext === '.srt' || ext === '.vtt' ? res.filePath : `${res.filePath}.srt`;
  await writeFile(target, cuesToSubtitleText(cues ?? [], format), 'utf8');
  return target;
});
ipcMain.handle('thumbnail:generate', (_e, filePath: string, outputDir?: string) => {
  const dir = outputDir || getSettings().outputDir;
  return probeVideo(filePath).then(v => generateThumbnail(v, dir));
});
ipcMain.handle('thumbnail:setManual', async (_e, videoPath: string, imagePath: string, outputDir?: string) => {
  const dir = outputDir || getSettings().outputDir;
  await mkdir(dir, { recursive: true });
  const base = path.basename(videoPath, path.extname(videoPath));
  const ext = path.extname(imagePath).toLowerCase() || '.png';
  const target = path.join(dir, `${base}_thumbnail_manual${ext}`);
  await copyFile(imagePath, target);
  return { path: target, source: 'manual' as const, confidence: 1, frameTime: 0 };
});
ipcMain.handle('trim:detect', async (_e, filePath: string) => {
  const s = getSettings();
  const v = await probeVideo(filePath);
  return detectTrimRegions(v, s.minSilenceSeconds, s.silenceThresholdDb, s.paddingMs, s.repeatSensitivity);
});
ipcMain.handle('video:render', async (e, filePath: string, removeRegions: any[], layers: AudioLayer[], options: RenderOptions, subtitles?: SubtitleCue[]) => {
  const v = await probeVideo(filePath);
  return renderVideo(
    v,
    removeRegions,
    layers ?? [],
    options,
    (p) => e.sender.send('render:progress', p),
    subtitles ?? []
  );
});
ipcMain.handle('shell:openPath', (_e, p: string) => shell.openPath(p));
ipcMain.handle('shell:showItem', (_e, p: string) => { shell.showItemInFolder(p); return true; });
const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif'
};

ipcMain.handle('file:readDataUrl', async (_e, p: string) => {
  const buffer = await readFile(p);
  const mime = IMAGE_MIME[path.extname(p).toLowerCase()] ?? 'image/jpeg';
  return `data:${mime};base64,${buffer.toString('base64')}`;
});
