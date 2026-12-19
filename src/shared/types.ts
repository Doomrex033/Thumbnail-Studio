export interface VideoInfo {
  path: string;
  name: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  size: number;
}

export interface ThumbnailResult {
  path: string;
  source: 'auto-selected' | 'fallback' | 'manual';
  confidence: number;
  frameTime: number;
}

export interface TrimRegion {
  start: number;
  end: number;
  type: 'silence' | 'repeat' | 'manual';
  reason: string;
}

export type MediaKind = 'audio' | 'video' | 'image';

export interface MediaInfo {
  path: string;
  name: string;
  kind: MediaKind;
  duration: number;
  hasAudio: boolean;
  hasVideo: boolean;
}

/** One piece of media placed on an extra timeline layer. Times are in source-video seconds. */
export interface AudioClip {
  id: string;
  path: string;
  name: string;
  kind: MediaKind;
  hasAudio: boolean;
  /** Full length of the media file. */
  mediaDuration: number;
  /** Placement on the source timeline. */
  start: number;
  end: number;
  /** In-point inside the media file. */
  offset: number;
  /** Per-clip gain, 0..1.5. */
  volume: number;
}

/** An extra timeline track. */
export interface AudioLayer {
  id: string;
  name: string;
  muted: boolean;
  /** Track gain, 0..1.5. */
  volume: number;
  clips: AudioClip[];
}

/** A red marker dropped at the playhead. Two marks define one removed range. */
export interface TimelineMark {
  id: string;
  time: number;
}

/** One word with a best-effort timestamp, in seconds. */
export interface SubtitleWord {
  text: string;
  start: number;
  end: number;
}

/**
 * One timed caption. Times are source-video seconds unless the cue has already
 * been mapped onto the edited output timeline.
 */
export interface SubtitleCue {
  id: string;
  start: number;
  end: number;
  text: string;
  /** Optional word timings (present when generated with DTW or estimated). */
  words?: SubtitleWord[];
}

export type CaptionStyle = 'segments' | 'chunked';

/** Where imported captions are timed: the original video or the edited output. */
export type SubtitleTiming = 'source' | 'output';

/** One imported or generated caption track, e.g. English or Hindi captions. */
export interface SubtitleTrack {
  id: string;
  name: string;
  /** ISO language code such as `en`, `hi`, or `und` when unknown. */
  language: string;
  cues: SubtitleCue[];
  timing: SubtitleTiming;
  origin: 'auto' | 'imported';
}

export interface RenderOptions {
  resolution: 'source' | '360p' | '480p' | '720p' | '1080p' | '1440p' | '4k';
  quality: 'high' | 'balanced' | 'fast';
  fps: 'source' | '24' | '30' | '60';
  audioBitrate: '192k' | '320k';
  outputDir: string;
}

export type AiProvider = 'local' | 'google' | 'custom';

export type ApiAuthHeader = 'bearer' | 'x-api-key';

export interface AppSettings {
  outputDir: string;
  silenceThresholdDb: number;
  minSilenceSeconds: number;
  paddingMs: number;
  repeatSensitivity: number;
  /** Master switch for AI features (metadata generation, AI panel). */
  aiEnabled: boolean;
  /** 'local' uses a GGUF pack; 'google' and 'custom' use cloud APIs. */
  aiProvider: AiProvider;
  /** Read-only flags: the renderer never receives the stored key itself. */
  hasGoogleApiKey: boolean;
  hasCustomApiKey: boolean;
  /** Public configuration for an OpenAI-compatible custom provider. */
  customApiName: string;
  customApiEndpoint: string;
  customApiModel: string;
  customApiAuthHeader: ApiAuthHeader;
}

/** The renderer may send a key once, but reading settings never returns it. */
export type SettingsPatch = Partial<AppSettings> & {
  googleApiKey?: string;
  customApiKey?: string;
};

export interface CustomProviderConfig {
  apiKey: string;
  endpoint: string;
  model: string;
  name?: string;
  authHeader?: ApiAuthHeader;
}

export interface ShortsSettings {
  targetDuration: number;
  minDuration: number;
  maxDuration: number;
  maxCandidates: number;
  captions: boolean;
  captionStyle: CaptionStyle;
  cropMode: 'face' | 'center';
  outputProfile: '1080x1920' | '720x1280';
}

export type ShortStatus = 'idle' | 'queued' | 'rendering' | 'done' | 'error';

export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ShortCandidate {
  id: string;
  start: number;
  end: number;
  duration: number;
  score: number;
  title: string;
  reasons: string[];
  keywords: string[];
  transcript: string;
  faceCount: number;
  crop: CropRect | null;
  selected: boolean;
  status: ShortStatus;
  outputPath?: string;
  error?: string;
}

export interface ShortsState {
  settings: ShortsSettings;
  candidates: ShortCandidate[];
}

export interface AssistantChapter {
  time: number;
  title: string;
}

export interface AssistantResult {
  titles: string[];
  description: string;
  tags: string[];
  hashtags: string[];
  chapters: AssistantChapter[];
  hook: string;
  modelId: string;
  generatedAt: string;
}

export interface ThumbnailCandidate {
  id: string;
  frameTime: number;
  score: number;
  path: string;
  faceCount: number;
  overlayText: string;
  crop: CropRect | null;
}

export interface ThumbnailOverlay {
  enabled: boolean;
  text: string;
  position: 'top' | 'center' | 'bottom';
  fontSize: number;
}

export interface ShortRenderRequest {
  videoPath: string;
  candidate: ShortCandidate;
  settings: ShortsSettings;
  cues: SubtitleCue[];
  outputDir: string;
  index: number;
}

export interface ShortsAnalysis {
  candidates: ShortCandidate[];
  keywords: string[];
  diagnostics: {
    windowsEvaluated: number;
    speechRateMedian: number;
  };
}

export interface ModelPackInfo {
  id: string;
  name: string;
  path: string;
  sizeBytes: number;
  context: number;
  license: string;
  sha256: string;
  installedAt: string;
}

export type LlmState = 'stopped' | 'loading' | 'ready' | 'error';

export interface LlmStatus {
  state: LlmState;
  modelId: string | null;
  error?: string;
}

export interface AssistantRequest {
  videoPath: string;
  cues: SubtitleCue[];
  outputLanguage: string;
  titleCount: number;
  includeChapters: boolean;
  tone: 'clear' | 'energetic' | 'technical' | 'friendly';
}

export interface AssistantModelOutput {
  titles: string[];
  description: string;
  tags: string[];
  hashtags: string[];
  hook: string;
  chapters: { index: number; title: string }[];
}

/** Everything a saved project needs to restore an editing session. */
export interface EditableProject {
  videoPath: string;
  renderOpts: RenderOptions;
  regions: TrimRegion[];
  detectedRegions: TrimRegion[];
  excluded: number[];
  clipIn: number;
  clipOut: number;
  marks: TimelineMark[];
  layers: AudioLayer[];
  subtitleTracks: SubtitleTrack[];
  activeSubtitleTrackId: string;
  captionTargetLanguage: string;
  captionStyle: CaptionStyle;
  thumbnail: ThumbnailResult | null;
  assistant: AssistantResult | null;
  shorts: ShortsState;
  thumbnailCandidates: ThumbnailCandidate[];
  thumbnailOverlay: ThumbnailOverlay;
}

/** On-disk `.tstudio` project file (plain UTF-8 JSON). */
export interface ProjectFile extends EditableProject {
  version: number;
  appVersion: string;
  savedAt: string;
  projectName: string;
}

export interface SavedProject {
  path: string;
  name: string;
  savedAt: string;
}

export interface AppInfo {
  version: string;
  platform: string;
  arch: string;
  electron: string;
}

export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  upToDate: boolean;
  notes: string;
  /** Human-facing release page, always available as a manual fallback. */
  downloadUrl: string;
  /** Direct installer URL used by the in-app updater (empty when offline). */
  installerUrl: string;
  installerName: string;
  sha512: string;
  size: number;
  checkedAt: string;
  offline: boolean;
  source: 'github' | 'bundled';
}

export interface UpdateProgress {
  stage: 'checking' | 'downloading' | 'verifying' | 'ready' | 'installing';
  percent: number;
  detail?: string;
}

/** Optional context passed when the Shorts card asks the player to play a clip. */
export interface PreviewRangeOptions {
  short?: boolean;
  crop?: CropRect | null;
}

export interface ReportAttachment {
  path: string;
  name: string;
  size: number;
  kind: 'image' | 'video';
}

export interface ReportPayload {
  subject: string;
  body: string;
  attachmentPath?: string;
}

export interface ReportSendResult {
  opened: boolean;
  reportPath: string;
  attachmentPath: string;
  mailtoUrl: string;
  error?: string;
}
