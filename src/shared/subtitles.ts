import type { SubtitleCue, SubtitleWord } from './types';
import { outputTimeAt } from './audio';
import type { KeepSegment } from './timeline';

const TIME_PATTERN = /(?:(\d{1,2}):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?/;

/** Parse `HH:MM:SS,mmm`, `MM:SS.mmm` or `HH:MM:SS.mmm` into seconds. */
export function parseSubtitleTime(value: string): number {
  const match = TIME_PATTERN.exec(value.trim());
  if (!match) return Number.NaN;
  const [, rawHours, rawMinutes, rawSeconds, rawFraction] = match;
  const hours = rawHours ? Number(rawHours) : 0;
  const fraction = rawFraction ? Number(rawFraction.padEnd(3, '0')) / 1000 : 0;
  return hours * 3600 + Number(rawMinutes) * 60 + Number(rawSeconds) + fraction;
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function cleanCueText(raw: string): string {
  return decodeEntities(
    raw
      .replace(/<[^>]+>/g, '')
      .replace(/\{\\[^}]*\}/g, '')
  )
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

export interface SubtitleLanguageOption {
  code: string;
  label: string;
  aliases: string[];
}

/** Languages offered for caption tracks; codes are ISO 639-1 where possible. */
export const SUBTITLE_LANGUAGES: SubtitleLanguageOption[] = [
  { code: 'und', label: 'Original / unspecified', aliases: [] },
  { code: 'en', label: 'English', aliases: ['en', 'eng', 'english'] },
  { code: 'hi', label: 'Hindi', aliases: ['hi', 'hin', 'hindi'] },
  { code: 'es', label: 'Spanish', aliases: ['es', 'spa', 'spanish', 'espanol', 'español'] },
  { code: 'fr', label: 'French', aliases: ['fr', 'fre', 'fra', 'french', 'francais', 'français'] },
  { code: 'de', label: 'German', aliases: ['de', 'ger', 'deu', 'german', 'deutsch'] },
  { code: 'pt', label: 'Portuguese', aliases: ['pt', 'por', 'portuguese', 'portugues', 'português'] },
  { code: 'ar', label: 'Arabic', aliases: ['ar', 'ara', 'arabic'] },
  { code: 'zh', label: 'Chinese', aliases: ['zh', 'zho', 'chi', 'chinese', 'mandarin', 'cantonese'] },
  { code: 'ja', label: 'Japanese', aliases: ['ja', 'jpn', 'japanese'] },
  { code: 'ko', label: 'Korean', aliases: ['ko', 'kor', 'korean'] },
  { code: 'ru', label: 'Russian', aliases: ['ru', 'rus', 'russian'] },
  { code: 'it', label: 'Italian', aliases: ['it', 'ita', 'italian', 'italiano'] },
  { code: 'ta', label: 'Tamil', aliases: ['ta', 'tam', 'tamil'] },
  { code: 'te', label: 'Telugu', aliases: ['te', 'tel', 'telugu'] },
  { code: 'bn', label: 'Bengali', aliases: ['bn', 'ben', 'bengali'] },
  { code: 'mr', label: 'Marathi', aliases: ['mr', 'mar', 'marathi'] },
  { code: 'gu', label: 'Gujarati', aliases: ['gu', 'guj', 'gujarati'] },
  { code: 'pa', label: 'Punjabi', aliases: ['pa', 'pan', 'punjabi'] },
  { code: 'ur', label: 'Urdu', aliases: ['ur', 'urd', 'urdu'] },
  { code: 'tr', label: 'Turkish', aliases: ['tr', 'tur', 'turkish'] },
  { code: 'id', label: 'Indonesian', aliases: ['id', 'ind', 'indonesian'] },
  { code: 'vi', label: 'Vietnamese', aliases: ['vi', 'vie', 'vietnamese'] },
  { code: 'th', label: 'Thai', aliases: ['th', 'tha', 'thai'] },
  { code: 'nl', label: 'Dutch', aliases: ['nl', 'dut', 'nld', 'dutch'] },
  { code: 'pl', label: 'Polish', aliases: ['pl', 'pol', 'polish'] },
  { code: 'uk', label: 'Ukrainian', aliases: ['uk', 'ukr', 'ukrainian'] },
  { code: 'fa', label: 'Persian', aliases: ['fa', 'per', 'fas', 'persian', 'farsi'] },
  { code: 'he', label: 'Hebrew', aliases: ['he', 'heb', 'hebrew'] },
  { code: 'sw', label: 'Swahili', aliases: ['sw', 'swa', 'swahili'] },
  { code: 'ms', label: 'Malay', aliases: ['ms', 'may', 'msa', 'malay'] },
  { code: 'fil', label: 'Filipino', aliases: ['fil', 'tl', 'tgl', 'filipino', 'tagalog'] },
  { code: 'el', label: 'Greek', aliases: ['el', 'gre', 'ell', 'greek'] },
  { code: 'sv', label: 'Swedish', aliases: ['sv', 'swe', 'swedish'] },
  { code: 'da', label: 'Danish', aliases: ['da', 'dan', 'danish'] },
  { code: 'fi', label: 'Finnish', aliases: ['fi', 'fin', 'finnish'] },
  { code: 'nb', label: 'Norwegian', aliases: ['nb', 'no', 'nor', 'norwegian'] },
  { code: 'cs', label: 'Czech', aliases: ['cs', 'cze', 'ces', 'czech'] },
  { code: 'ro', label: 'Romanian', aliases: ['ro', 'rum', 'ron', 'romanian'] },
  { code: 'hu', label: 'Hungarian', aliases: ['hu', 'hun', 'hungarian'] }
];

const LANGUAGE_BY_CODE = new Map(SUBTITLE_LANGUAGES.map(language => [language.code, language]));

const LANGUAGE_BY_ALIAS = new Map<string, string>();
for (const language of SUBTITLE_LANGUAGES) {
  for (const alias of language.aliases) LANGUAGE_BY_ALIAS.set(alias, language.code);
  LANGUAGE_BY_ALIAS.set(language.code, language.code);
}

/** Two-letter codes that are also common English words in filenames. */
const AMBIGUOUS_TWO_LETTER = new Set(['in', 'is', 'it', 'no', 'to', 'at', 'be', 'by', 'do', 'go', 'he', 'if', 'me', 'my', 'of', 'on', 'or', 'so', 'up', 'us', 'we', 'an', 'am', 'as']);

export function subtitleLanguageLabel(code: string): string {
  return LANGUAGE_BY_CODE.get(code)?.label ?? (code && code !== 'und' ? code.toUpperCase() : 'Original / unspecified');
}

/**
 * Language codes used by the bundled M2M100 translation model. M2M100 covers
 * 100 languages; codes not listed here cannot be machine-translated offline.
 */
const M2M100_CODES: Record<string, string> = {
  en: 'en', hi: 'hi', es: 'es', fr: 'fr', de: 'de', pt: 'pt', ar: 'ar', zh: 'zh',
  ja: 'ja', ko: 'ko', ru: 'ru', it: 'it', ta: 'ta', bn: 'bn', mr: 'mr', gu: 'gu',
  pa: 'pa', ur: 'ur', tr: 'tr', id: 'id', vi: 'vi', th: 'th', nl: 'nl', pl: 'pl',
  uk: 'uk', fa: 'fa', he: 'he', sw: 'sw', ms: 'ms', fil: 'tl', el: 'el', sv: 'sv',
  da: 'da', fi: 'fi', nb: 'no', cs: 'cs', ro: 'ro', hu: 'hu'
};

/** Map an app language code to the code the offline model expects. */
export function translationLanguageCode(code: string): string | null {
  if (!code) return null;
  if (code === 'und') return 'en';
  return M2M100_CODES[code] ?? null;
}

/** Languages that can be produced by the bundled offline translation model. */
export const TRANSLATABLE_LANGUAGES: SubtitleLanguageOption[] = SUBTITLE_LANGUAGES.filter(
  language => language.code !== 'und' && M2M100_CODES[language.code]
);

/** Writing systems that identify a caption language when the filename does not. */
const SCRIPT_LANGUAGES: Array<{ code: string; pattern: RegExp }> = [
  { code: 'hi', pattern: /[\u0900-\u097f]/ },
  { code: 'bn', pattern: /[\u0980-\u09ff]/ },
  { code: 'pa', pattern: /[\u0a00-\u0a7f]/ },
  { code: 'gu', pattern: /[\u0a80-\u0aff]/ },
  { code: 'ta', pattern: /[\u0b80-\u0bff]/ },
  { code: 'te', pattern: /[\u0c00-\u0c7f]/ },
  { code: 'ar', pattern: /[\u0600-\u06ff]/ },
  { code: 'he', pattern: /[\u0590-\u05ff]/ },
  { code: 'th', pattern: /[\u0e00-\u0e7f]/ },
  { code: 'ko', pattern: /[\uac00-\ud7af]/ },
  { code: 'ja', pattern: /[\u3040-\u30ff]/ },
  { code: 'zh', pattern: /[\u4e00-\u9fff]/ },
  { code: 'ru', pattern: /[\u0400-\u04ff]/ },
  { code: 'el', pattern: /[\u0370-\u03ff]/ }
];

/**
 * Guess a caption track's language from names such as `movie.en.srt`,
 * `film_hindi.vtt` or `English subtitles.srt`, then fall back to the writing
 * system used by the caption text itself.
 */
export function detectSubtitleLanguage(fileName: string, sampleText = ''): string {
  const base = fileName.replace(/\.[^.]+$/, '').toLowerCase();
  const tokens = base.split(/[^a-z0-9]+/i).filter(Boolean);

  // Prefer a language token at the end (`movie.en`) before words in the title.
  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    const token = tokens[index];
    if (token.length === 2 && AMBIGUOUS_TWO_LETTER.has(token)) continue;
    const code = LANGUAGE_BY_ALIAS.get(token);
    if (code) return code;
  }

  for (const script of SCRIPT_LANGUAGES) {
    if (script.pattern.test(sampleText)) return script.code;
  }
  return 'und';
}

/**
 * Decode a subtitle file regardless of how the editor saved it. Many Windows
 * tools export SRT as UTF-16 (with or without a BOM); reading those bytes as
 * UTF-8 would make every timestamp unreadable and the import fail.
 */
export function decodeSubtitleBytes(input: Uint8Array): string {
  if (input.length >= 2) {
    if (input[0] === 0xff && input[1] === 0xfe) return decodeUtf16(input.subarray(2), false);
    if (input[0] === 0xfe && input[1] === 0xff) return decodeUtf16(input.subarray(2), true);
  }

  // BOM-less UTF-16: ASCII text has a zero byte in every other position.
  const sample = input.subarray(0, Math.min(input.length, 4096));
  let evenZeros = 0;
  let oddZeros = 0;
  for (let index = 0; index < sample.length; index += 1) {
    if (sample[index] !== 0) continue;
    if (index % 2 === 0) evenZeros += 1;
    else oddZeros += 1;
  }
  const threshold = Math.max(8, Math.floor(sample.length / 8));
  if (oddZeros >= threshold && evenZeros <= oddZeros / 4) return decodeUtf16(input, false);
  if (evenZeros >= threshold && oddZeros <= evenZeros / 4) return decodeUtf16(input, true);

  return new TextDecoder('utf-8').decode(input);
}

function decodeUtf16(input: Uint8Array, bigEndian: boolean): string {
  if (!bigEndian) return new TextDecoder('utf-16le').decode(input);
  const evenLength = input.length - (input.length % 2);
  const swapped = new Uint8Array(evenLength);
  for (let index = 0; index < evenLength; index += 2) {
    swapped[index] = input[index + 1];
    swapped[index + 1] = input[index];
  }
  return new TextDecoder('utf-16le').decode(swapped);
}

/**
 * Parse an SRT or WebVTT subtitle file. Both use the same cue structure, so one
 * parser covers them; WebVTT headers, NOTE/STYLE blocks and cue settings are
 * ignored.
 */
export function parseSubtitleText(text: string): SubtitleCue[] {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];

  for (const block of blocks) {
    const lines = block.split('\n').map(line => line.trim()).filter(Boolean);
    if (!lines.length) continue;

    if (/^WEBVTT/i.test(lines[0])) lines.shift();
    if (!lines.length) continue;
    if (/^(NOTE|STYLE|REGION)\b/i.test(lines[0])) continue;

    const timingIndex = lines.findIndex(line => line.includes('-->'));
    if (timingIndex < 0) continue;

    const [rawStart, rawEnd] = lines[timingIndex].split('-->');
    const start = parseSubtitleTime(rawStart ?? '');
    // WebVTT may append positioning settings after the end timestamp.
    const end = parseSubtitleTime((rawEnd ?? '').trim().split(/\s+/)[0] ?? '');
    const cueText = cleanCueText(lines.slice(timingIndex + 1).join('\n'));

    if (!cueText || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    cues.push({ id: `cue-${cues.length + 1}`, start, end, text: cueText });
  }

  return normalizeCues(cues);
}

function normalizeWords(words: SubtitleWord[] | undefined, start: number, end: number): SubtitleWord[] | undefined {
  if (!words?.length) return undefined;
  const out = words
    .map(word => {
      const wStart = Math.max(start, Math.min(word.start, end));
      const wEnd = Math.max(wStart, Math.min(word.end, end));
      return { text: String(word.text ?? '').replace(/\s+/g, ' ').trim(), start: wStart, end: wEnd };
    })
    .filter(word => word.text.length > 0 && word.end >= word.start);
  return out.length ? out : undefined;
}

/** Clamp, sort and drop empty captions. */
export function normalizeCues(cues: SubtitleCue[], duration = Number.POSITIVE_INFINITY): SubtitleCue[] {
  return cues
    .map(cue => {
      const start = Math.max(0, Math.min(cue.start, duration));
      const end = Math.max(0, Math.min(cue.end, duration));
      const text = cue.text.trim();
      return {
        id: cue.id,
        start,
        end,
        text,
        words: normalizeWords(cue.words, start, end)
      };
    })
    .filter(cue => cue.text.length > 0 && cue.end - cue.start >= 0.05)
    .sort((a, b) => a.start - b.start)
    .map((cue, index) => ({ ...cue, id: cue.id || `cue-${index + 1}` }));
}

/**
 * Join consecutive recognition fragments that belong to the same phrase.
 * Stops merging before the captions become too long to read.
 */
export function mergeCues(cues: SubtitleCue[], gap = 0.12, maxDuration = 12): SubtitleCue[] {
  const merged: SubtitleCue[] = [];
  for (const cue of cues) {
    const previous = merged[merged.length - 1];
    if (
      previous &&
      cue.start <= previous.end + gap &&
      Math.max(previous.end, cue.end) - previous.start <= maxDuration
    ) {
      previous.text = `${previous.text} ${cue.text}`.replace(/\s+/g, ' ').trim();
      previous.end = Math.max(previous.end, cue.end);
      if (previous.words || cue.words) {
        previous.words = [...(previous.words ?? []), ...(cue.words ?? [])];
      }
    } else {
      merged.push(cue.words ? { ...cue, words: cue.words.map(word => ({ ...word })) } : { ...cue });
    }
  }
  return merged.map((cue, index) => ({ ...cue, id: cue.id || `cue-${index + 1}` }));
}

/** Split a cue into short, word-timed chunks suitable for vertical short captions. */
export function chunkCues(cues: SubtitleCue[], maxWords = 3): SubtitleCue[] {
  const limit = Math.max(1, Math.trunc(maxWords));
  const out: SubtitleCue[] = [];
  for (const cue of cues) {
    const words = cue.words?.length
      ? normalizeWords(cue.words, cue.start, cue.end)
      : distributeWordTimings(cue.text, cue.start, cue.end);
    if (!words?.length) {
      out.push({ ...cue });
      continue;
    }
    for (let index = 0; index < words.length; index += limit) {
      const slice = words.slice(index, index + limit);
      const start = slice[0].start;
      const end = Math.max(slice[slice.length - 1].end, start + 0.05);
      out.push({
        id: `${cue.id}-c${Math.floor(index / limit)}`,
        start,
        end,
        text: slice.map(word => word.text).join(' '),
        words: slice.map(word => ({ ...word }))
      });
    }
  }
  return normalizeCues(out);
}

/**
 * Estimate word timings inside a caption by sharing its duration in proportion
 * to word length. Used when whisper does not provide DTW timings.
 */
export function distributeWordTimings(text: string, start: number, end: number): SubtitleWord[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const safeStart = Math.max(0, Math.min(start, end));
  const span = Math.max(0, end - safeStart);
  if (span <= 0) {
    return words.map(word => ({ text: word, start: safeStart, end: safeStart }));
  }

  const weights = words.map(word => Math.max(1, word.replace(/[^\p{L}\p{N}]/gu, '').length || word.length));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const minDuration = Math.min(0.06, span / words.length);
  let durations = weights.map(weight => (span * weight) / total);

  // Enforce the minimum duration by taking time back from longer words.
  for (let pass = 0; pass < 6; pass += 1) {
    const deficit = durations.reduce((sum, value) => sum + Math.max(0, minDuration - value), 0);
    const excess = durations.reduce((sum, value) => sum + Math.max(0, value - minDuration), 0);
    if (deficit <= 1e-9 || excess <= 1e-9) break;
    const scale = Math.max(0, (excess - deficit) / excess);
    durations = durations.map(value =>
      value >= minDuration ? minDuration + (value - minDuration) * scale : minDuration
    );
  }

  const out: SubtitleWord[] = [];
  let cursor = safeStart;
  for (let index = 0; index < words.length; index += 1) {
    const isLast = index === words.length - 1;
    const wordEnd = isLast ? end : Math.min(end, cursor + durations[index]);
    out.push({ text: words[index], start: cursor, end: Math.max(cursor, wordEnd) });
    cursor = Math.max(cursor, wordEnd);
  }
  if (out.length) out[out.length - 1].end = Math.max(out[out.length - 1].start, end);
  return out;
}

interface WhisperToken {
  text?: unknown;
  offsets?: { from?: unknown; to?: unknown };
  t_dtw?: unknown;
}

interface WhisperSegment {
  text?: unknown;
  offsets?: { from?: unknown; to?: unknown };
  tokens?: WhisperToken[];
}

function whisperNumber(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function isSpecialToken(text: string): boolean {
  return /^\s*\[_[A-Z0-9_]+\]\s*$/.test(text) || /^<\|[^|]*\|>$/.test(text.trim());
}

/**
 * Parse the JSON written by `whisper-cli -ojf -dtw`. Falls back to proportional
 * word timing when a segment has no DTW data, so older whisper builds still work.
 */
export function parseWhisperJson(jsonText: string, duration = Number.POSITIVE_INFINITY): SubtitleCue[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }
  const transcription = (parsed as { transcription?: unknown })?.transcription;
  if (!Array.isArray(transcription)) return [];

  const cues: SubtitleCue[] = [];
  for (const raw of transcription as WhisperSegment[]) {
    if (!raw || typeof raw !== 'object') continue;
    const text = String(raw.text ?? '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const start = Math.max(0, whisperNumber(raw.offsets?.from, 0) / 1000);
    const end = Math.min(duration, Math.max(start, whisperNumber(raw.offsets?.to, start * 1000) / 1000));
    if (end - start < 0.05) continue;

    const words: SubtitleWord[] = [];
    let pending: SubtitleWord | null = null;
    let hasDtw = false;
    for (const token of Array.isArray(raw.tokens) ? raw.tokens : []) {
      const tokenText = String(token?.text ?? '');
      if (!tokenText || isSpecialToken(tokenText)) continue;
      const fallbackStart = Math.max(0, whisperNumber(token.offsets?.from, start * 1000) / 1000);
      const fallbackEnd = Math.max(fallbackStart, whisperNumber(token.offsets?.to, fallbackStart * 1000) / 1000);
      const rawDtw = whisperNumber(token.t_dtw, -1);
      const dtw = rawDtw >= 0 ? rawDtw / 100 : Number.NaN;
      if (Number.isFinite(dtw)) hasDtw = true;
      const tokenStart = Number.isFinite(dtw)
        ? Math.max(fallbackStart, Math.min(dtw, fallbackEnd))
        : fallbackStart;
      const tokenEnd = Math.min(end, Math.max(tokenStart, fallbackEnd));
      const opened = /^\s/.test(tokenText);
      const cleaned = tokenText.replace(/\s+/g, ' ').trim();
      if (!cleaned) continue;

      if (!opened && pending) {
        pending.text += cleaned;
        pending.end = Math.max(pending.end, tokenEnd);
      } else {
        if (pending) words.push(pending);
        pending = { text: cleaned, start: tokenStart, end: tokenEnd };
      }
    }
    if (pending) words.push(pending);

    const cleanedWords = words
      .map(word => ({
        text: word.text.replace(/\s+/g, ' ').trim(),
        start: Math.max(start, Math.min(word.start, end)),
        end: Math.max(start, Math.min(word.end, end))
      }))
      .filter(word => word.text.length > 0 && word.end >= word.start);

    const usable = hasDtw && cleanedWords.length
      ? cleanedWords
      : distributeWordTimings(text, start, end);
    cues.push({
      id: `cue-${cues.length + 1}`,
      start,
      end,
      text,
      words: usable.length ? usable : undefined
    });
  }

  return normalizeCues(cues, duration);
}

/**
 * Split source-timed captions against the kept ranges and move them onto the
 * edited output timeline. Captions that fall entirely inside a cut disappear;
 * a caption spanning a cut is repeated on both sides of the cut.
 */
export function mapCuesToOutput(cues: SubtitleCue[], keeps: KeepSegment[]): SubtitleCue[] {
  if (!keeps.length || !cues.length) return [];
  const mapped: SubtitleCue[] = [];

  for (const cue of cues) {
    let part = 0;
    for (const [keepStart, keepEnd] of keeps) {
      const start = Math.max(cue.start, keepStart);
      const end = Math.min(cue.end, keepEnd);
      if (end - start < 0.05) continue;

      const outputStart = outputTimeAt(keeps, start);
      if (outputStart == null) continue;

      const words = cue.words
        ?.filter(word => word.end > start && word.start < end)
        .map(word => ({
          text: word.text,
          start: outputStart + Math.max(0, word.start - start),
          end: outputStart + Math.min(end, word.end) - start
        }))
        .filter(word => word.end > word.start);

      mapped.push({
        id: `${cue.id}-${part++}`,
        start: outputStart,
        end: outputStart + (end - start),
        text: cue.text,
        ...(words?.length ? { words } : {})
      });
    }
  }

  return mapped.sort((a, b) => a.start - b.start);
}

/**
 * Cut captions to `[start, end]` and rebase them at zero. Used to burn captions
 * into a single short clip.
 */
export function sliceCuesForRange(cues: SubtitleCue[], start: number, end: number): SubtitleCue[] {
  const out: SubtitleCue[] = [];
  for (const cue of cues) {
    const from = Math.max(cue.start, start);
    const to = Math.min(cue.end, end);
    if (to - from < 0.03) continue;

    const words = cue.words
      ?.filter(word => word.end > start && word.start < end)
      .map(word => ({
        text: word.text,
        start: Math.max(0, Math.max(word.start, start) - start),
        end: Math.min(end, Math.max(word.end, start)) - start
      }))
      .filter(word => word.text.length > 0 && word.end >= word.start);

    out.push({
      id: `${cue.id}-s${out.length}`,
      start: from - start,
      end: to - start,
      text: words?.length ? words.map(word => word.text).join(' ') : cue.text,
      ...(words?.length ? { words } : {})
    });
  }
  return normalizeCues(out, end - start);
}


/** The caption visible at an edited-output time. */
export function activeCueAt(cues: SubtitleCue[], time: number): SubtitleCue | null {
  for (let index = cues.length - 1; index >= 0; index -= 1) {
    const cue = cues[index];
    if (time >= cue.start - 0.001 && time < cue.end - 0.001) return cue;
  }
  return null;
}

function pad(value: number, length: number): string {
  return String(Math.max(0, Math.floor(value))).padStart(length, '0');
}

export function formatSrtTime(seconds: number): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(secs, 2)},${pad(ms, 3)}`;
}

export function formatAssTime(seconds: number): string {
  const totalCs = Math.max(0, Math.round(seconds * 100));
  const hours = Math.floor(totalCs / 360_000);
  const minutes = Math.floor((totalCs % 360_000) / 6000);
  const secs = Math.floor((totalCs % 6000) / 100);
  const cs = totalCs % 100;
  return `${hours}:${pad(minutes, 2)}:${pad(secs, 2)}.${pad(cs, 2)}`;
}

export function cuesToSrt(cues: SubtitleCue[]): string {
  return normalizeCues(cues)
    .map((cue, index) =>
      `${index + 1}\n${formatSrtTime(cue.start)} --> ${formatSrtTime(cue.end)}\n${cue.text}`
    )
    .join('\n\n')
    .concat('\n');
}

export type SubtitleFileFormat = 'srt' | 'vtt';

export function formatVttTime(seconds: number): string {
  return formatSrtTime(seconds).replace(',', '.');
}

export function cuesToVtt(cues: SubtitleCue[]): string {
  const body = normalizeCues(cues)
    .map((cue, index) =>
      `${index + 1}\n${formatVttTime(cue.start)} --> ${formatVttTime(cue.end)}\n${cue.text}`
    )
    .join('\n\n');
  return `WEBVTT\n\n${body}\n`;
}

/** Serialize captions to a standard subtitle file body. */
export function cuesToSubtitleText(cues: SubtitleCue[], format: SubtitleFileFormat): string {
  return format === 'vtt' ? cuesToVtt(cues) : cuesToSrt(cues);
}

function escapeAssText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\n/g, '\\N');
}

export interface AssStyleOptions {
  fontName?: string;
  /** Font size in the ASS script coordinate space. */
  fontSize?: number;
  playResX?: number;
  playResY?: number;
  alignment?: number;
  marginL?: number;
  marginR?: number;
  marginV?: number;
  outline?: number;
  shadow?: number;
  bold?: 0 | 1;
  /** Optional soft wrap for burned-in captions. */
  maxLineChars?: number;
}

function wrapAssLines(text: string, maxChars: number): string {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (!maxChars || words.length < 2 || text.length <= maxChars) return text;
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (current && current.length + 1 + word.length > maxChars) {
      lines.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) lines.push(current);
  if (lines.length <= 2) return lines.join('\n');

  // Rebalance long cues into exactly two lines at the closest word boundary.
  const total = words.join(' ').length;
  let best = 1;
  let bestDelta = Number.POSITIVE_INFINITY;
  let running = 0;
  for (let index = 0; index < words.length - 1; index += 1) {
    running += words[index].length + (index ? 1 : 0);
    const delta = Math.abs(total / 2 - running);
    if (delta < bestDelta) {
      bestDelta = delta;
      best = index + 1;
    }
  }
  return [words.slice(0, best).join(' '), words.slice(best).join(' ')].join('\n');
}

/** Build an ASS subtitle file that ffmpeg can burn into the exported video. */
export function cuesToAss(cues: SubtitleCue[], options: AssStyleOptions = {}): string {
  const fontName = options.fontName || 'Arial';
  const fontSize = options.fontSize || 54;
  const playResX = options.playResX || 1920;
  const playResY = options.playResY || 1080;
  const alignment = options.alignment ?? 2;
  const marginL = options.marginL ?? 60;
  const marginR = options.marginR ?? 60;
  const marginV = options.marginV ?? 60;
  const outline = options.outline ?? 3;
  const shadow = options.shadow ?? 0;
  const bold = options.bold ?? 0;
  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${playResX}`,
    `PlayResY: ${playResY}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${fontName},${fontSize},&H00FFFFFF,&H000000FF,&H00000000,&H80000000,${bold},0,0,0,100,100,0,0,1,${outline},${shadow},${alignment},${marginL},${marginR},${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ];

  const events = normalizeCues(cues).map(cue => {
    const body = options.maxLineChars ? wrapAssLines(cue.text, options.maxLineChars) : cue.text;
    return `Dialogue: 0,${formatAssTime(cue.start)},${formatAssTime(cue.end)},Default,,0,0,0,,${escapeAssText(body)}`;
  });

  return `${header.join('\n')}\n${events.join('\n')}${events.length ? '\n' : ''}`;
}
