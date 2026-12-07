import type {
  AppInfo,
  AppSettings,
  AudioLayer,
  MediaInfo,
  ProjectFile,
  RenderOptions,
  ReportAttachment,
  ReportPayload,
  ReportSendResult,
  SavedProject,
  SubtitleCue,
  ThumbnailResult,
  TrimRegion,
  UpdateInfo,
  VideoInfo
} from '../shared/types';

declare global {
  interface Window {
    studio: {
      openVideo: () => Promise<string | null>;
      openMedia: () => Promise<string | null>;
      openSubtitle: () => Promise<string | null>;
      pickThumbnail: () => Promise<string | null>;
      pickOutputDir: () => Promise<string | null>;
      openProject: () => Promise<{ path: string; project: ProjectFile } | null>;
      readProject: (filePath: string) => Promise<ProjectFile>;
      saveProject: (project: ProjectFile, targetPath?: string) => Promise<SavedProject | null>;
      getAppInfo: () => Promise<AppInfo>;
      checkForUpdates: () => Promise<UpdateInfo>;
      setWindowTitle: (title: string) => Promise<boolean>;
      confirmClose: () => Promise<boolean>;
      openExternal: (url: string) => Promise<boolean>;
      pickReportAttachment: () => Promise<ReportAttachment | null>;
      getReportAttachment: (filePath: string) => Promise<ReportAttachment>;
      sendReport: (payload: ReportPayload) => Promise<ReportSendResult>;
      getSettings: () => Promise<AppSettings>;
      setSettings: (next: Partial<AppSettings>) => Promise<AppSettings>;
      probe: (filePath: string) => Promise<VideoInfo>;
      probeMedia: (filePath: string) => Promise<MediaInfo>;
      generateThumbnail: (filePath: string, outputDir?: string) => Promise<ThumbnailResult>;
      useManualThumbnail: (videoPath: string, imagePath: string, outputDir?: string) => Promise<ThumbnailResult>;
      detectTrim: (filePath: string) => Promise<TrimRegion[]>;
      readSubtitle: (filePath: string) => Promise<string>;
      generateSubtitles: (filePath: string) => Promise<SubtitleCue[]>;
      translateSubtitles: (cues: SubtitleCue[], sourceLanguage: string, targetLanguage: string) => Promise<SubtitleCue[]>;
      exportSubtitles: (cues: SubtitleCue[], suggestedName: string) => Promise<string | null>;
      render: (filePath: string, removeRegions: TrimRegion[], layers: AudioLayer[], options: RenderOptions, subtitles?: SubtitleCue[]) => Promise<string>;
      onRenderProgress: (cb: (p: number) => void) => () => void;
      onSubtitleProgress: (cb: (message: string) => void) => () => void;
      onSubtitleTranslateProgress: (cb: (message: string) => void) => () => void;
      onCloseRequested: (cb: () => void) => () => void;
      openPath: (p: string) => Promise<string>;
      showItem: (p: string) => Promise<boolean>;
      readDataUrl: (p: string) => Promise<string>;
      mediaUrl: (p: string) => string;
      getPathForFile: (file: File) => string;
    };
  }
}

export {};
