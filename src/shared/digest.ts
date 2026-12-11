import { contentWords, extractKeywords } from './keywords';
import type { SubtitleCue } from './types';

/**
 * Turn a caption track into a compact, deterministic prompt block. The digest
 * keeps the hook, the ending and a spread of distinctive sentences so a small
 * local model can describe a long video without reading the whole transcript.
 */

export interface DigestOptions {
  /** Hard cap on `text`, in characters. */
  maxChars?: number;
  /** Seconds of transcript treated as the hook. */
  hookSeconds?: number;
  /** How many distinctive sentences to sample. */
  sampleSentences?: number;
}

export interface TranscriptDigest {
  duration: number;
  wordCount: number;
  wordsPerMinute: number;
  hook: string;
  samples: string[];
  chapterOpenings: string[];
  ending: string;
  keywords: string[];
  text: string;
}

interface Sentence {
  start: number;
  end: number;
  text: string;
}

function clean(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function cueWords(cue: SubtitleCue): number {
  return cueWordsCount(cue.text);
}

function cueWordsCount(text: string): number {
  return clean(text).split(' ').filter(Boolean).length;
}

function sentencesFromCues(cues: SubtitleCue[], duration: number): Sentence[] {
  const sorted = [...cues]
    .filter(cue => cue.end > cue.start && cue.text.trim().length)
    .sort((a, b) => a.start - b.start);
  const sentences: Sentence[] = [];
  let current: Sentence | null = null;

  for (const cue of sorted) {
    const text = clean(cue.text);
    if (!text) continue;
    if (!current) {
      current = { start: cue.start, end: cue.end, text };
    } else if (cue.start - current.end <= 0.6 && !/[.!?]["'”’)]*$/.test(current.text)) {
      current.text = `${current.text} ${text}`;
      current.end = cue.end;
    } else {
      sentences.push(current);
      current = { start: cue.start, end: cue.end, text };
    }
  }
  if (current) sentences.push(current);

  if (!sentences.length) {
    return [{ start: 0, end: Math.max(1, duration), text: '' }];
  }
  return sentences;
}

function textInRange(sentences: Sentence[], start: number, end: number): string {
  const pieces = sentences
    .filter(sentence => sentence.end > start && sentence.start < end)
    .map(sentence => sentence.text);
  return clean(pieces.join(' '));
}

function truncateWords(text: string, maxWords: number): string {
  const words = text.split(' ').filter(Boolean);
  if (words.length <= maxWords) return text;
  return `${words.slice(0, maxWords).join(' ')}…`;
}

function distinctiveness(sentences: Sentence[], duration: number): number[] {
  const docs = sentences.map(sentence => new Set(contentWords(sentence.text)));
  const frequency = new Map<string, number>();
  for (const doc of docs) {
    for (const word of doc) frequency.set(word, (frequency.get(word) ?? 0) + 1);
  }
  const total = Math.max(1, docs.length);
  return sentences.map((sentence, index) => {
    const words = contentWords(sentence.text);
    if (!words.length) return 0;
    let idf = 0;
    for (const word of new Set(words)) idf += Math.log(1 + total / (frequency.get(word) ?? 1));
    const density = words.length / Math.max(1, cueWordsCount(sentence.text));
    // Spread samples across the timeline: a small penalty near the hook/end
    // keeps the highlight reel varied instead of clustered at the start.
    const position = duration > 0 ? (sentence.start + sentence.end) / 2 / duration : 0;
    const spread = 1 - Math.abs(position - 0.5) * 0.35;
    return (idf / words.length) * density * spread * Math.log(1 + words.length);
  });
}

/** First sentence after each of the supplied times (used for chapter openings). */
export function chapterOpenings(sentences: Sentence[], times: number[]): string[] {
  const out: string[] = [];
  for (const time of times) {
    const sentence = sentences.find(item => item.start >= time - 0.05);
    if (sentence && sentence.text) out.push(truncateWords(sentence.text, 40));
  }
  return out;
}

export function buildDigest(cues: SubtitleCue[], options: DigestOptions = {}): TranscriptDigest {
  const maxChars = Math.max(400, options.maxChars ?? 8000);
  const hookSeconds = Math.max(5, options.hookSeconds ?? 60);
  const sampleCount = Math.max(0, options.sampleSentences ?? 8);
  const duration = cues.reduce((max, cue) => Math.max(max, cue.end), 0);
  const sentences = sentencesFromCues(cues, duration);
  const wordCount = cues.reduce((sum, cue) => sum + cueWords(cue), 0);
  const wordsPerMinute = duration > 0 ? Math.round((wordCount / duration) * 60) : 0;

  const hook = truncateWords(textInRange(sentences, 0, Math.min(duration, hookSeconds)), 140);
  const ending = truncateWords(
    textInRange(sentences, Math.max(0, duration - 20), duration),
    90
  );

  const ranked = sentences
    .map((sentence, index) => ({ sentence, index, score: distinctiveness(sentences, duration)[index] }))
    .filter(item => item.sentence.text.length >= 20 && item.sentence.start > hookSeconds * 0.5)
    .sort((a, b) => b.score - a.score);

  const samples: string[] = [];
  for (const item of ranked) {
    if (samples.length >= sampleCount) break;
    samples.push(truncateWords(item.sentence.text, 45));
  }
  // Fill from any leftover spread when the transcript is short.
  if (samples.length < sampleCount) {
    for (const sentence of sentences) {
      if (samples.length >= sampleCount) break;
      if (sentence.text.length < 20) continue;
      if (samples.includes(truncateWords(sentence.text, 45))) continue;
      samples.push(truncateWords(sentence.text, 45));
    }
  }

  const keywords = extractKeywords(cues.map(cue => cue.text).join(' '), 12).map(keyword => keyword.phrase);
  const times: number[] = [];
  for (let time = 120; time < duration - 60; time += 180) times.push(time);
  const openings = chapterOpenings(sentences, times);

  const sections: string[] = [];
  sections.push(`Duration: ${formatDuration(duration)} (${Math.round(duration)}s)`);
  sections.push(`Words: ${wordCount} (${wordsPerMinute} words/minute)`);
  if (keywords.length) sections.push(`Keywords: ${keywords.join(', ')}`);
  if (hook) sections.push(`Opening (first ${Math.min(hookSeconds, Math.round(duration))}s):\n${hook}`);
  if (samples.length) sections.push(`Representative moments:\n${samples.map(sample => `- ${sample}`).join('\n')}`);
  if (openings.length) sections.push(`Chapter openings:\n${openings.map((opening, index) => `- ${opening}`).join('\n')}`);
  if (ending) sections.push(`Ending:\n${ending}`);

  let text = sections.join('\n\n');
  if (text.length > maxChars) {
    // Drop samples first; the hook and ending always survive.
    while (samples.length && text.length > maxChars) {
      samples.pop();
      const rebuilt = sections.filter(section => !section.startsWith('Representative moments:'));
      if (samples.length) rebuilt.push(`Representative moments:\n${samples.map(sample => `- ${sample}`).join('\n')}`);
      text = rebuilt.join('\n\n');
    }
  }
  if (text.length > maxChars) text = `${text.slice(0, maxChars - 1)}…`;

  return {
    duration,
    wordCount,
    wordsPerMinute,
    hook,
    samples,
    chapterOpenings: openings,
    ending,
    keywords,
    text
  };
}

function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}
