/**
 * Face crop planner + YuNet detector tests.
 *
 * Run: npx tsx scripts/face-test.ts
 */
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { planCrop, planFaceCrop } from '../src/shared/crop';
import { createFaceDetector, disposeFaceDetector } from '../src/main/video/face';
import { ffmpegBinary } from '../src/main/video/ffmpeg-util';

const execFileAsync = promisify(execFile);

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

// Aspect-only crop planning.
const wide = planCrop(1920, 1080, 1080, 1920, 0.5, 0.42);
expect(Math.abs(wide.w / wide.h - 9 / 16) < 0.01, `Wide crop aspect should be 9:16, got ${wide.w}x${wide.h}.`);
expect(wide.x + wide.w <= 1920 && wide.y + wide.h <= 1080, 'Wide crop should stay inside the frame.');
expect(wide.h === 1080 && wide.y === 0, 'A 16:9 source must keep full height when cropping to 9:16.');

const vertical = planCrop(1080, 1920, 1080, 1920);
expect(vertical.x === 0 && vertical.y === 0 && vertical.w === 1080 && vertical.h === 1920,
  `A 9:16 source should not be cropped, got ${JSON.stringify(vertical)}.`);

const almost = planCrop(1440, 1080, 1080, 1920, 0.5, 0.42);
expect(almost.h === 1080 && almost.w < 1440, 'A 4:3 source should crop width, not height.');

// One centered face: the crop must contain it with margin.
const oneFace = planFaceCrop(1920, 1080, 1080, 1920, [
  { time: 1, faces: [{ x: 860, y: 320, w: 200, h: 260, score: 0.95 }] }
]);
expect(oneFace.faceCount === 1 && oneFace.confidence > 0.3, 'A clear centered face should yield a confident crop.');
const faceCenterX = 860 + 100;
expect(oneFace.crop.x <= faceCenterX && oneFace.crop.x + oneFace.crop.w >= faceCenterX,
  'The chosen crop must contain the face center.');
expect(oneFace.crop.x + 20 < faceCenterX && oneFace.crop.x + oneFace.crop.w - 20 > faceCenterX,
  'The face should have horizontal margin inside the crop.');

// Two faces far apart: ambiguous, low confidence, never split both.
const twoFaces = planFaceCrop(1920, 1080, 1080, 1920, [
  { time: 1, faces: [
    { x: 200, y: 300, w: 180, h: 230, score: 0.9 },
    { x: 1540, y: 300, w: 180, h: 230, score: 0.9 }
  ] }
]);
expect(twoFaces.confidence < 0.5, `Wide-set faces should be ambiguous, got ${twoFaces.confidence}.`);
const contains = (center: number) => center >= twoFaces.crop.x && center <= twoFaces.crop.x + twoFaces.crop.w;
expect(!(contains(290) && contains(1630)), 'A 9:16 crop must not claim both far-apart faces.');

// No faces: exact center fallback.
const noFaces = planFaceCrop(1920, 1080, 1080, 1920, [{ faces: [] }]);
expect(noFaces.faceCount === 0 && noFaces.confidence === 0, 'No faces should report zero confidence.');
expect(noFaces.crop.w === wide.w && noFaces.crop.h === wide.h, 'No faces should fall back to the center crop.');

// Detector smoke test on the bundled fixture (skipped if the fixture is absent).
async function runDetectorSmoke(): Promise<void> {
  const fixture = path.join('test-assets', 'faces', 'group.jpg');
  let raw: Buffer;
  try {
    const result = await execFileAsync(ffmpegBinary(), [
      '-v', 'error', '-i', fixture, '-vf', 'scale=640:360',
      '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'
    ], { maxBuffer: 32 * 1024 * 1024, encoding: 'buffer' as never });
    raw = result.stdout as unknown as Buffer;
  } catch {
    console.log('  (face fixture missing, skipping detector smoke test)');
    return;
  }
  const detector = await createFaceDetector();
  const faces = await detector.detect(new Uint8Array(raw), 640, 360);
  expect(faces.length >= 1, `YuNet should find at least one face in the fixture, found ${faces.length}.`);
  expect(faces.every(face => face.x >= 0 && face.y >= 0 && face.w > 0 && face.h > 0),
    'Detected faces should have valid boxes.');
  disposeFaceDetector();
}

async function main(): Promise<void> {
  await runDetectorSmoke();
  console.log('FACE TEST PASSED');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
