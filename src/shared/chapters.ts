import type { AssistantChapter, SubtitleCue } from './types';

/**
 * Chapter timestamps are always computed here from caption boundaries. The
 * model only supplies titles, so a hallucinating model can never move a
 * chapter marker to a timestamp that is not in the video.
 */

export interface ChapterCandidate {
  index: number;
  time: number;
  firstSentence: string;
}

function clean(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Sentence starts in source seconds. */
function sentenceStarts(cues: SubtitleCue[]): Array<{ time: number; text: string }> {
  const starts: Array<{ time: number; text: string }> = [];
  const sorted = [...cues]
    .filter(cue => cue.end > cue.start && cue.text.trim().length)
    .sort((a, b) => a.start - b.start);
  for (const cue of sorted) {
    const text = clean(cue.text);
    const previous = starts[starts.length - 1];
    if (!previous || cue.start - previous.time > 0.4) {
      starts.push({ time: Math.max(0, cue.start), text });
    } else if (!/[.!?]["'”’)]*$/.test(previous.text)) {
      previous.text = clean(`${previous.text} ${text}`);
    }
  }
  return starts;
}

export function buildChapterCandidates(
  cues: SubtitleCue[],
  duration: number,
  minGap = 120,
  maxGap = 300
): ChapterCandidate[] {
  if (duration < 240) return [];
  const starts = sentenceStarts(cues);
  if (!starts.length) return [];

  const candidates: ChapterCandidate[] = [];
  let nextTarget = minGap;
  let lastTime = 0;

  for (const start of starts) {
    if (start.time < minGap) continue;
    if (start.time < nextTarget) continue;
    if (start.time - lastTime < minGap) continue;
    if (candidates.length >= 12) break;
    candidates.push({
      index: candidates.length,
      time: Math.round(start.time * 1000) / 1000,
      firstSentence: start.text.slice(0, 160)
    });
    lastTime = start.time;
    nextTarget = lastTime + Math.min(maxGap, Math.max(minGap, (duration - lastTime) / 2));
  }

  // If gaps were too sparse, fall back to evenly spaced sentence starts so a
  // long video still gets chapter slots.
  if (!candidates.length) {
    let last = 0;
    for (const start of starts) {
      if (start.time < minGap || start.time - last < minGap) continue;
      candidates.push({
        index: candidates.length,
        time: Math.round(start.time * 1000) / 1000,
        firstSentence: start.text.slice(0, 160)
      });
      last = start.time;
      if (candidates.length >= 12) break;
    }
  }

  // Never place a chapter in the final 20 seconds.
  return candidates.filter(candidate => candidate.time < duration - 20);
}

export function mergeChapterTitles(
  candidates: ChapterCandidate[],
  titles: Array<{ index: number; title: string }>
): AssistantChapter[] {
  const byIndex = new Map<number, string>();
  for (const entry of titles) {
    if (!Number.isInteger(entry?.index)) continue;
    if (entry.index < 0 || entry.index >= candidates.length) continue;
    if (byIndex.has(entry.index)) continue;
    const title = clean(String(entry.title ?? '')).slice(0, 60);
    if (!title) continue;
    byIndex.set(entry.index, title);
  }

  const merged = candidates
    .filter(candidate => byIndex.has(candidate.index))
    .map(candidate => ({ time: candidate.time, title: byIndex.get(candidate.index)! }))
    .sort((a, b) => a.time - b.time);

  const out: AssistantChapter[] = [];
  let previous = -1;
  for (const chapter of merged) {
    if (chapter.time <= previous) continue;
    previous = chapter.time;
    out.push(chapter);
  }
  return out;
}
