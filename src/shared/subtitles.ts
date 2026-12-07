import type { SubtitleCue } from './types';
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

/** Clamp, sort and drop empty captions. */
export function normalizeCues(cues: SubtitleCue[], duration = Number.POSITIVE_INFINITY): SubtitleCue[] {
  return cues
    .map(cue => ({
      id: cue.id,
      start: Math.max(0, Math.min(cue.start, duration)),
      end: Math.max(0, Math.min(cue.end, duration)),
      text: cue.text.trim()
    }))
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
    } else {
      merged.push({ ...cue });
    }
  }
  return merged.map((cue, index) => ({ ...cue, id: cue.id || `cue-${index + 1}` }));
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

      mapped.push({
        id: `${cue.id}-${part++}`,
        start: outputStart,
        end: outputStart + (end - start),
        text: cue.text
      });
    }
  }

  return mapped.sort((a, b) => a.start - b.start);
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
  /** Font size in the 1920x1080 script coordinate space. */
  fontSize?: number;
}

/** Build an ASS subtitle file that ffmpeg can burn into the exported video. */
export function cuesToAss(cues: SubtitleCue[], options: AssStyleOptions = {}): string {
  const fontName = options.fontName || 'Arial';
  const fontSize = options.fontSize || 54;
  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    'PlayResX: 1920',
    'PlayResY: 1080',
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${fontName},${fontSize},&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,3,0,2,60,60,60,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ];

  const events = normalizeCues(cues).map(cue =>
    `Dialogue: 0,${formatAssTime(cue.start)},${formatAssTime(cue.end)},Default,,0,0,0,,${escapeAssText(cue.text)}`
  );

  return `${header.join('\n')}\n${events.join('\n')}${events.length ? '\n' : ''}`;
}
