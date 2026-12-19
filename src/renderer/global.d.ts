import type {
  AppInfo,
  AppSettings,
  AssistantRequest,
  AssistantResult,
  AudioLayer,
  CropRect,
  LlmStatus,
  MediaInfo,
  ModelPackInfo,
  ProjectFile,
  RenderOptions,
  ReportAttachment,
  ReportPayload,
  ReportSendResult,
  SavedProject,
  SettingsPatch,
  ShortRenderRequest,
  ShortsAnalysis,
  ShortsSettings,
  SubtitleCue,
  ThumbnailCandidate,
  ThumbnailOverlay,
  ThumbnailResult,
  TrimRegion,
  UpdateInfo,
  UpdateProgress,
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
      checkForUpdatesOnline: () => Promise<UpdateInfo>;
      downloadUpdate: (info: UpdateInfo) => Promise<string>;
      installUpdate: () => Promise<boolean>;
      onUpdateProgress: (cb: (progress: UpdateProgress) => void) => () => void;
      onUpdateAvailable: (cb: (info: UpdateInfo) => void) => () => void;
      setWindowTitle: (title: string) => Promise<boolean>;
      confirmClose: () => Promise<boolean>;
      openExternal: (url: string) => Promise<boolean>;
      pickReportAttachment: () => Promise<ReportAttachment | null>;
      getReportAttachment: (filePath: string) => Promise<ReportAttachment>;
      sendReport: (payload: ReportPayload) => Promise<ReportSendResult>;
      getSettings: () => Promise<AppSettings>;
      setSettings: (next: SettingsPatch) => Promise<AppSettings>;
      probe: (filePath: string) => Promise<VideoInfo>;
      probeMedia: (filePath: string) => Promise<MediaInfo>;
      generateThumbnail: (filePath: string, outputDir?: string) => Promise<ThumbnailResult>;
      generateThumbnailCandidates: (videoPath: string, outputDir: string, count?: number) => Promise<ThumbnailCandidate[]>;
      composeThumbnail: (payload: {
        videoPath: string;
        frameTime: number;
        crop: CropRect | null;
        overlay: ThumbnailOverlay;
        outputDir?: string;
      }) => Promise<ThumbnailResult>;
      generateThumbnailPhrases: (snippets: string[], duration: number) => Promise<string[]>;
      onThumbnailCandidatesProgress: (cb: (stage: string, percent: number) => void) => () => void;
      useManualThumbnail: (videoPath: string, imagePath: string, outputDir?: string) => Promise<ThumbnailResult>;
      detectTrim: (filePath: string) => Promise<TrimRegion[]>;
      readSubtitle: (filePath: string) => Promise<string>;
      generateSubtitles: (filePath: string) => Promise<SubtitleCue[]>;
      translateSubtitles: (cues: SubtitleCue[], sourceLanguage: string, targetLanguage: string) => Promise<SubtitleCue[]>;
      exportSubtitles: (cues: SubtitleCue[], suggestedName: string) => Promise<string | null>;
      render: (filePath: string, removeRegions: TrimRegion[], layers: AudioLayer[], options: RenderOptions, subtitles?: SubtitleCue[]) => Promise<string>;
      analyzeShorts: (videoPath: string, cues: SubtitleCue[], settings: ShortsSettings, keeps: Array<[number, number]>) => Promise<ShortsAnalysis>;
      planShortCrop: (videoPath: string, start: number, end: number, settings: ShortsSettings) => Promise<{ crop: CropRect; faceCount: number; confidence: number }>;
      shortCropPreview: (videoPath: string, start: number, crop: CropRect | null, profile: ShortsSettings['outputProfile']) => Promise<string>;
      renderShort: (payload: ShortRenderRequest) => Promise<string>;
      cancelShortRender: () => Promise<boolean>;
      onShortsProgress: (cb: (stage: string, percent: number) => void) => () => void;
      onShortRenderProgress: (cb: (payload: { id: string; percent: number }) => void) => () => void;
      listModelPacks: () => Promise<ModelPackInfo[]>;
      importModelPack: (mode?: 'file' | 'folder') => Promise<ModelPackInfo | null>;
      removeModelPack: (id: string) => Promise<boolean>;
      onModelImportProgress: (cb: (stage: string, percent: number) => void) => () => void;
      llmStatus: () => Promise<LlmStatus>;
      startLlm: (modelId: string) => Promise<LlmStatus>;
      stopLlm: () => Promise<LlmStatus>;
      generateAssistant: (request: AssistantRequest, modelId?: string) => Promise<AssistantResult>;
      cancelAssistant: () => Promise<boolean>;
      onAssistantToken: (cb: (token: string) => void) => () => void;
      onAssistantProgress: (cb: (stage: string, percent: number) => void) => () => void;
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
