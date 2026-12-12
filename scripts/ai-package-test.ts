/**
 * One-click AI panel helpers: overlay text, candidate preparation and the
 * short render selection. Pure functions only (no model, no ffmpeg).
 *
 * Run: npx tsx scripts/ai-package-test.ts
 */
import {
  AUTO_PACKAGE_MAX_SHORTS,
  overlayTextForThumbnail,
  shortsStateFromAnalysis,
  shortsToRender,
  updateShortCandidate
} from '../src/shared/ai-package';
import type { AssistantResult, ShortCandidate, ShortsAnalysis, ShortsSettings } from '../src/shared/types';

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const settings: ShortsSettings = {
  targetDuration: 30,
  minDuration: 20,
  maxDuration: 60,
  maxCandidates: 8,
  captions: true,
  captionStyle: 'chunked',
  cropMode: 'face',
  outputProfile: '1080x1920'
};

function candidate(id: string, selected = true): ShortCandidate {
  return {
    id,
    start: 0,
    end: 30,
    duration: 30,
    score: 0.8,
    title: `Title ${id}`,
    reasons: [],
    keywords: [],
    transcript: '',
    faceCount: 1,
    crop: null,
    selected,
    status: 'idle'
  };
}

function analysis(candidates: ShortCandidate[]): ShortsAnalysis {
  return { candidates, keywords: [], diagnostics: { windowsEvaluated: 4, speechRateMedian: 150 } };
}

const baseAssistant: AssistantResult = {
  titles: ['  Fix   Your Export Quality  ', 'Second title'],
  description: 'Description',
  tags: ['one', 'two'],
  hashtags: ['#one'],
  chapters: [],
  hook: 'A hook',
  modelId: 'qwen3',
  generatedAt: new Date().toISOString()
};

function main() {
  expect(
    overlayTextForThumbnail(baseAssistant) === 'Fix Your Export Quality',
    'The first title should be chosen and whitespace collapsed.'
  );
  expect(
    overlayTextForThumbnail({ ...baseAssistant, titles: ['', '  '] }) === 'A hook',
    'An empty title list should fall back to the hook.'
  );
  expect(
    overlayTextForThumbnail(null, '  Fallback   title  ') === 'Fallback title',
    'Without a model the fallback should be used.'
  );
  const long = overlayTextForThumbnail({ ...baseAssistant, titles: ['x'.repeat(120)], hook: '' });
  expect(long.length <= 36, `Overlay text must stay within two short lines, got ${long.length}.`);
  expect(long.endsWith('…'), 'Truncated overlay text should end with an ellipsis.');

  const source = analysis([candidate('a'), candidate('b')]);
  const prepared = shortsStateFromAnalysis(source, settings);
  expect(prepared.candidates.length === 2, 'Every analysed candidate should be kept.');
  expect(prepared.candidates.every(item => item.selected), 'One-click runs approve every candidate.');
  expect(prepared.candidates.every(item => item.status === 'idle'), 'Fresh candidates start idle.');
  expect(prepared.settings.targetDuration === 30, 'Shorts settings must be copied.');
  expect(prepared.candidates[0] !== source.candidates[0], 'Candidates must be copied, not shared.');

  const pickable = [candidate('a'), candidate('b', false), candidate('c'), candidate('d'), candidate('e')];
  const picked = shortsToRender(pickable, 2);
  expect(picked.length === 2, 'The limit should cap the render list.');
  expect(picked.every(item => item.selected), 'Rejected candidates must be skipped.');
  expect(shortsToRender(pickable, 0).length === 0, 'Zero disables rendering.');
  expect(shortsToRender(pickable, 999).length === 4, 'The hard cap should apply.');
  expect(AUTO_PACKAGE_MAX_SHORTS === 8, 'The hard cap is eight shorts.');

  const state = { settings, candidates: [candidate('a'), candidate('b')] };
  const updated = updateShortCandidate(state, 'b', { status: 'done', outputPath: 'out.mp4' });
  expect(updated !== state, 'Updating a candidate must not mutate the previous state.');
  expect(updated.candidates[0] === state.candidates[0], 'Untouched candidates should be reused.');
  expect(updated.candidates[1].status === 'done', 'The patched candidate should change.');
  expect(state.candidates[1].status === 'idle', 'The original state must stay idle.');

  console.log('AI panel helper tests passed.');
}

main();
