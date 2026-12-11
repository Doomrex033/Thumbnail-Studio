/**
 * Phase 5 pure pipeline tests: digest, chapters, strict validation and the
 * one-repair-retry flow with a scripted runtime (no model, no network).
 *
 * Run: npx tsx scripts/assistant-test.ts
 */
import { buildChapterCandidates, mergeChapterTitles } from '../src/shared/chapters';
import { buildDigest } from '../src/shared/digest';
import { validateAssistantOutput } from '../src/main/ai/assistant';
import { generateAssistant } from '../src/main/ai/assistant';
import type { LlmRuntime } from '../src/main/ai/llm-runtime';
import type { SubtitleCue } from '../src/shared/types';

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function makeCues(duration: number): SubtitleCue[] {
  const lines = [
    'Most editors export their video and quietly lose half the quality.',
    'Today I want to show you a simple workflow that fixes that.',
    'First we inspect the source frame rate and match it exactly.',
    'Then we normalize the audio to minus sixteen lufs.',
    'After that we pick a constant quality target instead of a fixed bitrate.',
    'The result is a clean export that looks great on every platform.',
    'If this helped you, subscribe and try it on your next project.'
  ];
  const step = duration / lines.length;
  return lines.map((text, index) => ({
    id: `cue-${index}`,
    start: index * step,
    end: Math.min(duration, (index + 1) * step - 0.1),
    text
  }));
}

const validOutput = {
  titles: ['Fix Your Export Quality', 'The Export Mistake', 'Clean Exports Every Time', 'Match Frame Rate First', 'Stop Losing Quality'],
  description: 'A'.repeat(900),
  tags: ['video editing', 'export settings', 'ffmpeg', 'quality', 'workflow', 'youtube'],
  hashtags: ['#videoediting', '#export', '#quality'],
  hook: 'Most exports lose quality before you even upload them.',
  chapters: [{ index: 0, title: 'The Problem' }]
};

async function main(): Promise<void> {
  const cues = makeCues(600);
  const digest = buildDigest(cues, { maxChars: 1200, sampleSentences: 4 });
  expect(digest.hook.length > 0, 'Digest must keep the opening hook.');
  expect(digest.ending.length > 0, 'Digest must keep the ending.');
  expect(digest.samples.length > 0, 'Digest must sample moments.');
  expect(digest.keywords.length > 0, 'Digest must extract keywords.');
  expect(digest.text.length <= 1200, `Digest must respect maxChars, got ${digest.text.length}.`);
  expect(digest.text.includes('Duration:'), 'Digest text should include metadata.');

  const chapters = buildChapterCandidates(cues, 600);
  expect(chapters.length > 0, 'A 10 minute video should get chapter candidates.');
  let previous = -1;
  for (const chapter of chapters) {
    expect(chapter.time > previous, 'Chapter times must be monotonic.');
    expect(chapter.time >= 120, 'Chapters should not start in the first two minutes.');
    expect(chapter.time < 580, 'Chapters should not start at the very end.');
    previous = chapter.time;
  }

  expect(buildChapterCandidates(cues, 180).length === 0, 'Videos under four minutes get no chapters.');

  const merged = mergeChapterTitles(chapters, [
    { index: 0, title: '  The   Problem  ' },
    { index: 0, title: 'Duplicate' },
    { index: 99, title: 'Out of range' },
    { index: 1, title: '' },
    { index: 1, title: 'A Better Way' }
  ]);
  expect(merged.length >= 1, 'mergeChapterTitles must keep valid entries.');
  expect(merged[0].title === 'The Problem', `Whitespace should be collapsed, got "${merged[0].title}".`);
  expect(merged.every(chapter => chapter.title.length <= 60), 'Titles must be capped at 60 characters.');

  const valid = validateAssistantOutput(JSON.stringify(validOutput), 5, chapters.length);
  expect(valid.output, `A valid object should pass: ${valid.error}`);
  expect(valid.output!.titles.length === 5, 'All five titles should survive.');
  expect(valid.output!.tags.every(tag => !tag.startsWith('#')), 'Tags must not keep a # prefix.');

  const fenced = validateAssistantOutput(
    '```json\n' + JSON.stringify(validOutput) + '\n```',
    5,
    chapters.length
  );
  expect(fenced.output, 'A fenced JSON object should be unwrapped.');

  const thinking = validateAssistantOutput(
    `<think>secret reasoning</think>${JSON.stringify(validOutput)}`,
    5,
    chapters.length
  );
  expect(thinking.output, 'A thinking block should be stripped before parsing.');

  const tooFewTitles = validateAssistantOutput(
    JSON.stringify({ ...validOutput, titles: ['One', 'Two'] }),
    5,
    chapters.length
  );
  expect(tooFewTitles.error, 'Fewer than three titles must be rejected.');

  const badJson = validateAssistantOutput('I cannot do that.', 5, chapters.length);
  expect(badJson.error, 'Non-JSON output must be rejected.');

  const duplicateTags = validateAssistantOutput(
    JSON.stringify({ ...validOutput, tags: ['Video Editing', '#video editing', 'VIDEO EDITING', 'a', 'b'] }),
    5,
    chapters.length
  );
  expect(duplicateTags.error, 'Too few unique tags must be rejected.');

  let streamCalls = 0;
  let chatCalls = 0;
  let repaired = false;
  const fake = {
    async *stream() {
      streamCalls += 1;
      yield '{ "titles": ["Only one title"], "description": "short", "tags": [], "hashtags": [] }';
    },
    async chat() {
      chatCalls += 1;
      repaired = true;
      return { content: JSON.stringify(validOutput), modelId: 'fake', finishReason: 'stop' };
    }
  } as unknown as LlmRuntime;

  const result = await generateAssistant({
    runtime: fake,
    modelId: 'fake',
    request: {
      videoPath: '',
      cues,
      outputLanguage: 'English',
      titleCount: 5,
      includeChapters: true,
      tone: 'clear'
    },
    cues,
    duration: 600
  });
  expect(streamCalls === 1, 'The first attempt should stream once.');
  expect(chatCalls === 1, 'A failed response should trigger exactly one repair call.');
  expect(repaired, 'The repair path should run.');
  expect(result.titles.length === 5, 'The repaired result should map all titles.');
  expect(result.modelId === 'fake', 'The result should record the model id.');
  expect(result.generatedAt.length > 0, 'The result should carry a timestamp.');

  let failedRepair = 0;
  const fakeBroken = {
    async *stream() {
      yield 'not json';
    },
    async chat() {
      failedRepair += 1;
      return { content: 'still not json', modelId: 'fake', finishReason: 'stop' };
    }
  } as unknown as LlmRuntime;

  let threw = false;
  try {
    await generateAssistant({
      runtime: fakeBroken,
      modelId: 'fake',
      request: {
        videoPath: '',
        cues,
        outputLanguage: 'English',
        titleCount: 5,
        includeChapters: false,
        tone: 'clear'
      },
      cues,
      duration: 600
    });
  } catch {
    threw = true;
  }
  expect(threw, 'A second invalid response must throw a typed error.');
  expect(failedRepair === 1, 'Only one repair retry is allowed.');

  console.log('ASSISTANT TEST PASSED');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
