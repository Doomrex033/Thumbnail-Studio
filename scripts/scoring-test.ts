/**
 * Pure auto-shorts scoring tests. No ffmpeg, no models.
 *
 * Run: npx tsx scripts/scoring-test.ts
 */
import { extractKeywords } from '../src/shared/keywords';
import { analyzeShorts, buildSentenceUnits } from '../src/shared/scoring';
import { DEFAULT_SHORTS_SETTINGS } from '../src/shared/project';
import type { KeepSegment } from '../src/shared/timeline';
import type { ShortsSettings, SubtitleCue } from '../src/shared/types';

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function makeCue(id: string, start: number, text: string, wordSeconds = 0.4): SubtitleCue {
  const words = text.trim().split(/\s+/).filter(Boolean);
  let cursor = start;
  const timed = words.map(word => {
    const entry = { text: word, start: cursor, end: cursor + wordSeconds * 0.85 };
    cursor += wordSeconds;
    return entry;
  });
  return {
    id,
    start,
    end: timed.length ? timed[timed.length - 1].end : start,
    text,
    words: timed
  };
}

const cues: SubtitleCue[] = [
  makeCue('f1', 0, 'So anyway we were just talking about random things.'),
  makeCue('hook', 10, 'How do you fix a broken export without losing your work?'),
  makeCue('f2', 20, 'And then we moved on to another topic entirely.'),
  makeCue('f3', 32, 'It was a normal day with nothing special happening.'),
  makeCue('payoff', 70, 'This simple export trick saves hours every single week because it removes duplicate frames.'),
  makeCue('f4', 92, 'Later we talked about the weather and other small details.'),
  makeCue('end', 108, 'That is everything for today, thanks for watching.')
];

const duration = 120;
const keeps: KeepSegment[] = [[0, duration]];
const settings: ShortsSettings = { ...DEFAULT_SHORTS_SETTINGS, targetDuration: 14, minDuration: 8, maxDuration: 24, maxCandidates: 5 };

const analysis = analyzeShorts(cues, { settings, keeps, duration });
expect(analysis.candidates.length > 0, 'A transcript with clear moments should produce candidates.');
const top = analysis.candidates[0];
const overlaps = (start: number, end: number) => top.start < end && top.end > start;
expect(overlaps(10, 18) || overlaps(70, 82),
  `Top candidate should cover the hook or the payoff, got ${top.start}-${top.end}.`);
expect(!(overlaps(0, 8) && !overlaps(10, 18) && !overlaps(70, 82)),
  'Top candidate should not be pure filler.');
expect(top.title.split(/\s+/).length >= 3, `Titles should have at least three words, got "${top.title}".`);
expect(top.score >= 0 && top.score <= 1, 'Scores should be normalized to 0..1.');
expect(top.selected, 'Candidates should start selected for the queue.');

// Every candidate must sit inside one keep segment.
const splitKeeps: KeepSegment[] = [[0, 40], [60, 100]];
const splitAnalysis = analyzeShorts(cues, { settings, keeps: splitKeeps, duration });
for (const candidate of splitAnalysis.candidates) {
  expect(splitKeeps.some(([start, end]) => candidate.start >= start - 0.01 && candidate.end <= end + 0.01),
    `Candidate ${candidate.start}-${candidate.end} crossed a keep boundary.`);
}

// Overlap suppression: no accepted pair may overlap more than 20%.
for (let i = 0; i < analysis.candidates.length; i += 1) {
  for (let j = i + 1; j < analysis.candidates.length; j += 1) {
    const a = analysis.candidates[i];
    const b = analysis.candidates[j];
    const overlap = Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
    const shorter = Math.min(a.end - a.start, b.end - b.start);
    expect(overlap / shorter < 0.2, 'Candidates should not overlap heavily.');
  }
}

// Deterministic across repeated runs.
const again = analyzeShorts(cues, { settings, keeps, duration });
expect(JSON.stringify(analysis) === JSON.stringify(again), 'Scoring output should be deterministic.');

// Empty transcript is safe.
const empty = analyzeShorts([], { settings, keeps, duration });
expect(empty.candidates.length === 0 && empty.keywords.length === 0, 'An empty transcript should return no candidates.');

// One long cue still splits into sentences around punctuation.
const longCue = makeCue('long', 0, 'First sentence here. Second sentence follows. Third one ends it.', 0.5);
const units = buildSentenceUnits([longCue]);
expect(units.length >= 3, `One long cue should split into sentences, got ${units.length}.`);

// Keyword extraction prefers meaningful repeated phrases.
const keywords = extractKeywords(
  'In this offline video editor we keep video editing private. This offline video editor never uploads your video, so video editing stays local.',
  8
);
expect(keywords.length > 0, 'Keyword extraction should return phrases.');
expect(keywords.some(keyword => /offline|video|editing|editor/.test(keyword.phrase)),
  `Expected transcript keywords, got ${keywords.map(keyword => keyword.phrase).join(', ')}.`);
expect(keywords.every(keyword => keyword.score >= 0 && keyword.score <= 1), 'Keyword scores should be normalized.');

// Settings clamp: a short target yields short candidates.
const shortSettings: ShortsSettings = { ...settings, targetDuration: 8, minDuration: 5, maxDuration: 10 };
const shortAnalysis = analyzeShorts(cues, { settings: shortSettings, keeps, duration });
expect(shortAnalysis.candidates.every(candidate => candidate.duration <= 10.5),
  'Candidates should respect the maximum duration.');

console.log('SCORING TEST PASSED');
