/**
 * Deterministic auto-shorts scoring. Everything here is pure: no ffmpeg, no
 * models, no filesystem. Face detection and rendering enrich the candidates
 * later in the main process.
 */
import { contentWords, extractKeywords, titleFromText } from './keywords';
import { distributeWordTimings } from './subtitles';
import type { KeepSegment } from './timeline';
import type {
  ShortCandidate,
  ShortsAnalysis,
  ShortsSettings,
  SubtitleCue,
  SubtitleWord
} from './types';

export interface SentenceUnit {
  start: number;
  end: number;
  text: string;
  words: SubtitleWord[];
  wordCount: number;
}

export interface ScoreFeatures {
  hook: number;
  keywordDensity: number;
  speechRate: number;
  pauseRatio: number;
  completeness: number;
  energy: number;
  sceneStability: number;
}

export interface ShortsAnalyzeOptions {
  settings: ShortsSettings;
  keeps: KeepSegment[];
  duration: number;
}

const SENTENCE_END = /[.!?]["'”’)]*$/;
const MAX_PAUSE_GAP = 0.6;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function bandScore(value: number, low: number, high: number): number {
  if (value >= low && value <= high) return 1;
  const margin = Math.max(0.001, (high - low) * 1.5);
  const distance = value < low ? low - value : value - high;
  return clamp(1 - distance / margin, 0, 1);
}

function normalize(values: number[]): number[] {
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (!Number.isFinite(min) || !Number.isFinite(max) || max - min < 1e-6) {
    return values.map(() => 0.5);
  }
  return values.map(value => (value - min) / (max - min));
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function cueWords(cue: SubtitleCue): SubtitleWord[] {
  if (cue.words?.length) return cue.words;
  return distributeWordTimings(cue.text, cue.start, cue.end);
}

/** Build sentence-level units, optionally clamped inside the kept ranges. */
export function buildSentenceUnits(cues: SubtitleCue[], keeps: KeepSegment[] = []): SentenceUnit[] {
  const units: SentenceUnit[] = [];

  for (const cue of cues) {
    const words = cueWords(cue);
    if (!words.length) continue;
    let current: SubtitleWord[] = [];

    const flush = () => {
      if (!current.length) return;
      const start = current[0].start;
      const end = Math.max(start, current[current.length - 1].end);
      units.push({
        start,
        end,
        text: current.map(word => word.text).join(' ').replace(/\s+/g, ' ').trim(),
        words: current,
        wordCount: current.length
      });
      current = [];
    };

    for (let index = 0; index < words.length; index += 1) {
      const word = words[index];
      current.push(word);
      const next = words[index + 1];
      const endsSentence = SENTENCE_END.test(word.text.trim());
      const longPause = next ? next.start - word.end > MAX_PAUSE_GAP : false;
      if (endsSentence || longPause) flush();
    }
    flush();
  }

  units.sort((a, b) => a.start - b.start);
  if (!keeps.length) return units;

  const clipped: SentenceUnit[] = [];
  for (const unit of units) {
    for (const [keepStart, keepEnd] of keeps) {
      const start = Math.max(unit.start, keepStart);
      const end = Math.min(unit.end, keepEnd);
      if (end - start < 0.15) continue;
      const words = unit.words
        .filter(word => word.end > start && word.start < end)
        .map(word => ({
          text: word.text,
          start: Math.max(start, Math.min(word.start, end)),
          end: Math.max(start, Math.min(word.end, end))
        }))
        .filter(word => word.end >= word.start && word.text.length > 0);
      clipped.push({
        start,
        end,
        text: words.length ? words.map(word => word.text).join(' ').replace(/\s+/g, ' ').trim() : unit.text,
        words,
        wordCount: words.length || unit.wordCount
      });
    }
  }

  return clipped.sort((a, b) => a.start - b.start);
}

function hookScore(text: string): number {
  const lower = ` ${text.toLowerCase()} `;
  let score = 0.3;
  if (text.includes('?')) score = 0.9;
  if (/\b(how to|how i|why|what if|the truth about|most people|stop doing|never|mistake|secret|nobody tells you)\b/.test(lower)) {
    score = Math.max(score, 0.85);
  }
  if (/\b(you|your|i|we)\b/.test(lower)) score = Math.max(score, 0.65);
  if (/\b(but|however|actually|instead|here's|here is)\b/.test(lower)) score = Math.max(score, 0.7);
  if (/\b\d{1,3}(%| percent|x| times)?\b/.test(lower)) score = Math.max(score, 0.75);
  return clamp(score, 0, 1);
}

function keywordHits(text: string, keywords: Array<{ phrase: string; score: number }>): number {
  const lower = ` ${text.toLowerCase()} `;
  let total = 0;
  for (const keyword of keywords) {
    if (lower.includes(` ${keyword.phrase} `) || lower.includes(keyword.phrase)) {
      total += keyword.score;
    }
  }
  return total;
}

function uniqueWindows(windows: Array<{ start: number; end: number; units: SentenceUnit[] }>) {
  const seen = new Set<string>();
  return windows.filter(window => {
    const key = `${window.start.toFixed(2)}-${window.end.toFixed(2)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function buildWindows(units: SentenceUnit[], options: ShortsAnalyzeOptions) {
  const { settings, keeps } = options;
  const target = clamp(settings.targetDuration, 5, 180);
  const minDuration = Math.min(clamp(settings.minDuration, 3, 300), target);
  const maxDuration = Math.max(clamp(settings.maxDuration, minDuration, 600), target);
  const stride = 5;
  const starts = units.map(unit => unit.start);
  const windows: Array<{ start: number; end: number; units: SentenceUnit[] }> = [];

  const segs: KeepSegment[] = keeps.length ? keeps : [[0, Math.max(target, options.duration || units[units.length - 1].end)]];

  for (const [keepStart, keepEndRaw] of segs) {
    const keepEnd = Math.max(keepStart, keepEndRaw);
    if (keepEnd - keepStart < 3) continue;
    for (let cursor = keepStart; cursor + 2 < keepEnd; cursor += stride) {
      // Snap the start forward to a sentence boundary inside this keep.
      const startIndex = starts.findIndex(start => start >= cursor - 0.35 && start < keepEnd - 1);
      if (startIndex < 0) break;
      const start = Math.max(keepStart, units[startIndex].start);
      const inside = units.filter(unit => unit.start >= start - 0.05 && unit.end <= keepEnd + 0.05);
      if (!inside.length) continue;

      const ideal = start + target;
      let bestEnd = -1;
      let bestDelta = Number.POSITIVE_INFINITY;
      for (const unit of inside) {
        if (unit.start < start - 0.05) continue;
        const duration = unit.end - start;
        if (duration < Math.min(minDuration, keepEnd - start)) continue;
        if (duration > maxDuration) continue;
        const delta = Math.abs(unit.end - ideal);
        if (delta < bestDelta) {
          bestDelta = delta;
          bestEnd = unit.end;
        }
      }
      if (bestEnd < 0) {
        // Fall back to the closest sentence end in the keep.
        for (const unit of inside) {
          const duration = unit.end - start;
          if (duration < Math.min(5, keepEnd - start)) continue;
          if (duration > maxDuration) continue;
          const delta = Math.abs(unit.end - ideal);
          if (delta < bestDelta) {
            bestDelta = delta;
            bestEnd = unit.end;
          }
        }
      }
      if (bestEnd < 0) continue;
      if (bestEnd - start < Math.min(5, keepEnd - start)) continue;

      const windowUnits = inside.filter(unit => unit.start >= start - 0.05 && unit.end <= bestEnd + 0.05);
      if (!windowUnits.length) continue;
      windows.push({ start, end: bestEnd, units: windowUnits });
      if (start >= keepEnd - 1) break;
    }
  }

  return uniqueWindows(windows);
}

function featuresForWindow(
  window: { start: number; end: number; units: SentenceUnit[] },
  keywords: Array<{ phrase: string; score: number }>
): { features: ScoreFeatures; text: string; rawWordsPerSecond: number } {
  const duration = Math.max(0.2, window.end - window.start);
  const text = window.units.map(unit => unit.text).join(' ').replace(/\s+/g, ' ').trim();
  const words = window.units.flatMap(unit => unit.words);
  const wordCount = words.length || window.units.reduce((sum, unit) => sum + unit.wordCount, 0);
  const spoken = words.reduce((sum, word) => sum + Math.max(0, word.end - word.start), 0);
  const spokenSeconds = Math.max(0.15, spoken);
  const wordsPerSecond = wordCount / spokenSeconds;
  const pauseRatio = clamp(1 - spokenSeconds / duration, 0, 0.95);

  const opening = window.units
    .filter(unit => unit.start < window.start + 5)
    .map(unit => unit.text)
    .join(' ');
  const hook = hookScore(opening || text.slice(0, 180));
  const hits = keywordHits(text, keywords);
  const keywordDensity = clamp(hits / Math.max(0.6, duration * 0.08), 0, 1);
  const speechRate = bandScore(wordsPerSecond, 1.8, 3.2);
  const pause = 1 - clamp(pauseRatio / 0.35, 0, 1);
  const firstUnit = window.units[0];
  const lastUnit = window.units[window.units.length - 1];
  const complete = Math.abs(firstUnit.start - window.start) < 0.65 &&
    Math.abs(lastUnit.end - window.end) < 0.65 ? 1 : 0.5;

  return {
    features: {
      hook,
      keywordDensity,
      speechRate,
      pauseRatio: pause,
      completeness: complete,
      energy: 0,
      sceneStability: 1
    },
    text,
    rawWordsPerSecond: wordsPerSecond
  };
}

function titleForWindow(window: { units: SentenceUnit[] }, keywords: Array<{ phrase: string; score: number }>): string {
  let best = window.units[0];
  let bestScore = -1;
  for (const unit of window.units) {
    const score = unit.wordCount ? keywordHits(unit.text, keywords) / Math.sqrt(unit.wordCount) : 0;
    if (score > bestScore) {
      bestScore = score;
      best = unit;
    }
  }
  let title = titleFromText(best?.text ?? '', 8);
  if (contentWords(title).length < 3) {
    const fallback = contentWords(window.units.map(unit => unit.text).join(' ')).slice(0, 8);
    if (fallback.length >= 3) {
      title = fallback.join(' ');
      title = title.charAt(0).toUpperCase() + title.slice(1);
    }
  }
  return title;
}

function reasonsFor(features: ScoreFeatures): string[] {
  const reasons: string[] = [];
  if (features.hook >= 0.75) reasons.push('Strong opening hook');
  if (features.keywordDensity >= 0.5) reasons.push('High keyword density');
  if (features.completeness >= 1) reasons.push('Clean sentence boundaries');
  if (features.speechRate >= 0.8) reasons.push('Steady speaking pace');
  if (features.pauseRatio >= 0.8) reasons.push('Tight pacing');
  if (!reasons.length) reasons.push('Relevant, self-contained moment');
  return reasons.slice(0, 3);
}

function overlapRatio(
  a: { start: number; end: number },
  b: { start: number; end: number }
): number {
  const overlap = Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
  const shorter = Math.max(0.001, Math.min(a.end - a.start, b.end - b.start));
  return overlap / shorter;
}

/**
 * Slide sentence-aligned windows across the kept ranges, score them, and return
 * the best non-overlapping candidates.
 */
export function analyzeShorts(cues: SubtitleCue[], options: ShortsAnalyzeOptions): ShortsAnalysis {
  const units = buildSentenceUnits(cues, options.keeps);
  const transcript = cues.map(cue => cue.text).join(' ').replace(/\s+/g, ' ').trim();
  const keywords = extractKeywords(transcript, 15);

  if (units.length < 3) {
    return {
      candidates: [],
      keywords: keywords.map(keyword => keyword.phrase),
      diagnostics: { windowsEvaluated: 0, speechRateMedian: 0 }
    };
  }

  const windows = buildWindows(units, options);
  const evaluated = windows.map(window => featuresForWindow(window, keywords));
  const speechRates = evaluated.map(item => item.rawWordsPerSecond);
  const energyValues = normalize(speechRates);
  const rateMedian = median(speechRates);

  const raw = evaluated.map((item, index) => {
    const features = item.features;
    features.energy = energyValues[index];
    const score =
      0.22 * features.hook +
      0.20 * features.keywordDensity +
      0.16 * features.speechRate +
      0.12 * features.pauseRatio +
      0.12 * features.completeness +
      0.10 * features.energy +
      0.08 * features.sceneStability;
    return {
      window: windows[index],
      text: item.text,
      features,
      score
    };
  });

  const normalizedScores = normalize(raw.map(item => item.score));
  raw.forEach((item, index) => { item.score = normalizedScores[index]; });

  raw.sort((a, b) => b.score - a.score || a.window.start - b.window.start);

  const accepted: typeof raw = [];
  for (const item of raw) {
    const conflict = accepted.some(other =>
      overlapRatio(item.window, other.window) >= 0.2 ||
      (item.window.start >= other.window.start - 4 && item.window.start <= other.window.end + 4)
    );
    if (conflict) continue;
    accepted.push(item);
    if (accepted.length >= Math.max(1, options.settings.maxCandidates)) break;
  }

  accepted.sort((a, b) => a.window.start - b.window.start);

  const candidates: ShortCandidate[] = accepted.map((item, index) => {
    const duration = item.window.end - item.window.start;
    return {
      id: `short-${index + 1}`,
      start: item.window.start,
      end: item.window.end,
      duration,
      score: clamp(item.score, 0, 1),
      title: titleForWindow(item.window, keywords),
      reasons: reasonsFor(item.features),
      keywords: keywords
        .filter(keyword => item.text.toLowerCase().includes(keyword.phrase))
        .slice(0, 6)
        .map(keyword => keyword.phrase),
      transcript: item.text,
      faceCount: 0,
      crop: null,
      selected: true,
      status: 'idle'
    };
  });

  return {
    candidates,
    keywords: keywords.map(keyword => keyword.phrase),
    diagnostics: {
      windowsEvaluated: windows.length,
      speechRateMedian: Math.round(rateMedian * 100) / 100
    }
  };
}
