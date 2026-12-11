/**
 * Phase 3 orchestration gate: analysis returns scored candidates with a valid
 * static crop, and the crop planner works for both face and center modes.
 *
 * Run: npx tsx scripts/shorts-analysis-test.ts
 */
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { analyzeShortsForVideo, planShortCrop } from '../src/main/video/shorts';
import { probeVideo } from '../src/main/video/probe';
import { ffmpegBinary } from '../src/main/video/ffmpeg-util';
import { disposeFaceDetector } from '../src/main/video/face';
import type { SubtitleCue, VideoInfo } from '../src/shared/types';

const execFileAsync = promisify(execFile);

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function makeCues(duration: number): SubtitleCue[] {
  const lines = [
    'How do you fix a broken export without losing quality?',
    'Most people reach for the wrong setting and make it worse.',
    'Here is the simple three step method that actually works.',
    'First check the source frame rate and match it exactly.',
    'Then normalize the audio to minus sixteen lufs.',
    'Finally export with a constant quality target.',
    'That is how you keep every frame clean and sharp.',
    'Try this workflow on your next video today.'
  ];
  const step = duration / lines.length;
  return lines.map((text, index) => ({
    id: `cue-${index + 1}`,
    start: index * step,
    end: Math.min(duration, (index + 1) * step - 0.08),
    text
  }));
}

async function makeSource(dir: string): Promise<string> {
  const fixture = path.join('test-assets', 'faces', 'group.jpg');
  const file = path.join(dir, 'shorts-source.mp4');
  await execFileAsync(ffmpegBinary(), [
    '-y', '-v', 'error',
    '-loop', '1', '-i', fixture,
    '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000:duration=24',
    '-t', '24', '-r', '30',
    '-vf', 'scale=1280:720:flags=lanczos',
    '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k',
    '-shortest', file
  ], { maxBuffer: 1024 * 1024 * 20 });
  return file;
}

async function main(): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'thumbstudio-shorts-'));
  try {
    const file = await makeSource(dir);
    const video: VideoInfo = await probeVideo(file);
    const settings = {
      targetDuration: 8,
      minDuration: 5,
      maxDuration: 12,
      maxCandidates: 3,
      captions: true,
      captionStyle: 'chunked' as const,
      cropMode: 'face' as const,
      outputProfile: '1080x1920' as const
    };

    const analysis = await analyzeShortsForVideo(
      video,
      makeCues(video.duration),
      settings,
      [[0, video.duration]],
      () => undefined
    );
    expect(analysis.candidates.length > 0, 'Analysis should return at least one candidate.');
    expect(analysis.keywords.length > 0, 'Analysis should extract transcript keywords.');

    for (const candidate of analysis.candidates) {
      expect(candidate.end - candidate.start >= 5, `Candidate ${candidate.id} is shorter than the minimum.`);
      expect(candidate.duration === candidate.end - candidate.start, 'Candidate duration must match its range.');
      expect(candidate.title.length > 0, `Candidate ${candidate.id} should have a title.`);
      expect(candidate.reasons.length > 0, `Candidate ${candidate.id} should explain its score.`);
      expect(candidate.crop, `Candidate ${candidate.id} must have a planned crop.`);
      const crop = candidate.crop!;
      expect(crop.x >= 0 && crop.y >= 0, `Candidate ${candidate.id} crop starts outside the frame.`);
      expect(crop.x + crop.w <= video.width, `Candidate ${candidate.id} crop overflows the source width.`);
      expect(crop.y + crop.h <= video.height, `Candidate ${candidate.id} crop overflows the source height.`);
      expect(Math.abs(crop.w / crop.h - 9 / 16) < 0.02,
        `Candidate ${candidate.id} crop should be 9:16, got ${crop.w}x${crop.h}.`);
    }

    const center = await planShortCrop(video, 2, 10, { ...settings, cropMode: 'center' });
    expect(center.faceCount === 0, 'Center mode must not report faces.');
    expect(center.crop.x === (video.width - center.crop.w) / 2,
      'Center mode should center the crop horizontally.');

    const face = await planShortCrop(video, 2, 10, settings);
    expect(face.crop.w > 0 && face.crop.h > 0, 'Face mode must return a usable crop.');
    expect(face.crop.x + face.crop.w <= video.width && face.crop.y + face.crop.h <= video.height,
      'Face crop must stay inside the source frame.');

    const heuristic = await analyzeShortsForVideo(
      video,
      [],
      { ...settings, maxCandidates: 2 },
      [[0, video.duration]],
      () => undefined
    );
    expect(heuristic.candidates.length > 0, 'Transcript-free analysis should still produce fixed windows.');
    expect(heuristic.candidates.every(candidate => candidate.crop),
      'Transcript-free analysis should still plan crops.');

    disposeFaceDetector();
    console.log('SHORTS ANALYSIS TEST PASSED');
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
