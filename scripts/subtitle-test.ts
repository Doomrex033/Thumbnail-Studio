/**
 * Pure subtitle tests: SRT/VTT parsing, source-to-output cue mapping across
 * cuts, preview lookup, and ASS/SRT generation used by export and preview.
 *
 * Run: npx tsx scripts/subtitle-test.ts
 */
import {
  activeCueAt,
  chunkCues,
  cuesToAss,
  cuesToSrt,
  cuesToSubtitleText,
  cuesToVtt,
  decodeSubtitleBytes,
  detectSubtitleLanguage,
  formatAssTime,
  formatSrtTime,
  mapCuesToOutput,
  mergeCues,
  parseSubtitleText,
  parseSubtitleTime,
  parseWhisperJson,
  sliceCuesForRange,
  subtitleLanguageLabel,
  TRANSLATABLE_LANGUAGES,
  translationLanguageCode
} from '../src/shared/subtitles';
import { outputTimeForPlayback, sourceTimeForPlayback } from '../src/shared/audio';
import { keepSegments } from '../src/shared/timeline';
import type { SubtitleCue } from '../src/shared/types';

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

// Time parsing.
expect(Math.abs(parseSubtitleTime('00:01:02,500') - 62.5) < 0.001, 'SRT time should parse to 62.5s.');
expect(Math.abs(parseSubtitleTime('01:02.250') - 62.25) < 0.001, 'VTT short time should parse.');
expect(Number.isNaN(parseSubtitleTime('not a time')), 'Invalid time should be NaN.');

const srt = `\uFEFF1
00:00:01,000 --> 00:00:03,000
Hello <i>world</i>

2
00:00:04,500 --> 00:00:07,200
Second line
with a break

3
00:00:09,000 --> 00:00:09,010
Too short
`;
const parsedSrt = parseSubtitleText(srt);
expect(parsedSrt.length === 2, `Should parse two usable SRT cues, got ${parsedSrt.length}.`);
expect(parsedSrt[0].text === 'Hello world', 'HTML tags should be stripped from SRT text.');
expect(parsedSrt[1].text === 'Second line\nwith a break', 'Multi-line cue text should be preserved.');

const vtt = `WEBVTT

NOTE this is ignored

STYLE
::cue { color: white }

intro
00:01.000 --> 00:03.500 align:start position:10%
Welcome to the studio

00:04.000 --> 00:06.000
<v Host>Second cue</v>
`;
const parsedVtt = parseSubtitleText(vtt);
expect(parsedVtt.length === 2, `Should parse two VTT cues, got ${parsedVtt.length}.`);
expect(parsedVtt[0].end === 3.5, 'VTT cue settings after the end timestamp should be ignored.');
expect(parsedVtt[1].text === 'Second cue', 'VTT voice tags should be stripped.');

// Subtitle files are often saved as UTF-16 by Windows players and editors.
const encodingSample = '1\r\n00:00:01,000 --> 00:00:02,500\r\nEncoded caption\r\n';
const utf8Sample = parseSubtitleText(decodeSubtitleBytes(new TextEncoder().encode(encodingSample)));
expect(utf8Sample[0]?.text === 'Encoded caption', 'UTF-8 subtitle bytes should decode.');
const utf16leBom = new Uint8Array(2 + encodingSample.length * 2);
utf16leBom[0] = 0xff;
utf16leBom[1] = 0xfe;
for (let index = 0; index < encodingSample.length; index += 1) {
  const code = encodingSample.charCodeAt(index);
  utf16leBom[2 + index * 2] = code & 0xff;
  utf16leBom[3 + index * 2] = code >> 8;
}
expect(parseSubtitleText(decodeSubtitleBytes(utf16leBom))[0]?.text === 'Encoded caption',
  'UTF-16LE captions with a BOM should decode.');
const utf16beBom = new Uint8Array(utf16leBom.length);
utf16beBom[0] = 0xfe;
utf16beBom[1] = 0xff;
for (let index = 2; index < utf16leBom.length; index += 2) {
  utf16beBom[index] = utf16leBom[index + 1];
  utf16beBom[index + 1] = utf16leBom[index];
}
expect(parseSubtitleText(decodeSubtitleBytes(utf16beBom))[0]?.text === 'Encoded caption',
  'UTF-16BE captions with a BOM should decode.');
expect(parseSubtitleText(decodeSubtitleBytes(utf16leBom.subarray(2)))[0]?.text === 'Encoded caption',
  'BOM-less UTF-16LE captions should decode.');

// Language tracks are detected from common filename patterns.
expect(detectSubtitleLanguage('paperlight-film.en.srt') === 'en', 'Language code suffix should be detected.');
expect(detectSubtitleLanguage('movie_hindi.vtt') === 'hi', 'Language name in the filename should be detected.');
expect(detectSubtitleLanguage('Film.English.srt') === 'en', 'Language name is case-insensitive.');
expect(detectSubtitleLanguage('intro.no-cuts.srt') === 'und', 'Ambiguous short words should not be treated as languages.');
expect(detectSubtitleLanguage('subtitles.srt') === 'und', 'Unknown filenames should use the unspecified language.');
expect(detectSubtitleLanguage('subtitles.srt', 'नमस्ते दुनिया') === 'hi',
  'Devanagari caption text should be detected as Hindi.');
expect(detectSubtitleLanguage('subtitles.srt', 'こんにちは世界') === 'ja',
  'Japanese caption text should be detected.');
expect(subtitleLanguageLabel('hi') === 'Hindi', 'Language codes should have readable labels.');

// Offline translation uses the bundled M2M100 model's language codes.
expect(translationLanguageCode('hi') === 'hi', 'Translation should map Hindi directly.');
expect(translationLanguageCode('fil') === 'tl', 'Filipino should map to the model tagalog code.');
expect(translationLanguageCode('nb') === 'no', 'Norwegian should map to the model Norwegian code.');
expect(translationLanguageCode('und') === 'en', 'Unknown source captions default to English.');
expect(translationLanguageCode('te') === null, 'Unsupported translation languages should be rejected.');
expect(TRANSLATABLE_LANGUAGES.some(language => language.code === 'hi') &&
  TRANSLATABLE_LANGUAGES.some(language => language.code === 'es') &&
  !TRANSLATABLE_LANGUAGES.some(language => language.code === 'te'),
  'The translation language list should match the bundled model.');

// Recognition fragments merge into readable phrases.
const merged = mergeCues([
  { id: 'a', start: 0, end: 2, text: 'Hello and welcome' },
  { id: 'b', start: 2.05, end: 3.5, text: 'to the studio' },
  { id: 'c', start: 8, end: 9, text: 'Later' }
] as SubtitleCue[]);
expect(merged.length === 2, 'Close recognition fragments should merge.');
expect(merged[0].text === 'Hello and welcome to the studio', 'Merged text should be joined with a space.');

// 20s source: keep 0-5, cut 5-9, keep 9-12, cut 12-18, keep 18-20.
const keeps = keepSegments([
  { start: 5, end: 9, type: 'silence', reason: 'Dead air' },
  { start: 12, end: 18, type: 'repeat', reason: 'Duplicate' }
], 20);
expect(keeps.length === 3, 'Expected three kept segments.');

const cues: SubtitleCue[] = [
  { id: 'inside', start: 1, end: 3, text: 'Inside keep' },
  { id: 'cut', start: 6, end: 8, text: 'Inside cut' },
  { id: 'span', start: 4, end: 10, text: 'Spans the first cut' },
  { id: 'span2', start: 11, end: 19, text: 'Spans two cuts' }
];
const mapped = mapCuesToOutput(cues, keeps);
console.log('mapped cue ranges:', mapped.map(c => `${c.text} ${c.start.toFixed(2)}-${c.end.toFixed(2)}`));
expect(!mapped.some(c => c.text === 'Inside cut'), 'Captions entirely inside a cut should disappear.');
const inside = mapped.find(c => c.text === 'Inside keep');
expect(inside && Math.abs(inside.start - 1) < 0.001 && Math.abs(inside.end - 3) < 0.001,
  'Caption inside the first keep should keep its output time.');
const span = mapped.filter(c => c.text === 'Spans the first cut');
expect(span.length === 2, 'A caption spanning a cut should be split into two parts.');
expect(Math.abs(span[0].start - 4) < 0.001 && Math.abs(span[0].end - 5) < 0.001, 'First split part should end at the cut.');
expect(Math.abs(span[1].start - 5) < 0.001 && Math.abs(span[1].end - 6) < 0.001, 'Second split part should resume after the cut.');
const span2 = mapped.filter(c => c.text === 'Spans two cuts');
expect(span2.length === 2, `A caption spanning two cuts should split into two visible parts, got ${span2.length}.`);
expect(Math.abs(span2[1].start - 8) < 0.001, 'The last split should land after both removed ranges.');
expect(mapped.every((cue, index) => index === 0 || cue.start >= mapped[index - 1].start - 0.001),
  'Mapped captions should be sorted.');

expect(activeCueAt(mapped, 2)?.text === 'Inside keep', 'Preview should find the active caption.');
expect(activeCueAt(mapped, 12) == null, 'Preview should not show captions inside removed time.');

// Preview clock maps source time and extension time onto the edited output.
expect(Math.abs((outputTimeForPlayback(keeps, 4) ?? -1) - 4) < 0.001, 'Source keep time should map directly.');
expect(Math.abs((outputTimeForPlayback(keeps, 10) ?? -1) - 6) < 0.001, 'Second keep should shift after the cut.');
expect(Math.abs((outputTimeForPlayback(keeps, 19) ?? -1) - 9) < 0.001, 'Last keep should be shifted by both cuts.');
expect(Math.abs((outputTimeForPlayback(keeps, 21) ?? -1) - 11) < 0.001, 'Extension time should continue after the output.');

// The inverse mapping lets an import jump straight to the first visible caption.
expect(Math.abs(sourceTimeForPlayback(keeps, 4.5) - 4.5) < 0.001, 'Output time in the first keep maps back.');
expect(Math.abs(sourceTimeForPlayback(keeps, 5.5) - 9.5) < 0.001, 'Output time after the first cut maps to the second keep.');
expect(Math.abs(sourceTimeForPlayback(keeps, 10) - 20) < 0.001, 'End of the edit maps to the last kept frame.');
expect(Math.abs(sourceTimeForPlayback(keeps, 11) - 21) < 0.001, 'Output extension maps past the main video.');

expect(formatSrtTime(62.5) === '00:01:02,500', 'SRT timestamp formatting.');
expect(formatAssTime(62.5) === '0:01:02.50', 'ASS timestamp formatting.');

const srtOut = cuesToSrt(mapped);
expect(srtOut.includes('00:00:01,000 --> 00:00:03,000'), 'SRT output should contain output-timed cues.');
expect(srtOut.split('\n\n').length >= mapped.length, 'SRT output should contain every mapped cue.');

// Subtitle export supports both standard formats and round-trips through the
// same parser used for imports.
const vttOut = cuesToVtt(mapped);
expect(vttOut.startsWith('WEBVTT\n\n'), 'VTT export should start with the WEBVTT header.');
expect(vttOut.includes('00:00:01.000 --> 00:00:03.000'), 'VTT export should use dot decimal timestamps.');
const exportedVtt = parseSubtitleText(vttOut);
expect(exportedVtt.length === mapped.length, 'VTT export should round-trip every cue.');
expect(exportedVtt[0].text === mapped[0].text, 'VTT export should keep cue text.');
const exportedSrt = parseSubtitleText(cuesToSubtitleText(mapped, 'srt'));
expect(exportedSrt.length === mapped.length && exportedSrt[0].text === mapped[0].text,
  'SRT export should round-trip every cue through the parser.');
expect(cuesToSubtitleText(mapped, 'vtt') === vttOut, 'Format selection should pick the VTT serializer.');

const ass = cuesToAss(mapped);
expect(ass.includes('[Script Info]') && ass.includes('[Events]'), 'ASS output should contain required sections.');
expect((ass.match(/^Dialogue:/gm) || []).length === mapped.length, 'ASS output should have one dialogue line per cue.');
expect(cuesToAss([{ id: 'x', start: 0, end: 1, text: 'A\\B {c}' }]).includes('A\\\\B \\{c\\}'),
  'ASS special characters should be escaped.');
expect(cuesToAss([{ id: 'n', start: 0, end: 1, text: 'Line one\nLine two' }]).includes('Line one\\NLine two'),
  'ASS newlines should become \\N.');
expect(ass.includes('Style: Default,Arial,54,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,3,0,2,60,60,60,1'),
  'Default ASS style must stay byte-for-byte compatible with the 16:9 exporter.');

// Vertical shorts style options.
const verticalAss = cuesToAss(
  [{ id: 'v', start: 0, end: 2, text: 'This is a fairly long caption line for vertical mode' }],
  { playResX: 1080, playResY: 1920, alignment: 2, marginL: 90, marginR: 90, marginV: 220, outline: 4, bold: 1, maxLineChars: 20 }
);
expect(verticalAss.includes('PlayResX: 1080') && verticalAss.includes('PlayResY: 1920'),
  'Vertical ASS should use a 1080x1920 script space.');
expect(verticalAss.includes(',1,0,0,0,100,100,0,0,1,4,0,2,90,90,220,1'),
  'Vertical ASS should carry bold, outline, alignment and margins.');
const wrapped = verticalAss.split('\n').find(line => line.startsWith('Dialogue:')) ?? '';
expect(wrapped.includes('\\N') && (wrapped.match(/\\N/g) || []).length === 1,
  'Long vertical captions should wrap into exactly two lines.');

// Whisper JSON with DTW timestamps (centiseconds).
const whisperJson = JSON.stringify({
  transcription: [{
    offsets: { from: 0, to: 2000 },
    text: ' Thumbnail Studio is great.',
    tokens: [
      { text: ' Th', offsets: { from: 0, to: 200 }, t_dtw: 10 },
      { text: 'umb', offsets: { from: 200, to: 400 }, t_dtw: 20 },
      { text: 'nail', offsets: { from: 400, to: 600 }, t_dtw: 30 },
      { text: ' Studio', offsets: { from: 600, to: 900 }, t_dtw: 60 },
      { text: ' is', offsets: { from: 900, to: 1100 }, t_dtw: 90 },
      { text: ' great', offsets: { from: 1100, to: 1600 }, t_dtw: 110 },
      { text: '.', offsets: { from: 1600, to: 1650 }, t_dtw: -1 }
    ]
  }]
});
const whisperCues = parseWhisperJson(whisperJson, 10);
expect(whisperCues.length === 1, 'Whisper JSON should produce one cue.');
expect(whisperCues[0].words?.map(word => word.text).join('|') === 'Thumbnail|Studio|is|great.',
  'Sub-word whisper tokens should merge into whole words.');
expect(Math.abs((whisperCues[0].words?.[0].start ?? -1) - 0.1) < 0.001,
  'DTW centiseconds should become seconds.');
expect(Math.abs((whisperCues[0].words?.[3].end ?? -1) - 1.65) < 0.01,
  'The last merged word should end at its token end.');

// A build without DTW falls back to proportional word timing.
const fallbackJson = JSON.stringify({
  transcription: [{
    offsets: { from: 0, to: 3000 },
    text: 'Alpha beta gamma',
    tokens: [
      { text: ' Alpha', offsets: { from: 0, to: 1000 }, t_dtw: -1 },
      { text: ' beta', offsets: { from: 1000, to: 2000 }, t_dtw: -1 },
      { text: ' gamma', offsets: { from: 2000, to: 3000 }, t_dtw: -1 }
    ]
  }]
});
const fallbackCue = parseWhisperJson(fallbackJson, 5)[0];
expect(fallbackCue.words?.length === 3, 'Fallback timing should keep every word.');
expect(Math.abs((fallbackCue.words?.[0].start ?? -1)) < 0.001 &&
  Math.abs((fallbackCue.words?.[2].end ?? -1) - 3) < 0.001,
  'Fallback word timings should cover the cue range.');

// Chunked captions and slicing for shorts.
const wordCue: SubtitleCue = {
  id: 'w',
  start: 0,
  end: 7,
  text: 'one two three four five six seven',
  words: 'one two three four five six seven'.split(' ').map((text, index) => ({
    text,
    start: index,
    end: index + 0.9
  }))
};
const chunks = chunkCues([wordCue], 3);
expect(chunks.length === 3, `Seven words in threes should produce three chunks, got ${chunks.length}.`);
expect(chunks[0].text === 'one two three' && chunks[2].text === 'seven', 'Chunk text should keep word order.');
const sliced = sliceCuesForRange([wordCue], 2.5, 4.95);
expect(sliced.length === 1, 'A cue overlapping the short range should be sliced.');
expect(sliced[0].start === 0 && Math.abs(sliced[0].end - 2.45) < 0.001,
  'Sliced cue times should be relative to the short start.');
expect(Math.abs((sliced[0].words?.[2].end ?? -1) - 2.4) < 0.001,
  'Sliced word times should be rebased and clamped.');
expect(sliced[0].text === 'three four five', `Boundary words should be trimmed, got "${sliced[0].text}".`);

console.log('SUBTITLE TEST PASSED');
