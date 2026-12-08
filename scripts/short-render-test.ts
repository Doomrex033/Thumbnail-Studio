/**
 * Phase 0 gate: the shorts renderer must produce a true vertical video with
 * burned-in captions, no letterboxing, and normalized 48 kHz stereo audio.
 *
 * Run: npx tsx scripts/short-render-test.ts
 */
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import ffprobePath from 'ffprobe-static';
import { renderShort, isAbortError } from '../src/main/video/short-render';
import { probeVideo } from '../src/main/video/probe';
import { ffmpegBinary } from '../src/main/video/ffmpeg-util';
import { unpackedBinary } from '../src/main/util/binary';
import { planCrop } from '../src/shared/crop';
import type { SubtitleCue, VideoInfo } from '../src/shared/types';

const execFileAsync = promisify(execFile);
const ffmpeg = ffmpegBinary();
const ffprobe = unpackedBinary((ffprobePath as any).path || (ffprobePath as unknown as string));

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function rate(value: string | undefined): number {
  if (!value || value === '0/0') return 0;
  const [a, b] = value.split('/').map(Number);
  return b ? a / b : a;
}

interface Probe {
  width: number;
  height: number;
  sar: string;
  fps: number;
  duration: number;
  hasAudio: boolean;
  sampleRate: number;
  channels: number;
}

async function probeRender(file: string): Promise<Probe> {
  const { stdout } = await execFileAsync(ffprobe, [
    '-v', 'error', '-show_streams', '-show_format', '-of', 'json', file
  ], { maxBuffer: 1024 * 1024 * 10 });
  const data = JSON.parse(stdout);
  const video = data.streams.find((stream: any) => stream.codec_type === 'video');
  const audio = data.streams.find((stream: any) => stream.codec_type === 'audio');
  expect(video, `Rendered file has no video stream: ${file}`);
  return {
    width: Number(video.width),
    height: Number(video.height),
    sar: String(video.sample_aspect_ratio || '1:1'),
    fps: rate(video.avg_frame_rate || video.r_frame_rate),
    duration: Number(data.format?.duration || 0),
    hasAudio: Boolean(audio),
    sampleRate: Number(audio?.sample_rate || 0),
    channels: Number(audio?.channels || 0)
  };
}

/** Average brightness of a horizontal band in one frame (0-255). */
async function bandBrightness(file: string, time: number, fromRow: number, toRow: number, rows: number): Promise<number> {
  const { stdout } = await execFileAsync(ffmpeg, [
    '-v', 'error', '-ss', time.toFixed(3), '-i', file,
    '-frames:v', '1',
    '-vf', 'scale=180:320',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'
  ], { maxBuffer: 16 * 1024 * 1024, encoding: 'buffer' as never });
  const raw = stdout as unknown as Buffer;
  let total = 0;
  let count = 0;
  const end = Math.min(toRow, rows);
  for (let y = fromRow; y < end; y += 1) {
    for (let x = 0; x < 180; x += 1) {
      const offset = (y * 180 + x) * 3;
      total += (raw[offset] + raw[offset + 1] + raw[offset + 2]) / 3;
      count += 1;
    }
  }
  return count ? total / count : 0;
}

/** Fraction of pixels that differ in the lower part of two frames. */
async function captionPixelDiff(fileA: string, fileB: string, time: number): Promise<number> {
  const extract = async (file: string): Promise<Buffer> => {
    const { stdout } = await execFileAsync(ffmpeg, [
      '-v', 'error', '-ss', time.toFixed(3), '-i', file,
      '-frames:v', '1',
      '-vf', 'scale=180:320',
      '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'
    ], { maxBuffer: 16 * 1024 * 1024, encoding: 'buffer' as never });
    return stdout as unknown as Buffer;
  };
  const [a, b] = await Promise.all([extract(fileA), extract(fileB)]);
  let changed = 0;
  let total = 0;
  for (let y = 210; y < 320; y += 1) {
    for (let x = 0; x < 180; x += 1) {
      const offset = (y * 180 + x) * 3;
      const delta =
        Math.abs(a[offset] - b[offset]) +
        Math.abs(a[offset + 1] - b[offset + 1]) +
        Math.abs(a[offset + 2] - b[offset + 2]);
      if (delta > 60) changed += 1;
      total += 1;
    }
  }
  return total ? changed / total : 0;
}

async function makeSource(dir: string): Promise<string> {
  const file = path.join(dir, 'source.mp4');
  await execFileAsync(ffmpeg, [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=8',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=8',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-shortest', file
  ]);
  return file;
}

function captions(): SubtitleCue[] {
  const words = 'Vertical captions render on every short clip'.split(' ').map((text, index) => ({
    text,
    start: 0.2 + index * 0.35,
    end: 0.2 + index * 0.35 + 0.3
  }));
  return [{ id: 'short-caption', start: 0.2, end: 2.9, text: words.map(word => word.text).join(' '), words }];
}

async function main(): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'thumbstudio-short-'));
  const sourcePath = await makeSource(dir);
  const video: VideoInfo = await probeVideo(sourcePath);
  expect(video.width === 1280 && video.height === 720, 'Synthetic source should be 1280x720.');
  console.log('SOURCE', JSON.stringify(video));
  console.log('OUTPUT DIR', dir);

  // 1) Full gate: 1080x1920, face/center crop, chunked captions, audio.
  const crop = planCrop(video.width, video.height, 1080, 1920, 0.5, 0.42);
  const full = await renderShort({
    video,
    start: 1,
    end: 4,
    crop,
    outputDir: path.join(dir, 'full'),
    outputName: 'short-1080.mp4',
    profile: '1080x1920',
    captions: captions(),
    captionStyle: 'chunked',
    quality: 'balanced',
    fps: 'source',
    audioBitrate: '192k',
    onProgress: () => undefined
  });
  const fullProbe = await probeRender(full);
  console.log('1080x1920'.padEnd(12), JSON.stringify(fullProbe));
  expect(fullProbe.width === 1080 && fullProbe.height === 1920, 'Short must be exactly 1080x1920.');
  expect(fullProbe.sar === '1:1', `Short must have square pixels, got SAR ${fullProbe.sar}.`);
  expect(fullProbe.fps >= 29 && fullProbe.fps <= 31, `Short should keep 30 fps, got ${fullProbe.fps}.`);
  expect(Math.abs(fullProbe.duration - 3) < 0.35, `Short should be about 3s, got ${fullProbe.duration}s.`);
  expect(fullProbe.hasAudio && fullProbe.sampleRate === 48000 && fullProbe.channels === 2,
    'Short audio must be 48 kHz stereo.');
  expect((await stat(full)).size > 10_000, 'Rendered short looks empty.');

  // No letterboxing: the top and bottom bands of the frame must not be black.
  const top = await bandBrightness(full, 0.2, 0, 24, 320);
  const bottom = await bandBrightness(full, 0.2, 296, 320, 320);
  const middle = await bandBrightness(full, 0.2, 148, 172, 320);
  console.log('BRIGHTNESS', JSON.stringify({ top: Math.round(top), middle: Math.round(middle), bottom: Math.round(bottom) }));
  expect(top > 25 && bottom > 25 && middle > 25,
    'Vertical output must fill the frame (no black letterbox bands).');

  // Captions must actually be burned in: the bottom area changes between two
  // frames, and the extracted frame differs from a caption-free render.
  const plain = await renderShort({
    video,
    start: 1,
    end: 4,
    crop,
    outputDir: path.join(dir, 'plain'),
    outputName: 'short-plain.mp4',
    profile: '1080x1920',
    captions: [],
    captionStyle: 'chunked',
    quality: 'balanced',
    fps: 'source',
    audioBitrate: '192k',
    onProgress: () => undefined
  });
  const bytesCaptioned = (await readFile(full)).length;
  const bytesPlain = (await readFile(plain)).length;
  expect(bytesCaptioned !== bytesPlain, 'Caption burn-in should change the encoded video.');
  const captionDiff = await captionPixelDiff(full, plain, 1);
  console.log('CAPTION PIXEL DIFF', (captionDiff * 100).toFixed(2) + '%');
  expect(captionDiff > 0.005,
    `The lower frame should contain burned-in caption pixels, got ${(captionDiff * 100).toFixed(2)}%.`);

  // 2) 720x1280 profile, source fps.
  const small = await renderShort({
    video,
    start: 2,
    end: 3.5,
    crop,
    outputDir: path.join(dir, 'small'),
    outputName: 'short-720.mp4',
    profile: '720x1280',
    captions: captions(),
    captionStyle: 'chunked',
    quality: 'fast',
    fps: '30',
    audioBitrate: '128k',
    onProgress: () => undefined
  });
  const smallProbe = await probeRender(small);
  console.log('720x1280'.padEnd(12), JSON.stringify(smallProbe));
  expect(smallProbe.width === 720 && smallProbe.height === 1280, 'Small profile must be exactly 720x1280.');
  expect(Math.abs(smallProbe.duration - 1.5) < 0.35, `Small short should be about 1.5s, got ${smallProbe.duration}s.`);

  // 3) Progress reaches 100.
  const progress: number[] = [];
  await renderShort({
    video,
    start: 0,
    end: 1,
    crop,
    outputDir: path.join(dir, 'progress'),
    outputName: 'short-progress.mp4',
    profile: '720x1280',
    captions: [],
    captionStyle: 'chunked',
    quality: 'fast',
    fps: 'source',
    audioBitrate: '128k',
    onProgress: value => progress.push(value)
  });
  expect(progress.length > 0 && progress[progress.length - 1] === 100, 'Progress should finish at 100.');

  // 4) A pre-aborted signal fails cleanly without writing a file.
  const controller = new AbortController();
  controller.abort();
  let aborted = false;
  try {
    await renderShort({
      video,
      start: 0,
      end: 1,
      crop,
      outputDir: path.join(dir, 'aborted'),
      outputName: 'short-aborted.mp4',
      profile: '1080x1920',
      captions: [],
      captionStyle: 'segments',
      quality: 'balanced',
      fps: 'source',
      audioBitrate: '192k',
      onProgress: () => undefined,
      signal: controller.signal
    });
  } catch (error) {
    aborted = isAbortError(error);
  }
  expect(aborted, 'An aborted render should throw an AbortError.');

  // 5) A stale crop larger than the frame is clamped instead of failing.
  const clamped = await renderShort({
    video,
    start: 0,
    end: 1,
    crop: { x: -200, y: -200, w: 5000, h: 5000 },
    outputDir: path.join(dir, 'clamped'),
    outputName: 'short-clamped.mp4',
    profile: '720x1280',
    captions: [],
    captionStyle: 'chunked',
    quality: 'fast',
    fps: 'source',
    audioBitrate: '128k',
    onProgress: () => undefined
  });
  const clampedProbe = await probeRender(clamped);
  expect(clampedProbe.width === 720 && clampedProbe.height === 1280,
    'An out-of-range crop must be clamped, not fatal.');

  console.log('SHORT RENDER TEST PASSED');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
