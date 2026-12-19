import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { readFile, copyFile, mkdir, writeFile, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { probeMedia, probeVideo } from './video/probe';
import { generateThumbnail } from './video/thumbnail';
import { generateThumbnailCandidates } from './video/thumbnail-candidates';
import { composeThumbnail } from './video/thumbnail-compose';
import { generateThumbnailPhrases } from './ai/thumbnail-phrases';
import { detectTrimRegions } from './video/trim';
import { renderVideo } from './video/render';
import { generateSubtitles } from './video/subtitles';
import { translateCues } from './video/translate';
import { analyzeShortsForVideo, planShortCrop } from './video/shorts';
import { renderShort } from './video/short-render';
import { ffmpegBinary } from './video/ffmpeg-util';
import { computeScheduler } from './ai/scheduler';
import { listModelPacks, importModelPackFromPath, removeModelPack, chooseModelForMemory } from './ai/models';
import { llmRuntime } from './ai/llm-runtime';
import { buildAssistantPrompts, generateAssistant } from './ai/assistant';
import { generateAssistantWithGoogle, GOOGLE_MODEL } from './ai/google';
import { generateAssistantWithCustom } from './ai/custom';
import { mergeChapterTitles } from '../shared/chapters';
import { getApiSecrets, getSettings, setSettings } from './store/settings';
import { handleMediaProtocol, registerMediaScheme } from './media/protocol';
import type {
  AssistantRequest,
  AudioLayer,
  CropRect,
  ModelPackInfo,
  ProjectFile,
  RenderOptions,
  ReportAttachment,
  ReportPayload,
  ReportSendResult,
  SettingsPatch,
  ShortRenderRequest,
  ShortsSettings,
  SubtitleCue,
  UpdateInfo
} from '../shared/types';
import {
  decodeSubtitleBytes,
  cuesToSubtitleText,
  sliceCuesForRange,
  type SubtitleFileFormat
} from '../shared/subtitles';
import { planCrop } from '../shared/crop';
import { isProjectFile, projectFileName, projectNameFromPath, sanitizeFileName } from '../shared/project';
import {
  checkOnlineUpdates,
  downloadUpdate,
  getBundledUpdateInfo,
  installUpdate,
  UPDATE_DOWNLOAD_PREFIX
} from './update';
import { buildReportEml, reportMediaType, REPORT_ATTACHMENT_MAX_BYTES, REPORT_EMAIL } from './report';

registerMediaScheme();
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let win: BrowserWindow | null = null;
let rendererReady = false;
let allowClose = false;
/** Only one short may render at a time; the renderer drives the queue. */
let shortRenderController: AbortController | null = null;
let assistantController: AbortController | null = null;
let llmStopped = false;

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
    // Packaged builds look for a newer release in the background. This only
    // reads public release metadata; nothing is downloaded until the user
    // chooses "Download update" in the app.
    if (app.isPackaged) {
      setTimeout(() => {
        checkOnlineUpdates(resolveAppVersion())
          .then(info => {
            if (!info.upToDate && win && !win.webContents.isDestroyed()) {
              win.webContents.send('app:updateAvailable', info);
            }
          })
          .catch(() => {
            // Offline startup stays completely silent.
          });
      }, 5000);
    }
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
}

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => {
  shortRenderController?.abort();
  assistantController?.abort();
  if (llmStopped) return;
  llmStopped = true;
  void llmRuntime().stop().finally(() => llmRuntime().dispose());
});
computeScheduler.setLlmUnloader(() => llmRuntime().stop());

function assertVideoPath(filePath: unknown): string {
  if (typeof filePath !== 'string' || !filePath.trim()) throw new Error('Choose a video first.');
  if (!path.isAbsolute(filePath)) throw new Error('The video path must be absolute.');
  const ext = path.extname(filePath).toLowerCase();
  if (!/^\.(mp4|mov|mkv|webm|avi|m4v)$/.test(ext)) throw new Error('That file type cannot be rendered.');
  if (!existsSync(filePath)) throw new Error('That video no longer exists. Choose it again.');
  return filePath;
}

/**
 * Warn before a 4B-class pack is loaded on a low-memory machine and default to
 * the smallest installed pack that fits. The user can still override.
 */
function modelForThisPc(packs: ModelPackInfo[], requestedId?: string): ModelPackInfo | undefined {
  const choice = chooseModelForMemory(packs, requestedId, os.totalmem());
  if (!choice) return undefined;
  if (!choice.downgradedFrom) return choice.pack;
  const totalGb = Math.max(1, Math.round(os.totalmem() / (1024 ** 3)));
  const useSmaller = dialog.showMessageBoxSync({
    type: 'warning',
    title: 'Not enough memory for this model',
    message: `This PC has about ${totalGb} GB of RAM. ${choice.downgradedFrom.name} needs at least 12 GB.`,
    detail: `Thumbnail Studio will use ${choice.pack.name} instead. You can still try the larger pack, but it may be slow or run out of memory.`,
    buttons: ['Use the smaller model', 'Use the larger model anyway'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  }) === 0;
  return useSmaller ? choice.pack : choice.downgradedFrom;
}

/** Extract one cropped frame as a data URL for the shorts crop preview. */
function extractCropPreview(videoPath: string, start: number, crop: CropRect): Promise<string> {
  const args = [
    '-v', 'error',
    '-ss', Math.max(0, start).toFixed(3),
    '-i', videoPath,
    '-frames:v', '1',
    '-vf', `crop=${crop.w}:${crop.h}:${crop.x}:${crop.y},scale=270:480:flags=lanczos`,
    '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'
  ];
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegBinary(), args);
    const chunks: Buffer[] = [];
    let stderr = '';
    proc.stdout.on('data', chunk => chunks.push(chunk as Buffer));
    proc.stderr.on('data', chunk => { stderr += chunk.toString(); });
    proc.on('error', reject);
    proc.on('close', code => {
      if (code === 0 && chunks.length) {
        resolve(`data:image/jpeg;base64,${Buffer.concat(chunks).toString('base64')}`);
      } else {
        reject(new Error(stderr.slice(-400) || `ffmpeg exited with code ${code}`));
      }
    });
  });
}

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
ipcMain.handle('settings:set', (_e, next: SettingsPatch) => setSettings(next));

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

// Kept for the bundled/offline check used by diagnostics and tests.
ipcMain.handle('app:checkUpdates', async () => getBundledUpdateInfo(resolveAppVersion()));

// The UI uses this online check so new features are discovered in the app
// itself. A network failure degrades to the bundled manifest, never a crash.
ipcMain.handle('app:checkUpdatesOnline', async () => {
  const currentVersion = resolveAppVersion();
  try {
    return await checkOnlineUpdates(currentVersion);
  } catch (cause: any) {
    const fallback = await getBundledUpdateInfo(currentVersion);
    const reason = String(cause?.message || cause || 'network unavailable');
    return {
      ...fallback,
      notes: `${fallback.notes} Online check was unavailable (${reason.slice(0, 160)}).`
    };
  }
});

ipcMain.handle('app:downloadUpdate', async (_e, info: UpdateInfo) => {
  if (!info?.installerUrl?.startsWith(UPDATE_DOWNLOAD_PREFIX)) {
    throw new Error('The update installer must come from the official release page.');
  }
  return downloadUpdate(info, progress => {
    if (win && !win.webContents.isDestroyed()) win.webContents.send('app:updateProgress', progress);
  });
});

ipcMain.handle('app:installUpdate', () => installUpdate());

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
  const v = await probeVideo(assertVideoPath(filePath));
  await computeScheduler.unloadLlm();
  return computeScheduler.withHeavyTask('transcribe', () =>
    generateSubtitles(v, message => e.sender.send('subtitle:progress', message))
  );
});
ipcMain.handle('subtitle:translate', async (e, cues: SubtitleCue[], sourceLanguage: string, targetLanguage: string) => {
  await computeScheduler.unloadLlm();
  return computeScheduler.withHeavyTask('translate', () =>
    translateCues(cues ?? [], sourceLanguage, targetLanguage, message =>
      e.sender.send('subtitle:translateProgress', message)
    )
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
ipcMain.handle('thumbnail:generate', async (_e, filePath: string, outputDir?: string) => {
  const dir = outputDir || getSettings().outputDir;
  const video = await probeVideo(assertVideoPath(filePath));
  return computeScheduler.withHeavyTask('thumbnail-generate', () => generateThumbnail(video, dir));
});
ipcMain.handle('thumbnail:setManual', async (_e, videoPath: string, imagePath: string, outputDir?: string) => {
  const dir = outputDir || getSettings().outputDir;
  const sourceVideo = assertVideoPath(videoPath);
  await mkdir(dir, { recursive: true });
  const base = path.basename(sourceVideo, path.extname(sourceVideo));
  const ext = path.extname(imagePath).toLowerCase() || '.png';
  const target = path.join(dir, `${base}_thumbnail_manual${ext}`);
  await copyFile(imagePath, target);
  return { path: target, source: 'manual' as const, confidence: 1, frameTime: 0 };
});

ipcMain.handle('thumbnail:candidates', async (e, videoPath: string, outputDir: string, count = 6) => {
  const video = await probeVideo(assertVideoPath(videoPath));
  await computeScheduler.unloadLlm();
  return computeScheduler.withHeavyTask('thumbnail-candidates', () =>
    generateThumbnailCandidates(video, outputDir || getSettings().outputDir, {
      count,
      onProgress: (stage, percent) => {
        if (!e.sender.isDestroyed()) e.sender.send('thumbnail:candidatesProgress', stage, percent);
      }
    })
  );
});

ipcMain.handle('thumbnail:compose', async (_e, payload: {
  videoPath: string;
  frameTime: number;
  crop: CropRect | null;
  overlay: { enabled: boolean; text: string; position: 'top' | 'center' | 'bottom'; fontSize: number };
  outputDir?: string;
}) => {
  const video = await probeVideo(assertVideoPath(payload?.videoPath));
  await computeScheduler.unloadLlm();
  return computeScheduler.withHeavyTask('thumbnail-compose', () =>
    composeThumbnail({
      video,
      frameTime: Math.max(0, Number(payload.frameTime) || 0),
      crop: payload.crop ?? null,
      overlay: {
        enabled: Boolean(payload.overlay?.enabled),
        text: String(payload.overlay?.text ?? ''),
        position: payload.overlay?.position === 'top' || payload.overlay?.position === 'center'
          ? payload.overlay.position
          : 'bottom',
        fontSize: Math.max(32, Math.min(140, Number(payload.overlay?.fontSize) || 72))
      },
      outputDir: payload.outputDir || getSettings().outputDir
    })
  );
});

ipcMain.handle('thumbnail:phrases', async (_e, snippets: string[], duration: number) => {
  if (!getSettings().aiEnabled) return [];
  const packs = await listModelPacks();
  const target = packs[0];
  if (!target) return [];
  try {
    return await computeScheduler.withHeavyTask('thumbnail-phrases', () =>
      generateThumbnailPhrases({
        runtime: llmRuntime(),
        modelId: target.id,
        snippets: Array.isArray(snippets) ? snippets.slice(0, 12) : [],
        duration: Math.max(0, Number(duration) || 0)
      })
    );
  } catch {
    // Phrases are optional: never block thumbnails on the LLM.
    return [];
  }
});

// ---------------------------------------------------------------- offline AI

ipcMain.handle('models:list', () => listModelPacks());

ipcMain.handle('models:import', async (e, mode: 'file' | 'folder' = 'file') => {
  const res = await dialog.showOpenDialog(win!, {
    title: mode === 'folder' ? 'Import a model folder' : 'Import a GGUF model',
    properties: [mode === 'folder' ? 'openDirectory' : 'openFile'],
    ...(mode === 'folder' ? {} : { filters: [{ name: 'GGUF model', extensions: ['gguf', 'GGUF'] }] })
  });
  if (res.canceled || !res.filePaths[0]) return null;
  return importModelPackFromPath(res.filePaths[0], {
    onProgress: (stage, percent) => {
      if (!e.sender.isDestroyed()) e.sender.send('models:importProgress', stage, percent);
    }
  });
});

ipcMain.handle('models:remove', async (_e, id: string) => {
  const status = llmRuntime().status();
  if (status.modelId === id && status.state !== 'stopped') await llmRuntime().stop();
  return removeModelPack(id);
});

ipcMain.handle('llm:status', () => llmRuntime().status());

ipcMain.handle('llm:start', async (_e, modelId: string) => {
  if (!getSettings().aiEnabled) throw new Error('AI is turned off. Turn AI on in the AI Panel first.');
  const packs = await listModelPacks();
  const target = modelForThisPc(packs, modelId);
  if (!target) throw new Error('No local model is installed. Import a GGUF model first.');
  await llmRuntime().start(target.id);
  return llmRuntime().status();
});

ipcMain.handle('llm:stop', async () => {
  await llmRuntime().stop();
  return llmRuntime().status();
});

ipcMain.handle('assistant:generate', async (e, request: AssistantRequest, modelId?: string) => {
  if (assistantController) throw new Error('The assistant is already writing. Wait for it to finish.');
  const settings = getSettings();
  const secrets = getApiSecrets();
  const redact = (message: string) => {
    let result = message;
    for (const secret of [secrets.googleApiKey, secrets.customApiKey]) {
      if (secret) result = result.split(secret).join('[hidden]');
    }
    return result;
  };

  if (!settings.aiEnabled) throw new Error('AI is turned off. Turn AI on in the AI Panel to generate packaging.');
  if (settings.aiProvider === 'google' && !secrets.googleApiKey) {
    throw new Error('Add your Google AI API key in the AI Panel first.');
  }
  if (settings.aiProvider === 'custom') {
    if (!secrets.customApiKey) throw new Error('Add an API key for this provider in the AI Panel first.');
    if (!settings.customApiEndpoint.trim() || !settings.customApiModel.trim()) {
      throw new Error('Add the API endpoint and model name for this provider in the AI Panel first.');
    }
  }

  const cues = Array.isArray(request?.cues) ? request.cues : [];
  const cueDuration = cues.reduce((max, cue) => Math.max(max, Number(cue?.end) || 0), 0);
  let duration = cueDuration;
  if (request?.videoPath) {
    try {
      const video = await probeVideo(assertVideoPath(request.videoPath));
      duration = Math.max(duration, video.duration);
    } catch {
      // Captions alone are enough to describe the video.
    }
  }

  const controller = new AbortController();
  assistantController = controller;
  try {
    return await computeScheduler.withHeavyTask('assistant-generate', async () => {
      const onProgress = (stage: string, percent: number) => {
        if (!e.sender.isDestroyed()) e.sender.send('assistant:progress', stage, percent);
      };

      if (settings.aiProvider === 'google') {
        const prompts = buildAssistantPrompts(cues, Math.max(1, duration), request);
        const out = await generateAssistantWithGoogle({
          apiKey: secrets.googleApiKey,
          request,
          cues,
          duration: Math.max(1, duration),
          signal: controller.signal,
          onProgress
        });
        const chapters = request.includeChapters ? mergeChapterTitles(prompts.chapters, out.chapters) : [];
        return {
          titles: out.titles,
          description: out.description,
          tags: out.tags,
          hashtags: out.hashtags,
          chapters,
          hook: out.hook,
          modelId: `google:${GOOGLE_MODEL}`,
          generatedAt: new Date().toISOString()
        };
      }

      if (settings.aiProvider === 'custom') {
        const prompts = buildAssistantPrompts(cues, Math.max(1, duration), request);
        const out = await generateAssistantWithCustom({
          apiKey: secrets.customApiKey,
          endpoint: settings.customApiEndpoint,
          model: settings.customApiModel,
          name: settings.customApiName,
          authHeader: settings.customApiAuthHeader,
          request,
          cues,
          duration: Math.max(1, duration),
          signal: controller.signal,
          onProgress
        });
        const chapters = request.includeChapters ? mergeChapterTitles(prompts.chapters, out.chapters) : [];
        return {
          titles: out.titles,
          description: out.description,
          tags: out.tags,
          hashtags: out.hashtags,
          chapters,
          hook: out.hook,
          modelId: `custom:${settings.customApiModel.replace(/[^a-zA-Z0-9._:-]+/g, '_')}`,
          generatedAt: new Date().toISOString()
        };
      }

      const packs = await listModelPacks();
      const target = modelForThisPc(packs, modelId);
      if (!target) throw new Error('No local model is installed. Import a GGUF model from the AI Panel, or switch to an API provider and add a key.');
      return generateAssistant({
        runtime: llmRuntime(),
        modelId: target.id,
        request,
        cues,
        duration: Math.max(1, duration),
        signal: controller.signal,
        onToken: token => {
          if (!e.sender.isDestroyed()) e.sender.send('assistant:token', token);
        },
        onProgress
      });
    }).catch((cause: any) => {
      throw new Error(redact(cause?.message || String(cause)));
    });
  } finally {
    if (assistantController === controller) assistantController = null;
  }
});

ipcMain.handle('assistant:cancel', () => {
  if (!assistantController) return false;
  assistantController.abort();
  return true;
});
ipcMain.handle('shorts:analyze', async (e, videoPath: string, cues: SubtitleCue[], settings: ShortsSettings, keeps: Array<[number, number]>) => {
  const video = await probeVideo(assertVideoPath(videoPath));
  return computeScheduler.withHeavyTask('shorts-analyze', () =>
    analyzeShortsForVideo(video, cues ?? [], settings, keeps ?? [], (stage, percent) => {
      if (!e.sender.isDestroyed()) e.sender.send('shorts:progress', stage, percent);
    })
  );
});

ipcMain.handle('shorts:planCrop', async (_e, videoPath: string, start: number, end: number, settings: ShortsSettings) => {
  const video = await probeVideo(assertVideoPath(videoPath));
  return computeScheduler.withHeavyTask('shorts-crop', () =>
    planShortCrop(video, Math.max(0, start), Math.min(end, video.duration), settings)
  );
});

/** A small vertical JPEG of the planned crop, used by candidate cards. */
ipcMain.handle('shorts:cropPreview', async (_e, videoPath: string, start: number, crop: CropRect | null, profile: ShortsSettings['outputProfile']) => {
  const video = await probeVideo(assertVideoPath(videoPath));
  const [targetW, targetH] = profile === '720x1280' ? [720, 1280] : [1080, 1920];
  const requested = crop && Number(crop.w) > 1 && Number(crop.h) > 1
    ? crop
    : planCrop(video.width, video.height, targetW, targetH, 0.5, 0.42);
  let w = Math.min(video.width, Math.max(2, Math.round(requested.w)));
  let h = Math.min(video.height, Math.max(2, Math.round(requested.h)));
  if (w % 2 !== 0) w -= 1;
  if (h % 2 !== 0) h -= 1;
  const x = Math.max(0, Math.min(Math.round(requested.x), video.width - w));
  const y = Math.max(0, Math.min(Math.round(requested.y), video.height - h));
  return extractCropPreview(video.path, Math.max(0, Math.min(start, Math.max(0, video.duration - 0.05))), { x, y, w, h });
});

ipcMain.handle('shorts:render', async (e, payload: ShortRenderRequest) => {
  if (shortRenderController) throw new Error('A short is already rendering. Wait for it to finish.');
  if (!payload?.candidate || !payload.videoPath) throw new Error('The short request is incomplete.');
  const video = await probeVideo(assertVideoPath(payload.videoPath));
  const settings = payload.settings;
  const candidate = payload.candidate;
  const controller = new AbortController();
  shortRenderController = controller;
  try {
    await computeScheduler.unloadLlm();
    return await computeScheduler.withHeavyTask('short-render', async () => {
      const crop = candidate.crop ?? (await planShortCrop(video, candidate.start, candidate.end, settings)).crop;
      const captions = settings.captions
        ? sliceCuesForRange(payload.cues ?? [], candidate.start, candidate.end)
        : [];
      const stem = path.basename(video.name, path.extname(video.name));
      const outputName = `${stem}_short_${String(payload.index || 1).padStart(2, '0')}.mp4`;
      const outputDir = path.join(payload.outputDir || getSettings().outputDir, 'shorts');
      return renderShort({
        video,
        start: candidate.start,
        end: candidate.end,
        crop,
        outputDir,
        outputName,
        profile: settings.outputProfile,
        captions,
        captionStyle: settings.captionStyle,
        quality: 'balanced',
        fps: 'source',
        audioBitrate: '192k',
        onProgress: percent => {
          if (!e.sender.isDestroyed()) {
            e.sender.send('shorts:renderProgress', { id: candidate.id, percent });
          }
        },
        signal: controller.signal
      });
    });
  } finally {
    if (shortRenderController === controller) shortRenderController = null;
  }
});

ipcMain.handle('shorts:cancel', () => {
  if (!shortRenderController) return false;
  shortRenderController.abort();
  return true;
});

ipcMain.handle('trim:detect', async (_e, filePath: string) => {
  const s = getSettings();
  const v = await probeVideo(assertVideoPath(filePath));
  return detectTrimRegions(v, s.minSilenceSeconds, s.silenceThresholdDb, s.paddingMs, s.repeatSensitivity);
});
ipcMain.handle('video:render', async (e, filePath: string, removeRegions: any[], layers: AudioLayer[], options: RenderOptions, subtitles?: SubtitleCue[]) => {
  const v = await probeVideo(assertVideoPath(filePath));
  await computeScheduler.unloadLlm();
  return computeScheduler.withHeavyTask('render', () =>
    renderVideo(
      v,
      removeRegions,
      layers ?? [],
      options,
      (p) => e.sender.send('render:progress', p),
      subtitles ?? []
    )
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
