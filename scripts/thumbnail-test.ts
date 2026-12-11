/**
 * Phase 6 thumbnail tests: face-aware candidate grid + 1280x720 composition.
 *
 * Run: npx tsx scripts/thumbnail-test.ts
 */
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { generateThumbnailCandidates, scoreThumbnailFrame } from '../src/main/video/thumbnail-candidates';
import { composeThumbnail, wrapOverlayText } from '../src/main/video/thumbnail-compose';
import { probeVideo } from '../src/main/video/probe';
import { ffmpegBinary } from '../src/main/video/ffmpeg-util';
import { disposeFaceDetector } from '../src/main/video/face';

const execFileAsync = promisify(execFile);

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function makeSource(dir: string): Promise<string> {
  const fixture = path.join('test-assets', 'faces', 'group.jpg');
  const file = path.join(dir, 'thumb-source.mp4');
  await execFileAsync(ffmpegBinary(), [
    '-y', '-v', 'error',
    '-loop', '1', '-i', fixture,
    '-t', '20', '-r', '30',
    '-vf', 'scale=1280:720:flags=lanczos',
    '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
    '-an',
    file
  ], { maxBuffer: 1024 * 1024 * 20 });
  return file;
}

async function pixels(file: string): Promise<{ width: number; height: number; data: Uint8ClampedArray }> {
  const image = await loadImage(file);
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  return { width: image.width, height: image.height, data: ctx.getImageData(0, 0, image.width, image.height).data };
}

async function main(): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'thumbstudio-thumb-'));
  try {
    const file = await makeSource(dir);
    const video = await probeVideo(file);
    const out = path.join(dir, 'out');
    const previewDir = path.join(out, 'previews');

    const candidates = await generateThumbnailCandidates(video, previewDir, { count: 6 });
    expect(candidates.length > 0, 'Candidate generation must return frames.');
    expect(candidates.length <= 6, 'Candidate generation must respect the count.');
    expect(candidates.every(candidate => candidate.path), 'Every candidate should have a preview.');
    expect(candidates.every(candidate => candidate.crop), 'Every candidate should have a planned crop.');
    expect(candidates.every(candidate => candidate.score >= 0 && candidate.score <= 1), 'Scores must be normalized.');
    const faceCandidates = candidates.filter(candidate => candidate.faceCount > 0);
    expect(faceCandidates.length > 0, 'The face fixture should produce at least one face candidate.');

    const wrapped = wrapOverlayText('This is a very long thumbnail phrase that must wrap', 18, 2);
    expect(wrapped.length === 2, 'Long overlay text should wrap to at most two lines.');
    expect(wrapped.every(line => line.length <= 20), 'Wrapped lines should stay short.');

    const baseOverlay = { enabled: false, text: '', position: 'bottom' as const, fontSize: 72 };
    const composedPlain = await composeThumbnail({
      video,
      frameTime: candidates[0].frameTime,
      crop: candidates[0].crop,
      overlay: baseOverlay,
      outputDir: path.join(dir, 'plain')
    });
    const plainPixels = await pixels(composedPlain.path);
    expect(plainPixels.width === 1280 && plainPixels.height === 720,
      `Composed image must be 1280x720, got ${plainPixels.width}x${plainPixels.height}.`);

    const composed = await composeThumbnail({
      video,
      frameTime: candidates[0].frameTime,
      crop: candidates[0].crop,
      overlay: { enabled: true, text: 'Fix This Export', position: 'bottom', fontSize: 92 },
      outputDir: path.join(dir, 'overlay')
    });
    const size = (await readFile(composed.path)).byteLength;
    expect(size < 2 * 1024 * 1024, `JPEG must stay under 2 MB, got ${size}.`);

    const textPixels = await pixels(composed.path);
    const badgeLeft = Math.round(1280 * (1 - 0.18));
    const badgeTop = Math.round(720 * (1 - 0.12));
    let changedLower = 0;
    let changedBadge = 0;
    for (let y = 0; y < 720; y += 2) {
      for (let x = 0; x < 1280; x += 2) {
        const offset = (y * 1280 + x) * 4;
        const diff = Math.abs(plainPixels.data[offset] - textPixels.data[offset]) +
          Math.abs(plainPixels.data[offset + 1] - textPixels.data[offset + 1]);
        if (diff < 30) continue;
        if (y > 720 * 0.55) changedLower += 1;
        if (x >= badgeLeft && y >= badgeTop) changedBadge += 1;
      }
    }
    expect(changedLower > 80, 'Overlay text should change pixels in the lower area.');
    expect(changedBadge === 0, `Overlay must stay out of the badge area (changed ${changedBadge} px).`);

    let missingFontFailed = false;
    try {
      await composeThumbnail({
        video,
        frameTime: candidates[0].frameTime,
        crop: candidates[0].crop,
        overlay: { enabled: true, text: 'Hello', position: 'bottom', fontSize: 72 },
        outputDir: path.join(dir, 'bad-font'),
        fontPath: path.join(dir, 'does-not-exist.ttf')
      });
    } catch (cause: any) {
      missingFontFailed = /font is missing/i.test(String(cause?.message || cause));
    }
    expect(missingFontFailed, 'A missing font must fail with a clear message.');

    // scoreThumbnailFrame is exported for the candidate pipeline tests.
    expect(typeof scoreThumbnailFrame === 'function', 'scoreFrame should stay testable.');

    disposeFaceDetector();
    console.log('THUMBNAIL TEST PASSED');
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
