import type { AudioClip, AudioLayer } from './types';
import { totalKept, type KeepSegment } from './timeline';

export interface AudioMixSegment {
  clipId: string;
  path: string;
  /** In-point inside the media file for this keep-overlap. */
  mediaStart: number;
  /** Placement on the trimmed output timeline. */
  outputStart: number;
  duration: number;
  /** Combined clip + layer gain. */
  gain: number;
}

export interface VisualMixSegment {
  clipId: string;
  path: string;
  kind: 'video' | 'image';
  /** In-point inside the media file for this keep-overlap. */
  mediaStart: number;
  /** Placement on the trimmed output timeline. */
  outputStart: number;
  duration: number;
}

/** Map a time on the source timeline to the trimmed output timeline. */
export function outputTimeAt(keeps: KeepSegment[], sourceTime: number): number | null {
  let elapsed = 0;
  for (const [start, end] of keeps) {
    if (sourceTime >= start - 0.001 && sourceTime <= end + 0.001) {
      return elapsed + Math.min(Math.max(sourceTime - start, 0), end - start);
    }
    elapsed += Math.max(0, end - start);
  }
  return null;
}

/**
 * Map the preview clock (source time inside the main video, extended source
 * time after its last kept frame) to the final output timeline.
 */
export function outputTimeForPlayback(keeps: KeepSegment[], time: number): number | null {
  if (!keeps.length) return null;
  const total = totalKept(keeps);
  const baseEnd = keeps[keeps.length - 1][1];
  if (time >= baseEnd - 0.001) return total + Math.max(0, time - baseEnd);
  return outputTimeAt(keeps, time);
}

/**
 * Map a time on the edited output timeline back to the preview clock (source
 * time inside the main video, extended source time after its last kept frame).
 */
export function sourceTimeForPlayback(keeps: KeepSegment[], outputTime: number): number {
  if (!keeps.length) return Math.max(0, outputTime);
  const total = totalKept(keeps);
  if (outputTime >= total) {
    return keeps[keeps.length - 1][1] + Math.max(0, outputTime - total);
  }

  let elapsed = 0;
  for (const [start, end] of keeps) {
    const duration = Math.max(0, end - start);
    if (outputTime < elapsed + duration) {
      return start + Math.max(0, outputTime - elapsed);
    }
    elapsed += duration;
  }
  return keeps[keeps.length - 1][1];
}

/**
 * Split every layer clip against the kept ranges so render can place each
 * audible slice on the final output timeline.
 */
export function audioMixSegments(layers: AudioLayer[], keeps: KeepSegment[]): AudioMixSegment[] {
  const segments: AudioMixSegment[] = [];

  for (const layer of layers) {
    if (layer.muted) continue;
    for (const clip of layer.clips) {
      if (!clip.hasAudio) continue;
      const gain = Math.max(0, Math.min(1.5, clip.volume)) * Math.max(0, Math.min(1.5, layer.volume));
      if (gain <= 0.0001) continue;

      for (const [keepStart, keepEnd] of keeps) {
        const start = Math.max(clip.start, keepStart);
        const end = Math.min(clip.end, keepEnd);
        const duration = end - start;
        if (duration < 0.01) continue;

        const outputStart = outputTimeAt(keeps, start);
        if (outputStart == null) continue;

        segments.push({
          clipId: clip.id,
          path: clip.path,
          mediaStart: clip.offset + (start - clip.start),
          outputStart,
          duration,
          gain
        });
      }
    }
  }

  return segments;
}

/** Map every visual layer clip (video or image) onto the kept output timeline. */
export function visualMixSegments(layers: AudioLayer[], keeps: KeepSegment[]): VisualMixSegment[] {
  const segments: VisualMixSegment[] = [];

  for (const layer of layers) {
    for (const clip of layer.clips) {
      if (clip.kind !== 'video' && clip.kind !== 'image') continue;

      for (const [keepStart, keepEnd] of keeps) {
        const start = Math.max(clip.start, keepStart);
        const end = Math.min(clip.end, keepEnd);
        const duration = end - start;
        if (duration < 0.01) continue;

        const outputStart = outputTimeAt(keeps, start);
        if (outputStart == null) continue;

        segments.push({
          clipId: clip.id,
          path: clip.path,
          kind: clip.kind,
          mediaStart: clip.offset + (start - clip.start),
          outputStart,
          duration
        });
      }
    }
  }

  return segments;
}

/** Last time covered by any extra-layer clip. */
export function mediaEnd(layers: AudioLayer[]): number {
  let end = 0;
  for (const layer of layers) {
    for (const clip of layer.clips) end = Math.max(end, clip.end);
  }
  return end;
}

/**
 * Extra output time created by layer media that sits after the main video's
 * last kept frame. The main video is held on its last frame while these clips
 * play, so a second video placed after the first one continues the timeline.
 */
export function extensionDuration(layers: AudioLayer[], baseEnd: number): number {
  return Math.max(0, mediaEnd(layers) - Math.max(0, baseEnd));
}

/** Audible layer slices that live after the main video's last kept frame. */
export function extensionAudioSegments(
  layers: AudioLayer[],
  baseEnd: number,
  mainOutputEnd: number
): AudioMixSegment[] {
  const segments: AudioMixSegment[] = [];

  for (const layer of layers) {
    if (layer.muted) continue;
    for (const clip of layer.clips) {
      if (!clip.hasAudio) continue;
      if (clip.end <= baseEnd + 0.01) continue;

      const start = Math.max(clip.start, baseEnd);
      const duration = clip.end - start;
      if (duration < 0.01) continue;

      const gain = Math.max(0, Math.min(1.5, clip.volume)) * Math.max(0, Math.min(1.5, layer.volume));
      if (gain <= 0.0001) continue;

      segments.push({
        clipId: clip.id,
        path: clip.path,
        mediaStart: clip.offset + (start - clip.start),
        outputStart: mainOutputEnd + (start - baseEnd),
        duration,
        gain
      });
    }
  }

  return segments;
}

/** Visual slices for layer media placed after the main video's last kept frame. */
export function extensionVisualSegments(
  layers: AudioLayer[],
  baseEnd: number,
  mainOutputEnd: number
): VisualMixSegment[] {
  const segments: VisualMixSegment[] = [];

  for (const layer of layers) {
    for (const clip of layer.clips) {
      if (clip.kind !== 'video' && clip.kind !== 'image') continue;
      if (clip.end <= baseEnd + 0.01) continue;

      const start = Math.max(clip.start, baseEnd);
      const duration = clip.end - start;
      if (duration < 0.01) continue;

      segments.push({
        clipId: clip.id,
        path: clip.path,
        kind: clip.kind,
        mediaStart: clip.offset + (start - clip.start),
        outputStart: mainOutputEnd + (start - baseEnd),
        duration
      });
    }
  }

  return segments;
}

/** Total output length of all visual media on a layer (for UI summaries). */
export function layerLength(layer: AudioLayer): number {
  return layer.clips.reduce((sum, clip) => sum + Math.max(0, clip.end - clip.start), 0);
}

export function clipIsActive(clip: AudioClip, time: number): boolean {
  return time >= clip.start - 0.02 && time < clip.end - 0.02;
}
