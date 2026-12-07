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

/**
 * One timed caption. Times are source-video seconds unless the cue has already
 * been mapped onto the edited output timeline.
 */
export interface SubtitleCue {
  id: string;
  start: number;
  end: number;
  text: string;
}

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

export interface AppSettings {
  outputDir: string;
  silenceThresholdDb: number;
  minSilenceSeconds: number;
  paddingMs: number;
  repeatSensitivity: number;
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
  thumbnail: ThumbnailResult | null;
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
  downloadUrl: string;
  checkedAt: string;
  offline: boolean;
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
