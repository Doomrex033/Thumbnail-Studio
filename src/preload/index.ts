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
