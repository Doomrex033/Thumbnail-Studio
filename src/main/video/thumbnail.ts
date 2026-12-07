import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createCanvas } from '@napi-rs/canvas';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import { unpackedBinary } from '../util/binary';
import type { ThumbnailResult, VideoInfo } from '../../shared/types';

const execFileAsync = promisify(execFile);
const W = 320;
const H = 180;
const CHANNELS = 3;
const FRAME_BYTES = W * H * CHANNELS;

interface Candidate {
  index: number;
  score: number;
  hash: string;
  time: number;
}

function toGray(data: Uint8Array): number[] {
  const gray: number[] = new Array(W * H);
  for (let p = 0, i = 0; i < data.length; i += CHANNELS, p++) {
    gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }
  return gray;
}

function dhash(gray: number[]): string {
  let hash = '';
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W - 1; x++) {
      hash += gray[y * W + x] > gray[y * W + x + 1] ? '1' : '0';
    }
  }
  return hash;
}

function hamming(a: string, b: string): number {
  let d = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
  return d;
}

function scoreFrame(data: Uint8Array): number {
  const gray = toGray(data);
  let sum = 0;
  let sumSq = 0;
  let saturation = 0;
  const n = W * H;

  for (let p = 0, i = 0; i < data.length; i += CHANNELS, p++) {
    const l = gray[p];
    sum += l;
    sumSq += l * l;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    saturation += mx === 0 ? 0 : (mx - mn) / mx;
  }

  const mean = sum / n;
  const std = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
  if (mean < 12 || mean > 245 || std < 8) return -1;

  let laplacian = 0;
  let centerEnergy = 0;
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const v = Math.abs(4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - W] - gray[i + W]);
      laplacian += v;
      if (x > W * 0.33 && x < W * 0.67 && y > H * 0.25 && y < H * 0.75) centerEnergy += v;
    }
  }

  const sharpness = Math.min(1, laplacian / (n * 12));
  const energy = Math.min(1, centerEnergy / (n * 4));
  const colorfulness = Math.min(1, saturation / n);
  const brightnessFit = Math.max(0, 1 - Math.abs(mean - 110) / 110);
  const contrast = Math.min(1, std / 128);

  return sharpness * 0.35 + contrast * 0.2 + brightnessFit * 0.2 + colorfulness * 0.1 + energy * 0.15;
}

function pickUnique(sorted: Candidate[]): Candidate {
  for (let i = 0; i < sorted.length; i++) {
    const candidate = sorted[i];
    const isDuplicate = sorted.slice(0, i).some(prev => hamming(prev.hash, candidate.hash) <= 12);
    if (!isDuplicate) return candidate;
  }
  return sorted[0];
}

async function writeFallbackThumbnail(video: VideoInfo, outputPath: string): Promise<void> {
  const canvas = createCanvas(1280, 720);
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createLinearGradient(0, 0, 1280, 720);
  gradient.addColorStop(0, '#101827');
  gradient.addColorStop(1, '#0f766e');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 1280, 720);
  ctx.fillStyle = 'rgba(255,255,255,0.14)';
  ctx.beginPath();
  ctx.arc(1060, 120, 260, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 66px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(path.parse(video.name).name.slice(0, 42), 640, 360);
  ctx.font = '28px sans-serif';
  ctx.fillStyle = '#c7d2fe';
  ctx.fillText('Thumbnail Studio', 640, 420);
  await writeFile(outputPath, await canvas.encode('jpeg', 88));
}

export async function generateThumbnail(video: VideoInfo, outputDir: string): Promise<ThumbnailResult> {
  const binary = unpackedBinary(ffmpegPath as string);
  const tempDir = path.join(outputDir, `.ts-frames-${Date.now()}`);
  const outputPath = path.join(outputDir, `${path.parse(video.name).name}_thumbnail.jpg`);
  await mkdir(tempDir, { recursive: true });

  try {
    const interval = Math.max(1, Math.min(10, Math.round(video.duration / 15) || 1));
    const framesPath = path.join(tempDir, 'frames.raw');

    await execFileAsync(binary, [
      '-v', 'error', '-i', video.path,
      '-vf', `fps=1/${interval},scale=${W}:${H},format=rgb24`,
      '-frames:v', '400',
      '-f', 'rawvideo', '-pix_fmt', 'rgb24',
      framesPath
    ], { maxBuffer: 1024 * 1024 * 20 });

    const raw = await readFile(framesPath);
    const candidates: Candidate[] = [];

    for (let offset = 0, index = 0; offset + FRAME_BYTES <= raw.length; offset += FRAME_BYTES, index++) {
      const data = raw.subarray(offset, offset + FRAME_BYTES);
      const score = scoreFrame(data);
      if (score < 0) continue;
      candidates.push({
        index,
        score,
        hash: dhash(toGray(data)),
        time: index * interval
      });
    }

    if (!candidates.length) throw new Error('No usable frames found.');

    candidates.sort((a, b) => b.score - a.score);
    const best = pickUnique(candidates);
    const time = Math.min(Math.max(0, best.time), Math.max(0, video.duration - 0.1));

    await execFileAsync(binary, [
      '-y', '-v', 'error', '-ss', String(time), '-i', video.path,
      '-frames:v', '1', '-vf', 'scale=1280:720:flags=lanczos',
      '-q:v', '2', outputPath
    ], { maxBuffer: 1024 * 1024 * 20 });

    return {
      path: outputPath,
      source: 'auto-selected',
      confidence: Math.min(1, best.score),
      frameTime: time
    };
  } catch {
    await writeFallbackThumbnail(video, outputPath);
    return { path: outputPath, source: 'fallback', confidence: 0, frameTime: 0 };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
