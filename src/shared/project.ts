import type {
  AudioLayer,
  AssistantChapter,
  AssistantResult,
  CaptionStyle,
  CropRect,
  EditableProject,
  ProjectFile,
  RenderOptions,
  ShortCandidate,
  ShortsSettings,
  ShortsState,
  SubtitleCue,
  SubtitleTrack,
  SubtitleWord,
  ThumbnailCandidate,
  ThumbnailOverlay,
  ThumbnailResult,
  TimelineMark,
  TrimRegion
} from './types';

export const PROJECT_VERSION = 2;
export const PROJECT_EXTENSION = 'tstudio';

export const DEFAULT_RENDER_OPTIONS: RenderOptions = {
  resolution: '1080p',
  quality: 'balanced',
  fps: 'source',
  audioBitrate: '192k',
  outputDir: ''
};

export const DEFAULT_SHORTS_SETTINGS: ShortsSettings = {
  targetDuration: 30,
  minDuration: 20,
  maxDuration: 60,
  maxCandidates: 8,
  captions: true,
  captionStyle: 'chunked',
  cropMode: 'face',
  outputProfile: '1080x1920'
};

export const DEFAULT_SHORTS_STATE: ShortsState = {
  settings: DEFAULT_SHORTS_SETTINGS,
  candidates: []
};

export const DEFAULT_THUMBNAIL_OVERLAY: ThumbnailOverlay = {
  enabled: false,
  text: '',
  position: 'bottom',
  fontSize: 64
};

const RESOLUTIONS = new Set<RenderOptions['resolution']>([
  'source', '360p', '480p', '720p', '1080p', '1440p', '4k'
]);
const QUALITIES = new Set<RenderOptions['quality']>(['high', 'balanced', 'fast']);
const FRAME_RATES = new Set<RenderOptions['fps']>(['source', '24', '30', '60']);
const AUDIO_BITRATES = new Set<RenderOptions['audioBitrate']>(['192k', '320k']);
const TRIM_TYPES = new Set<TrimRegion['type']>(['silence', 'repeat', 'manual']);
const TIMINGS = new Set<SubtitleTrack['timing']>(['source', 'output']);
const ORIGINS = new Set<SubtitleTrack['origin']>(['auto', 'imported']);
const CAPTION_STYLES = new Set<CaptionStyle>(['segments', 'chunked']);
const SHORT_STATUSES = new Set<ShortCandidate['status']>(['idle', 'queued', 'rendering', 'done', 'error']);

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function number(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function positiveNumber(value: unknown, fallback: number): number {
  const parsed = number(value, fallback);
  return parsed > 0 ? parsed : fallback;
}

export function fileStem(filePath: string): string {
  const base = text(filePath).split(/[\\/]/).pop() || '';
  return base.replace(/\.[^.]+$/, '');
}

export function projectNameFromPath(filePath: string): string {
  const base = text(filePath).split(/[\\/]/).pop() || '';
  return base.replace(/\.(tstudio|json)$/i, '') || 'Untitled project';
}

export function sanitizeFileName(name: string): string {
  const cleaned = text(name)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  return cleaned || 'Untitled project';
}

export function projectFileName(name: string): string {
  const stem = sanitizeFileName(name).replace(/\.(tstudio|json)$/i, '');
  return `${stem}.${PROJECT_EXTENSION}`;
}

function copyRegion(region: unknown): TrimRegion | null {
  if (!region || typeof region !== 'object') return null;
  const value = region as Partial<TrimRegion>;
  const start = Math.max(0, number(value.start));
  const end = Math.max(start, number(value.end));
  const type = TRIM_TYPES.has(value.type as TrimRegion['type'])
    ? (value.type as TrimRegion['type'])
    : 'manual';
  return { start, end, type, reason: text(value.reason, 'Manual cut') };
}

function copyMark(mark: unknown): TimelineMark | null {
  if (!mark || typeof mark !== 'object') return null;
  const value = mark as Partial<TimelineMark>;
  const time = Math.max(0, number(value.time));
  return { id: text(value.id, `mark-${time}`), time };
}

function copyWord(word: unknown): SubtitleWord | null {
  if (!word || typeof word !== 'object') return null;
  const value = word as Partial<SubtitleWord>;
  const label = text(value.text).replace(/\s+/g, ' ').trim();
  if (!label) return null;
  const start = Math.max(0, number(value.start));
  const end = Math.max(start, number(value.end));
  return { text: label, start, end };
}

function copyCue(cue: unknown, index: number): SubtitleCue | null {
  if (!cue || typeof cue !== 'object') return null;
  const value = cue as Partial<SubtitleCue>;
  const start = Math.max(0, number(value.start));
  const end = Math.max(start, number(value.end));
  const words = Array.isArray(value.words)
    ? value.words
        .flatMap(word => {
          const copied = copyWord(word);
          return copied ? [copied] : [];
        })
        .map(word => ({
          text: word.text,
          start: Math.min(end, Math.max(start, word.start)),
          end: Math.min(end, Math.max(start, word.end))
        }))
    : [];
  return {
    id: text(value.id, `cue-${index}`),
    start,
    end,
    text: text(value.text),
    ...(words.length ? { words } : {})
  };
}

function copyCrop(value: unknown): CropRect | null {
  if (!value || typeof value !== 'object') return null;
  const crop = value as Partial<CropRect>;
  const w = Math.max(2, Math.trunc(number(crop.w)));
  const h = Math.max(2, Math.trunc(number(crop.h)));
  return {
    x: Math.max(0, Math.trunc(number(crop.x))),
    y: Math.max(0, Math.trunc(number(crop.y))),
    w,
    h
  };
}

function stringList(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    const label = text(item).trim();
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label);
    if (out.length >= limit) break;
  }
  return out;
}

function copyShorts(value: unknown, duration: number): ShortsState {
  const raw = value && typeof value === 'object' ? (value as Partial<ShortsState>) : {};
  const settingsValue = raw.settings && typeof raw.settings === 'object'
    ? (raw.settings as Partial<ShortsSettings>)
    : {};
  const minDuration = Math.min(300, Math.max(5, number(settingsValue.minDuration, DEFAULT_SHORTS_SETTINGS.minDuration)));
  const maxDuration = Math.min(600, Math.max(minDuration, number(settingsValue.maxDuration, DEFAULT_SHORTS_SETTINGS.maxDuration)));
  const settings: ShortsSettings = {
    targetDuration: Math.min(maxDuration, Math.max(minDuration, number(settingsValue.targetDuration, DEFAULT_SHORTS_SETTINGS.targetDuration))),
    minDuration,
    maxDuration,
    maxCandidates: Math.min(24, Math.max(1, Math.trunc(number(settingsValue.maxCandidates, DEFAULT_SHORTS_SETTINGS.maxCandidates)))),
    captions: settingsValue.captions === undefined ? DEFAULT_SHORTS_SETTINGS.captions : Boolean(settingsValue.captions),
    captionStyle: CAPTION_STYLES.has(settingsValue.captionStyle as CaptionStyle)
      ? (settingsValue.captionStyle as CaptionStyle)
      : DEFAULT_SHORTS_SETTINGS.captionStyle,
    cropMode: settingsValue.cropMode === 'center' ? 'center' : 'face',
    outputProfile: settingsValue.outputProfile === '720x1280' ? '720x1280' : '1080x1920'
  };

  const seen = new Set<string>();
  const candidates = Array.isArray(raw.candidates)
    ? raw.candidates.flatMap((candidate, index) => {
        if (!candidate || typeof candidate !== 'object') return [];
        const short = candidate as Partial<ShortCandidate>;
        const start = Math.max(0, duration > 0 ? Math.min(number(short.start), duration) : number(short.start));
        const end = Math.max(start, duration > 0 ? Math.min(number(short.end), duration) : number(short.end));
        if (end - start < 1) return [];
        let id = text(short.id, `short-${index + 1}`);
        while (seen.has(id)) id = `${id}-${index + 1}`;
        seen.add(id);
        const status = SHORT_STATUSES.has(short.status as ShortCandidate['status'])
          ? (short.status as ShortCandidate['status'])
          : 'idle';
        const outputPath = text(short.outputPath).trim();
        const error = text(short.error).trim();
        return [{
          id,
          start,
          end,
          duration: end - start,
          score: Math.min(1, Math.max(0, number(short.score))),
          title: text(short.title).trim(),
          reasons: stringList(short.reasons, 12),
          keywords: stringList(short.keywords, 24),
          transcript: text(short.transcript),
          faceCount: Math.max(0, Math.trunc(number(short.faceCount))),
          crop: copyCrop(short.crop),
          selected: Boolean(short.selected),
          status,
          ...(outputPath ? { outputPath } : {}),
          ...(error ? { error } : {})
        }];
      })
    : [];

  return { settings, candidates };
}

function copyAssistant(value: unknown): AssistantResult | null {
  if (!value || typeof value !== 'object') return null;
  const assistant = value as Partial<AssistantResult>;
  const titles = stringList(assistant.titles, 10);
  const description = text(assistant.description).trim();
  if (!titles.length && !description) return null;
  const chapters = Array.isArray(assistant.chapters)
    ? assistant.chapters.flatMap(chapter => {
        if (!chapter || typeof chapter !== 'object') return [];
        const item = chapter as Partial<AssistantChapter>;
        const title = text(item.title).trim();
        if (!title) return [];
        return [{ time: Math.max(0, number(item.time)), title }];
      })
    : [];
  return {
    titles,
    description,
    tags: stringList(assistant.tags, 30),
    hashtags: stringList(assistant.hashtags, 10),
    chapters: chapters.sort((a, b) => a.time - b.time),
    hook: text(assistant.hook),
    modelId: text(assistant.modelId),
    generatedAt: text(assistant.generatedAt)
  };
}

function copyThumbnailCandidate(value: unknown, index: number, duration: number): ThumbnailCandidate | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<ThumbnailCandidate>;
  const preview = text(candidate.path).trim();
  if (!preview) return null;
  return {
    id: text(candidate.id, `thumb-${index + 1}`),
    frameTime: duration > 0
      ? Math.min(duration, Math.max(0, number(candidate.frameTime)))
      : Math.max(0, number(candidate.frameTime)),
    score: Math.min(1, Math.max(0, number(candidate.score))),
    path: preview,
    faceCount: Math.max(0, Math.trunc(number(candidate.faceCount))),
    overlayText: text(candidate.overlayText),
    crop: copyCrop(candidate.crop)
  };
}

function copyThumbnailOverlay(value: unknown): ThumbnailOverlay {
  const overlay = value && typeof value === 'object' ? (value as Partial<ThumbnailOverlay>) : {};
  return {
    enabled: Boolean(overlay.enabled),
    text: text(overlay.text),
    position: overlay.position === 'top' || overlay.position === 'center' ? overlay.position : 'bottom',
    fontSize: Math.min(200, Math.max(12, number(overlay.fontSize, DEFAULT_THUMBNAIL_OVERLAY.fontSize)))
  };
}

function copyLayer(layer: unknown, index: number): AudioLayer | null {
  if (!layer || typeof layer !== 'object') return null;
  const value = layer as Partial<AudioLayer> & { clips?: unknown[] };
  const clips = Array.isArray(value.clips)
    ? value.clips.flatMap((item, clipIndex) => {
        if (!item || typeof item !== 'object') return [];
        const clip = item as unknown as Record<string, unknown>;
        const path = text(clip.path);
        if (!path) return [];
        const kind = clip.kind === 'video' || clip.kind === 'image' ? clip.kind : 'audio';
        const start = Math.max(0, number(clip.start));
        const end = Math.max(start + 0.05, number(clip.end, start + 1));
        return [{
          id: text(clip.id, `clip-${index}-${clipIndex}`),
          path,
          name: text(clip.name, path.split(/[\\/]/).pop() || 'Media'),
          kind: kind as 'audio' | 'video' | 'image',
          hasAudio: Boolean(clip.hasAudio),
          mediaDuration: Math.max(0.05, number(clip.mediaDuration, end - start)),
          start,
          end,
          offset: Math.max(0, number(clip.offset)),
          volume: Math.min(1.5, Math.max(0, number(clip.volume, 1)))
        }];
      })
    : [];
  return {
    id: text(value.id, `layer-${index}`),
    name: text(value.name, `Layer ${index + 1}`),
    muted: Boolean(value.muted),
    volume: Math.min(1.5, Math.max(0, number(value.volume, 1))),
    clips
  };
}

function copyTrack(track: unknown, index: number): SubtitleTrack | null {
  if (!track || typeof track !== 'object') return null;
  const value = track as Partial<SubtitleTrack> & { cues?: unknown[] };
  const cues = Array.isArray(value.cues)
    ? value.cues.flatMap((cue, cueIndex) => {
        const copied = copyCue(cue, cueIndex);
        return copied ? [copied] : [];
      })
    : [];
  return {
    id: text(value.id, `subtitle-track-${index}`),
    name: text(value.name, `Captions ${index + 1}`),
    language: text(value.language, 'und'),
    cues,
    timing: TIMINGS.has(value.timing as SubtitleTrack['timing'])
      ? (value.timing as SubtitleTrack['timing'])
      : 'source',
    origin: ORIGINS.has(value.origin as SubtitleTrack['origin'])
      ? (value.origin as SubtitleTrack['origin'])
      : 'imported'
  };
}

function copyThumbnail(value: unknown): ThumbnailResult | null {
  if (!value || typeof value !== 'object') return null;
  const thumb = value as Partial<ThumbnailResult>;
  const path = text(thumb.path);
  if (!path) return null;
  const source = thumb.source === 'manual' || thumb.source === 'fallback'
    ? thumb.source
    : 'auto-selected';
  return {
    path,
    source,
    confidence: Math.min(1, Math.max(0, number(thumb.confidence, 1))),
    frameTime: Math.max(0, number(thumb.frameTime))
  };
}

/**
 * Fill in missing or malformed fields from a project file. Kept pure so the
 * same normalisation is used when saving, loading and dirty-checking.
 */
export function normalizeEditableProject(
  input: Partial<EditableProject> | null | undefined,
  duration = 0
): EditableProject {
  const value = input ?? {};
  const renderValue = (value.renderOpts ?? {}) as Partial<RenderOptions>;
  const renderOpts: RenderOptions = {
    resolution: RESOLUTIONS.has(renderValue.resolution as RenderOptions['resolution'])
      ? (renderValue.resolution as RenderOptions['resolution'])
      : DEFAULT_RENDER_OPTIONS.resolution,
    quality: QUALITIES.has(renderValue.quality as RenderOptions['quality'])
      ? (renderValue.quality as RenderOptions['quality'])
      : DEFAULT_RENDER_OPTIONS.quality,
    fps: FRAME_RATES.has(renderValue.fps as RenderOptions['fps'])
      ? (renderValue.fps as RenderOptions['fps'])
      : DEFAULT_RENDER_OPTIONS.fps,
    audioBitrate: AUDIO_BITRATES.has(renderValue.audioBitrate as RenderOptions['audioBitrate'])
      ? (renderValue.audioBitrate as RenderOptions['audioBitrate'])
      : DEFAULT_RENDER_OPTIONS.audioBitrate,
    outputDir: text(renderValue.outputDir)
  };

  const regions = Array.isArray(value.regions)
    ? value.regions.flatMap(region => {
        const copied = copyRegion(region);
        return copied ? [copied] : [];
      })
    : [];
  const detectedRegions = Array.isArray(value.detectedRegions)
    ? value.detectedRegions.flatMap(region => {
        const copied = copyRegion(region);
        return copied ? [copied] : [];
      })
    : [];
  const excluded = Array.isArray(value.excluded)
    ? [...new Set(value.excluded
        .map(item => Math.trunc(number(item, -1)))
        .filter(item => item >= 0))].sort((a, b) => a - b)
    : [];
  const marks = Array.isArray(value.marks)
    ? value.marks.flatMap(mark => {
        const copied = copyMark(mark);
        return copied ? [copied] : [];
      })
    : [];
  const layers = Array.isArray(value.layers)
    ? value.layers.flatMap((layer, index) => {
        const copied = copyLayer(layer, index);
        return copied ? [copied] : [];
      })
    : [];
  const subtitleTracks = Array.isArray(value.subtitleTracks)
    ? value.subtitleTracks.flatMap((track, index) => {
        const copied = copyTrack(track, index);
        return copied ? [copied] : [];
      })
    : [];

  let clipIn = Math.max(0, number(value.clipIn));
  let clipOut = Math.max(0, number(value.clipOut));
  if (duration > 0) {
    clipIn = Math.min(clipIn, duration);
    clipOut = clipOut > 0 ? Math.min(clipOut, duration) : duration;
    clipOut = Math.max(clipIn, clipOut);
  }

   const activeSubtitleTrackId = subtitleTracks.some(track => track.id === value.activeSubtitleTrackId)
    ? text(value.activeSubtitleTrackId)
    : subtitleTracks[0]?.id ?? '';

  const thumbnailCandidates = Array.isArray(value.thumbnailCandidates)
    ? value.thumbnailCandidates.flatMap((candidate, index) => {
        const copied = copyThumbnailCandidate(candidate, index, duration);
        return copied ? [copied] : [];
      })
    : [];

  return {
    videoPath: text(value.videoPath),
    renderOpts,
    regions,
    detectedRegions,
    excluded,
    clipIn,
    clipOut,
    marks,
    layers,
    subtitleTracks,
    activeSubtitleTrackId,
    captionTargetLanguage: text(value.captionTargetLanguage, 'original'),
    captionStyle: CAPTION_STYLES.has(value.captionStyle as CaptionStyle)
      ? (value.captionStyle as CaptionStyle)
      : 'segments',
    thumbnail: copyThumbnail(value.thumbnail),
    assistant: copyAssistant(value.assistant),
    shorts: copyShorts(value.shorts, duration),
    thumbnailCandidates,
    thumbnailOverlay: copyThumbnailOverlay(value.thumbnailOverlay)
  };
}

/**
 * Stable serialization used for dirty tracking. Field order never depends on
 * how an object was created or loaded, so a restored project is not marked as
 * changed just because its keys came from JSON.
 */
export function projectSnapshot(project: EditableProject): string {
  const value = normalizeEditableProject(project);
  return JSON.stringify({
    videoPath: value.videoPath,
    renderOpts: {
      resolution: value.renderOpts.resolution,
      quality: value.renderOpts.quality,
      fps: value.renderOpts.fps,
      audioBitrate: value.renderOpts.audioBitrate,
      outputDir: value.renderOpts.outputDir
    },
    regions: value.regions.map(region => ({
      start: region.start,
      end: region.end,
      type: region.type,
      reason: region.reason
    })),
    detectedRegions: value.detectedRegions.map(region => ({
      start: region.start,
      end: region.end,
      type: region.type,
      reason: region.reason
    })),
    excluded: value.excluded,
    clipIn: value.clipIn,
    clipOut: value.clipOut,
    marks: value.marks.map(mark => ({ id: mark.id, time: mark.time })),
    layers: value.layers.map(layer => ({
      id: layer.id,
      name: layer.name,
      muted: layer.muted,
      volume: layer.volume,
      clips: layer.clips.map(clip => ({
        id: clip.id,
        path: clip.path,
        name: clip.name,
        kind: clip.kind,
        hasAudio: clip.hasAudio,
        mediaDuration: clip.mediaDuration,
        start: clip.start,
        end: clip.end,
        offset: clip.offset,
        volume: clip.volume
      }))
    })),
    subtitleTracks: value.subtitleTracks.map(track => ({
      id: track.id,
      name: track.name,
      language: track.language,
      timing: track.timing,
      origin: track.origin,
      cues: track.cues.map(cue => ({
        id: cue.id,
        start: cue.start,
        end: cue.end,
        text: cue.text,
        ...(cue.words
          ? { words: cue.words.map(word => ({ text: word.text, start: word.start, end: word.end })) }
          : {})
      }))
    })),
    activeSubtitleTrackId: value.activeSubtitleTrackId,
    captionTargetLanguage: value.captionTargetLanguage,
    captionStyle: value.captionStyle,
    thumbnail: value.thumbnail
      ? {
          path: value.thumbnail.path,
          source: value.thumbnail.source,
          confidence: value.thumbnail.confidence,
          frameTime: value.thumbnail.frameTime
        }
      : null,
    assistant: value.assistant
      ? {
          titles: value.assistant.titles,
          description: value.assistant.description,
          tags: value.assistant.tags,
          hashtags: value.assistant.hashtags,
          chapters: value.assistant.chapters.map(chapter => ({ time: chapter.time, title: chapter.title })),
          hook: value.assistant.hook,
          modelId: value.assistant.modelId,
          generatedAt: value.assistant.generatedAt
        }
      : null,
    shorts: {
      settings: value.shorts.settings,
      candidates: value.shorts.candidates.map(candidate => ({
        id: candidate.id,
        start: candidate.start,
        end: candidate.end,
        duration: candidate.duration,
        score: candidate.score,
        title: candidate.title,
        reasons: candidate.reasons,
        keywords: candidate.keywords,
        transcript: candidate.transcript,
        faceCount: candidate.faceCount,
        crop: candidate.crop,
        selected: candidate.selected,
        status: candidate.status,
        outputPath: candidate.outputPath ?? '',
        error: candidate.error ?? ''
      }))
    },
    thumbnailCandidates: value.thumbnailCandidates.map(candidate => ({
      id: candidate.id,
      frameTime: candidate.frameTime,
      score: candidate.score,
      path: candidate.path,
      faceCount: candidate.faceCount,
      overlayText: candidate.overlayText,
      crop: candidate.crop
    })),
    thumbnailOverlay: value.thumbnailOverlay
  });
}

export function createProjectFile(
  project: EditableProject,
  projectName: string,
  appVersion: string
): ProjectFile {
  const value = normalizeEditableProject(project);
  return {
    ...value,
    version: PROJECT_VERSION,
    appVersion,
    savedAt: new Date().toISOString(),
    projectName: sanitizeFileName(projectName)
  };
}

export function isProjectFile(value: unknown): value is ProjectFile {
  if (!value || typeof value !== 'object') return false;
  const project = value as Partial<ProjectFile>;
  return Number(project.version) >= 1 || Array.isArray(project.subtitleTracks) ||
    Array.isArray(project.regions) || typeof project.videoPath === 'string';
}
