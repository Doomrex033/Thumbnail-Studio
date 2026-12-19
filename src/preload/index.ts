import { contextBridge, ipcRenderer, webUtils } from 'electron';

const api = {
  openVideo: () => ipcRenderer.invoke('dialog:openVideo'),
  openMedia: () => ipcRenderer.invoke('dialog:addMedia'),
  openSubtitle: () => ipcRenderer.invoke('dialog:openSubtitle'),
  pickThumbnail: () => ipcRenderer.invoke('dialog:pickThumbnail'),
  pickOutputDir: () => ipcRenderer.invoke('dialog:pickOutputDir'),
  openProject: () => ipcRenderer.invoke('dialog:openProject'),
  readProject: (filePath: string) => ipcRenderer.invoke('project:read', filePath),
  saveProject: (project: any, targetPath?: string) => ipcRenderer.invoke('project:save', project, targetPath),
  getAppInfo: () => ipcRenderer.invoke('app:info'),
  checkForUpdates: () => ipcRenderer.invoke('app:checkUpdates'),
  checkForUpdatesOnline: () => ipcRenderer.invoke('app:checkUpdatesOnline'),
  downloadUpdate: (info: any) => ipcRenderer.invoke('app:downloadUpdate', info),
  installUpdate: () => ipcRenderer.invoke('app:installUpdate'),
  onUpdateProgress: (cb: (progress: any) => void) => {
    const listener = (_: any, progress: any) => cb(progress);
    ipcRenderer.on('app:updateProgress', listener);
    return () => ipcRenderer.removeListener('app:updateProgress', listener);
  },
  onUpdateAvailable: (cb: (info: any) => void) => {
    const listener = (_: any, info: any) => cb(info);
    ipcRenderer.on('app:updateAvailable', listener);
    return () => ipcRenderer.removeListener('app:updateAvailable', listener);
  },
  setWindowTitle: (title: string) => ipcRenderer.invoke('app:setTitle', title),
  confirmClose: () => ipcRenderer.invoke('app:confirmClose'),
  openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
  pickReportAttachment: () => ipcRenderer.invoke('contact:pickAttachment'),
  getReportAttachment: (filePath: string) => ipcRenderer.invoke('contact:attachmentInfo', filePath),
  sendReport: (payload: any) => ipcRenderer.invoke('contact:sendReport', payload),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (next: any) => ipcRenderer.invoke('settings:set', next),
  probe: (filePath: string) => ipcRenderer.invoke('video:probe', filePath),
  probeMedia: (filePath: string) => ipcRenderer.invoke('media:probe', filePath),
  generateThumbnail: (filePath: string, outputDir?: string) => ipcRenderer.invoke('thumbnail:generate', filePath, outputDir),
  generateThumbnailCandidates: (videoPath: string, outputDir: string, count?: number) =>
    ipcRenderer.invoke('thumbnail:candidates', videoPath, outputDir, count),
  composeThumbnail: (payload: any) => ipcRenderer.invoke('thumbnail:compose', payload),
  generateThumbnailPhrases: (snippets: string[], duration: number) =>
    ipcRenderer.invoke('thumbnail:phrases', snippets, duration),
  onThumbnailCandidatesProgress: (cb: (stage: string, percent: number) => void) => {
    const listener = (_: any, stage: string, percent: number) => cb(stage, percent);
    ipcRenderer.on('thumbnail:candidatesProgress', listener);
    return () => ipcRenderer.removeListener('thumbnail:candidatesProgress', listener);
  },
  useManualThumbnail: (videoPath: string, imagePath: string, outputDir?: string) =>
    ipcRenderer.invoke('thumbnail:setManual', videoPath, imagePath, outputDir),
  detectTrim: (filePath: string) => ipcRenderer.invoke('trim:detect', filePath),
  readSubtitle: (filePath: string) => ipcRenderer.invoke('subtitle:read', filePath),
  generateSubtitles: (filePath: string) => ipcRenderer.invoke('subtitle:generate', filePath),
  translateSubtitles: (cues: any[], sourceLanguage: string, targetLanguage: string) =>
    ipcRenderer.invoke('subtitle:translate', cues, sourceLanguage, targetLanguage),
  exportSubtitles: (cues: any[], suggestedName: string) =>
    ipcRenderer.invoke('subtitle:export', cues, suggestedName),
  render: (filePath: string, removeRegions: any[], layers: any[], options: any, subtitles: any[] = []) =>
    ipcRenderer.invoke('video:render', filePath, removeRegions, layers, options, subtitles),
  analyzeShorts: (videoPath: string, cues: any[], settings: any, keeps: Array<[number, number]>) =>
    ipcRenderer.invoke('shorts:analyze', videoPath, cues, settings, keeps),
  planShortCrop: (videoPath: string, start: number, end: number, settings: any) =>
    ipcRenderer.invoke('shorts:planCrop', videoPath, start, end, settings),
  shortCropPreview: (videoPath: string, start: number, crop: any, profile: string) =>
    ipcRenderer.invoke('shorts:cropPreview', videoPath, start, crop, profile),
  renderShort: (payload: any) => ipcRenderer.invoke('shorts:render', payload),
  cancelShortRender: () => ipcRenderer.invoke('shorts:cancel'),
  onShortsProgress: (cb: (stage: string, percent: number) => void) => {
    const listener = (_: any, stage: string, percent: number) => cb(stage, percent);
    ipcRenderer.on('shorts:progress', listener);
    return () => ipcRenderer.removeListener('shorts:progress', listener);
  },
  onShortRenderProgress: (cb: (payload: { id: string; percent: number }) => void) => {
    const listener = (_: any, payload: { id: string; percent: number }) => cb(payload);
    ipcRenderer.on('shorts:renderProgress', listener);
    return () => ipcRenderer.removeListener('shorts:renderProgress', listener);
  },
  listModelPacks: () => ipcRenderer.invoke('models:list'),
  importModelPack: (mode: 'file' | 'folder' = 'file') => ipcRenderer.invoke('models:import', mode),
  removeModelPack: (id: string) => ipcRenderer.invoke('models:remove', id),
  onModelImportProgress: (cb: (stage: string, percent: number) => void) => {
    const listener = (_: any, stage: string, percent: number) => cb(stage, percent);
    ipcRenderer.on('models:importProgress', listener);
    return () => ipcRenderer.removeListener('models:importProgress', listener);
  },
  llmStatus: () => ipcRenderer.invoke('llm:status'),
  startLlm: (modelId: string) => ipcRenderer.invoke('llm:start', modelId),
  stopLlm: () => ipcRenderer.invoke('llm:stop'),
  generateAssistant: (request: any, modelId?: string) =>
    ipcRenderer.invoke('assistant:generate', request, modelId),
  cancelAssistant: () => ipcRenderer.invoke('assistant:cancel'),
  onAssistantToken: (cb: (token: string) => void) => {
    const listener = (_: any, token: string) => cb(token);
    ipcRenderer.on('assistant:token', listener);
    return () => ipcRenderer.removeListener('assistant:token', listener);
  },
  onAssistantProgress: (cb: (stage: string, percent: number) => void) => {
    const listener = (_: any, stage: string, percent: number) => cb(stage, percent);
    ipcRenderer.on('assistant:progress', listener);
    return () => ipcRenderer.removeListener('assistant:progress', listener);
  },
  onRenderProgress: (cb: (p: number) => void) => {
    const listener = (_: any, p: number) => cb(p);
    ipcRenderer.on('render:progress', listener);
    return () => ipcRenderer.removeListener('render:progress', listener);
  },
  onSubtitleProgress: (cb: (message: string) => void) => {
    const listener = (_: any, message: string) => cb(message);
    ipcRenderer.on('subtitle:progress', listener);
    return () => ipcRenderer.removeListener('subtitle:progress', listener);
  },
  onSubtitleTranslateProgress: (cb: (message: string) => void) => {
    const listener = (_: any, message: string) => cb(message);
    ipcRenderer.on('subtitle:translateProgress', listener);
    return () => ipcRenderer.removeListener('subtitle:translateProgress', listener);
  },
  onCloseRequested: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('app:closeRequested', listener);
    return () => ipcRenderer.removeListener('app:closeRequested', listener);
  },
  openPath: (p: string) => ipcRenderer.invoke('shell:openPath', p),
  showItem: (p: string) => ipcRenderer.invoke('shell:showItem', p),
  readDataUrl: (p: string) => ipcRenderer.invoke('file:readDataUrl', p),
  mediaUrl: (p: string) => `studio-media://file/?path=${encodeURIComponent(p)}`,
  getPathForFile: (file: File) => {
    const legacyPath = (file as any).path as string | undefined;
    if (legacyPath) return legacyPath;
    return webUtils?.getPathForFile(file) ?? '';
  }
};

contextBridge.exposeInMainWorld('studio', api);
