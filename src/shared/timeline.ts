import type { TrimRegion } from './types';

export type KeepSegment = [start: number, end: number];

/** Convert removable regions into the keep ranges the player/renderer should play. */
export function keepSegments(regions: TrimRegion[], duration: number): KeepSegment[] {
  if (duration <= 0) return [];

  const sorted = [...regions].sort((a, b) => a.start - b.start);
  if (!sorted.length) return [[0, duration]];

  const keeps: KeepSegment[] = [];
  let cursor = 0;

  for (const region of sorted) {
    if (region.start > cursor + 0.05) keeps.push([cursor, Math.min(region.start, duration)]);
    cursor = Math.max(cursor, region.end);
  }
  if (cursor < duration - 0.05) keeps.push([cursor, duration]);

  return keeps;
}

export function totalKept(keeps: KeepSegment[]): number {
  return keeps.reduce((sum, [start, end]) => sum + Math.max(0, end - start), 0);
}

export function isTimeKept(keeps: KeepSegment[], time: number): boolean {
  return keeps.some(([start, end]) => time >= start - 0.02 && time < end - 0.02);
}

export function keepAt(keeps: KeepSegment[], time: number): KeepSegment | null {
  return keeps.find(([start, end]) => time >= start - 0.02 && time < end - 0.02) ?? null;
}

/** Move a seek target out of a removed region and onto the next kept frame. */
export function snapToKeep(keeps: KeepSegment[], time: number, duration: number): number {
  if (!keeps.length) return 0;
  if (isTimeKept(keeps, time)) return time;

  const next = keeps.find(([start]) => start > time);
  if (next) return next[0];
  return keeps[keeps.length - 1][1];
}
