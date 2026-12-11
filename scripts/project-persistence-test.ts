/**
 * Phase 7 persistence audit: v1 -> v2 upgrade, full AI round trip, dirty
 * tracking and out-of-range clamping. Pure shared code, no Electron needed.
 *
 * Run: npx tsx scripts/project-persistence-test.ts
 */
import {
  createProjectFile,
  DEFAULT_SHORTS_SETTINGS,
  DEFAULT_THUMBNAIL_OVERLAY,
  normalizeEditableProject,
  projectSnapshot
} from '../src/shared/project';
import type { EditableProject } from '../src/shared/types';

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function equal(actual: unknown, expected: unknown, message: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${message}\n  expected: ${b}\n  actual:   ${a}`);
}

const DURATION = 120;

function fullProject(): EditableProject {
  return {
    videoPath: 'C:\\videos\\raw.mp4',
    renderOpts: {
      resolution: '1080p',
      quality: 'high',
      fps: '30',
      audioBitrate: '320k',
      outputDir: 'C:\\videos\\out'
    },
    regions: [{ start: 10, end: 12.5, type: 'silence', reason: 'Dead air' }],
    detectedRegions: [{ start: 10, end: 12.5, type: 'silence', reason: 'Dead air' }],
    excluded: [0],
    clipIn: 1,
    clipOut: 90,
    marks: [{ id: 'mark-1', time: 22 }],
    layers: [{
      id: 'layer-1',
      name: 'Music',
      muted: false,
      volume: 0.8,
      clips: [{
        id: 'clip-1',
        path: 'C:\\audio\\music.mp3',
        name: 'music.mp3',
        kind: 'audio',
        hasAudio: true,
        mediaDuration: 60,
        start: 5,
        end: 30,
        offset: 2,
        volume: 0.65
      }]
    }],
    subtitleTracks: [{
      id: 'track-1',
      name: 'English captions',
      language: 'en',
      timing: 'source',
      origin: 'auto',
      cues: [{
        id: 'cue-1',
        start: 3,
        end: 7.5,
        text: 'Hello world this is a test',
        words: [
          { text: 'Hello', start: 3, end: 3.4 },
          { text: 'world', start: 3.4, end: 3.9 },
          { text: 'this', start: 3.9, end: 4.2 },
          { text: 'is', start: 4.2, end: 4.4 },
          { text: 'a', start: 4.4, end: 4.5 },
          { text: 'test', start: 4.5, end: 5 }
        ]
      }]
    }],
    activeSubtitleTrackId: 'track-1',
    captionTargetLanguage: 'hi',
    captionStyle: 'chunked',
    thumbnail: {
      path: 'C:\\videos\\out\\raw_thumbnail.jpg',
      source: 'auto-selected',
      confidence: 0.87,
      frameTime: 42.5
    },
    assistant: {
      titles: ['Ship Faster With This One Trick', 'A Second Title'],
      description: 'A detailed description of the edit.',
      tags: ['editing', 'thumbnail'],
      hashtags: ['#editing', '#studio'],
      chapters: [
        { time: 0, title: 'Intro' },
        { time: 30, title: 'The trick' }
      ],
      hook: 'You are wasting hours.',
      modelId: 'qwen3-1.7b-q4',
      generatedAt: '2026-12-11T12:00:00.000Z'
    },
    shorts: {
      settings: {
        targetDuration: 25,
        minDuration: 15,
        maxDuration: 45,
        maxCandidates: 5,
        captions: true,
        captionStyle: 'chunked',
        cropMode: 'face',
        outputProfile: '720x1280'
      },
      candidates: [{
        id: 'short-1',
        start: 12,
        end: 38,
        duration: 26,
        score: 0.91,
        title: 'The trick',
        reasons: ['Strong hook', 'Complete thought'],
        keywords: ['trick', 'editing'],
        transcript: 'This is the transcript for the short.',
        faceCount: 1,
        crop: { x: 320, y: 0, w: 640, h: 1138 },
        selected: true,
        status: 'done',
        outputPath: 'C:\\videos\\out\\shorts\\short-1.mp4'
      }]
    },
    thumbnailCandidates: [
      {
        id: 'thumb-1',
        frameTime: 42.5,
        score: 0.88,
        path: 'C:\\videos\\out\\thumb-candidates\\raw-thumb-1.jpg',
        faceCount: 2,
        overlayText: 'Ship Faster',
        crop: { x: 100, y: 20, w: 1080, h: 608 }
      },
      {
        id: 'thumb-2',
        frameTime: 77,
        score: 0.74,
        path: 'C:\\videos\\out\\thumb-candidates\\raw-thumb-2.jpg',
        faceCount: 0,
        overlayText: '',
        crop: null
      }
    ],
    thumbnailOverlay: {
      enabled: true,
      text: 'Ship Faster',
      position: 'top',
      fontSize: 92
    }
  };
}

function checkFullRoundTrip(): void {
  const original = fullProject();
  const normalized = normalizeEditableProject(original, DURATION);
  expect(normalized.captionStyle === 'chunked', 'captionStyle must survive normalization.');
  expect(normalized.assistant?.titles.length === 2, 'Assistant titles must survive.');
  expect(normalized.assistant?.chapters[1]?.title === 'The trick', 'Assistant chapters must survive.');
  expect(normalized.shorts.candidates[0]?.outputPath === 'C:\\videos\\out\\shorts\\short-1.mp4',
    'A rendered short output path must survive.');
  expect(normalized.shorts.settings.outputProfile === '720x1280', 'Shorts output profile must survive.');
  expect(normalized.thumbnailCandidates.length === 2, 'Thumbnail candidates must survive.');
  expect(normalized.thumbnailCandidates[0]?.overlayText === 'Ship Faster', 'Candidate overlay text must survive.');
  expect(normalized.thumbnailOverlay.enabled && normalized.thumbnailOverlay.position === 'top',
    'Thumbnail overlay must survive.');
  expect(normalized.subtitleTracks[0]?.cues[0]?.words?.length === 6, 'Word timestamps must survive.');

  const file = createProjectFile(original, 'AI Project', '0.4.0');
  expect(file.version === 2, 'Saving must write project version 2.');
  expect(file.projectName === 'AI Project', 'The project name must be sanitized and saved.');

  const reopenedJson = JSON.parse(JSON.stringify(file));
  const reopened = normalizeEditableProject(reopenedJson, DURATION);
  equal(
    projectSnapshot(reopened),
    projectSnapshot(normalized),
    'A saved and reopened project must serialize exactly like the original.'
  );

  // Dirty tracking: loading and re-normalizing without edits must not differ.
  const savedSnapshot = projectSnapshot(reopened);
  equal(
    projectSnapshot(normalizeEditableProject(reopened, DURATION)),
    savedSnapshot,
    'Opening a project must not mark it dirty.'
  );

  // Stale output paths are kept as plain strings, not dropped.
  const stale = normalizeEditableProject({
    ...original,
    shorts: {
      ...original.shorts,
      candidates: original.shorts.candidates.map(candidate => ({
        ...candidate,
        outputPath: 'Z:\\missing\\short.mp4'
      }))
    }
  }, DURATION);
  expect(stale.shorts.candidates[0]?.outputPath === 'Z:\\missing\\short.mp4',
    'A stale output path must remain as a string.');
}

function checkV1Upgrade(): void {
  const v1 = {
    version: 1,
    appVersion: '0.3.0',
    videoPath: 'C:\\old\\video.mp4',
    renderOpts: {
      resolution: '720p',
      quality: 'balanced',
      fps: 'source',
      audioBitrate: '192k',
      outputDir: ''
    },
    regions: [],
    subtitleTracks: [{
      id: 'track-old',
      name: 'Captions',
      language: 'en',
      timing: 'source',
      origin: 'imported',
      cues: [{ id: 'cue-old', start: 1, end: 2, text: 'Legacy caption' }]
    }]
  };
  const upgraded = normalizeEditableProject(v1, 60);
  expect(upgraded.captionStyle === 'segments', 'v1 projects must default captionStyle to segments.');
  expect(upgraded.assistant === null, 'v1 projects must default to no assistant output.');
  equal(upgraded.shorts.settings, DEFAULT_SHORTS_SETTINGS, 'v1 projects must get default shorts settings.');
  expect(upgraded.shorts.candidates.length === 0, 'v1 projects must start with no shorts candidates.');
  expect(upgraded.thumbnailCandidates.length === 0, 'v1 projects must start with no thumbnail candidates.');
  equal(upgraded.thumbnailOverlay, DEFAULT_THUMBNAIL_OVERLAY, 'v1 projects must get the default overlay.');
  expect(upgraded.subtitleTracks[0]?.cues[0]?.text === 'Legacy caption', 'v1 captions must be preserved.');

  const saved = createProjectFile(upgraded, 'Upgraded', '0.4.0');
  expect(saved.version === 2, 'A v1 project must save back as v2 without data loss.');
  expect(saved.subtitleTracks[0]?.cues[0]?.text === 'Legacy caption', 'v1 caption text must survive saving.');
}

function checkClamping(): void {
  const clamped = normalizeEditableProject({
    videoPath: 'C:\\videos\\raw.mp4',
    clipIn: 500,
    clipOut: -5,
    shorts: {
      settings: {
        targetDuration: 999,
        minDuration: 30,
        maxDuration: 10,
        maxCandidates: 999,
        captions: false,
        captionStyle: 'chunked',
        cropMode: 'face',
        outputProfile: '1080x1920'
      },
      candidates: [{
        id: 'short-x',
        start: 20,
        end: 50,
        duration: 30,
        score: 4,
        title: 'Out of range',
        reasons: [],
        keywords: [],
        transcript: '',
        faceCount: -2,
        crop: null,
        selected: true,
        status: 'bogus'
      }, {
        id: 'short-x',
        start: 10,
        end: 10.2,
        duration: 0.2,
        score: 0.5,
        title: 'Too short',
        reasons: [],
        keywords: [],
        transcript: '',
        faceCount: 0,
        crop: null,
        selected: false,
        status: 'idle'
      }, {
        id: 'short-y',
        start: 100,
        end: 200,
        duration: 100,
        score: 0.5,
        title: 'Out of range',
        reasons: [],
        keywords: [],
        transcript: '',
        faceCount: 0,
        crop: null,
        selected: false,
        status: 'idle'
      }]
    }
  }, 90);

  expect(clamped.clipIn === 90, 'clipIn must clamp to the video duration.');
  expect(clamped.clipOut === 90, 'clipOut must be at least clipIn and clamped.');
  const candidate = clamped.shorts.candidates[0];
  expect(candidate, 'One in-range short should remain.');
  expect(candidate.start === 20 && candidate.end === 50, 'In-range short times must be preserved.');
  expect(candidate.score === 1, 'Scores must clamp to 1.');
  expect(candidate.faceCount === 0, 'Negative face counts must clamp to 0.');
  expect(candidate.status === 'idle', 'Unknown short statuses must fall back to idle.');
  expect(clamped.shorts.candidates.length === 1, 'Out-of-range and sub-second shorts must be dropped.');
  expect(clamped.shorts.settings.targetDuration === 30, 'Target duration must respect the min/max bounds.');
  expect(clamped.shorts.settings.maxCandidates === 24, 'maxCandidates must clamp to 24.');
}

try {
  checkFullRoundTrip();
  checkV1Upgrade();
  checkClamping();
  console.log('PROJECT PERSISTENCE TEST PASSED');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
