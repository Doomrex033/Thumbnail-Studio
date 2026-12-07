import type {
  AudioLayer,
  EditableProject,
  ProjectFile,
  RenderOptions,
  SubtitleCue,
  SubtitleTrack,
  ThumbnailResult,
  TimelineMark,
  TrimRegion
} from './types';

export const PROJECT_VERSION = 1;
export const PROJECT_EXTENSION = 'tstudio';

export const DEFAULT_RENDER_OPTIONS: RenderOptions = {
  resolution: '1080p',
  quality: 'balanced',
  fps: 'source',
  audioBitrate: '192k',
  outputDir: ''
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

function copyCue(cue: unknown, index: number): SubtitleCue | null {
  if (!cue || typeof cue !== 'object') return null;
  const value = cue as Partial<SubtitleCue>;
  const start = Math.max(0, number(value.start));
  const end = Math.max(start, number(value.end));
  return {
    id: text(value.id, `cue-${index}`),
    start,
    end,
    text: text(value.text)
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
    thumbnail: copyThumbnail(value.thumbnail)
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
        text: cue.text
      }))
    })),
    activeSubtitleTrackId: value.activeSubtitleTrackId,
    captionTargetLanguage: value.captionTargetLanguage,
    thumbnail: value.thumbnail
      ? {
          path: value.thumbnail.path,
          source: value.thumbnail.source,
          confidence: value.thumbnail.confidence,
          frameTime: value.thumbnail.frameTime
        }
      : null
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
