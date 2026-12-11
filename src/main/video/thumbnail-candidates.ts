import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { planFaceCrop, type FaceBox } from '../../shared/crop';
import type { CropRect, ThumbnailCandidate, VideoInfo } from '../../shared/types';
import { detectFacesAt } from './face';
import { ffmpegBinary } from './ffmpeg-util';

/**
 * Face-aware thumbnail candidate grid. Frames are streamed at ~1 fps at
 * 640x360, scored for sharpness/contrast/colour, then only the best 40 are
 * sent through YuNet. The final image is still produced by thumbnail.ts or
 * thumbnail-compose.ts; this module only ranks and previews frames.
 */

const W = 640;
const H = 360;
const CHANNELS = 3;
const FRAME_BYTES = W * H * CHANNELS;
const MAX_FRAMES = 400;
const FACE_FRAMES = 40;

interface ScoredFrame {
  time: number;
  score: number;
  hash: string;
  faces: FaceBox[];
  crop: CropRect | null;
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
  let distance = 0;
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) if (a[index] !== b[index]) distance += 1;
  return distance;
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

/** Stream 1 fps frames and keep only per-frame scores; nothing large is stored. */
function streamFrames(
  video: VideoInfo,
  onFrame: (data: Uint8Array, time: number) => void,
  signal?: AbortSignal
): Promise<number> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegBinary(), [
      '-v', 'error',
      '-i', video.path,
      '-vf', `fps=1,scale=${W}:${H}`,
      '-frames:v', String(MAX_FRAMES),
      '-f', 'rawvideo',
      '-pix_fmt', 'rgb24',
      '-'
    ], { windowsHide: true });

    let buffer: Buffer = Buffer.alloc(0);
    let index = 0;
    let stderr = '';
    proc.stdout.on('data', (chunk: Buffer) => {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
      while (buffer.length >= FRAME_BYTES) {
        const frame = new Uint8Array(buffer.subarray(0, FRAME_BYTES));
        onFrame(frame, index);
        index += 1;
        buffer = buffer.subarray(FRAME_BYTES);
      }
    });
    proc.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    proc.on('error', reject);
    signal?.addEventListener('abort', () => {
      proc.kill('SIGKILL');
      reject(new DOMException('Aborted', 'AbortError'));
    }, { once: true });
    proc.on('close', code => {
      if (signal?.aborted) return;
      if (code === 0 || index > 0) resolve(index);
      else reject(new Error(stderr.slice(-400) || `ffmpeg exited with code ${code}`));
    });
  });
}

function faceScore(faces: FaceBox[], frameWidth: number, frameHeight: number, baseScore: number): number {
  if (!faces.length) return 0;
  const frameArea = frameWidth * frameHeight;
  const largest = faces.reduce((best, face) => (face.w * face.h > best.w * best.h ? face : best), faces[0]);
  const area = Math.min(1, (largest.w * largest.h) / Math.max(1, frameArea * 0.18));
  const cx = largest.x + largest.w / 2;
  const cy = largest.y + largest.h / 2;
  const distance = Math.hypot(cx - frameWidth / 2, cy - frameHeight / 2) / Math.hypot(frameWidth, frameHeight);
  const center = Math.max(0, 1 - distance * 2);
  const sharpness = Math.min(1, Math.max(0, baseScore));
  const touchesEdge = faces.some(face =>
    face.x <= 2 || face.y <= 2 ||
    face.x + face.w >= frameWidth - 2 || face.y + face.h >= frameHeight - 2
  );
  const border = touchesEdge ? 0 : 1;
  return 0.4 * area + 0.25 * center + 0.2 * sharpness + 0.15 * border;
}

async function extractPreview(
  video: VideoInfo,
  time: number,
  target: string
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(ffmpegBinary(), [
      '-y', '-v', 'error',
      '-ss', Math.max(0, time).toFixed(3),
      '-i', video.path,
      '-frames:v', '1',
      '-vf', 'scale=640:360:flags=lanczos',
      '-q:v', '3',
      target
    ], { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', chunk => { stderr += chunk.toString(); });
    proc.on('error', reject);
    proc.on('close', code => (code === 0 ? resolve() : reject(new Error(stderr.slice(-300)))));
  });
}

export interface ThumbnailCandidateOptions {
  count?: number;
  signal?: AbortSignal;
  onProgress?: (stage: string, percent: number) => void;
}

export async function generateThumbnailCandidates(
  video: VideoInfo,
  outputDir: string,
  options: ThumbnailCandidateOptions = {}
): Promise<ThumbnailCandidate[]> {
  const count = Math.max(1, Math.min(12, options.count ?? 6));
  const previewDir = path.join(outputDir, 'thumb-candidates');
  await mkdir(previewDir, { recursive: true });
  options.onProgress?.('Sampling frames…', 5);

  const scored: Array<{ time: number; score: number; hash: string }> = [];
  await streamFrames(video, (data, index) => {
    const score = scoreFrame(data);
    if (score < 0) return;
    scored.push({ time: index, score, hash: dhash(toGray(data)) });
  }, options.signal);

  if (!scored.length) throw new Error('No usable frames were found in this video.');
  options.onProgress?.(`Scoring ${scored.length} frames…`, 25);

  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, FACE_FRAMES);
  const enriched: ScoredFrame[] = [];

  for (let index = 0; index < top.length; index += 1) {
    if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const frame = top[index];
    let faces: FaceBox[] = [];
    try {
      faces = await detectFacesAt(video, frame.time);
    } catch {
      faces = [];
    }
    const face = faceScore(faces, W, H, frame.score);
    const finalScore = faces.length ? 0.55 * frame.score + 0.45 * face : frame.score;
    const planned = planFaceCrop(video.width, video.height, 1280, 720, [{
      time: frame.time,
      faces: faces.map(box => ({
        ...box,
        x: (box.x / W) * video.width,
        y: (box.y / H) * video.height,
        w: (box.w / W) * video.width,
        h: (box.h / H) * video.height
      }))
    }]);
    enriched.push({
      time: frame.time,
      score: finalScore,
      hash: frame.hash,
      faces,
      crop: planned.crop
    });
    options.onProgress?.(
      `Analyzing faces ${index + 1}/${top.length}…`,
      25 + Math.round(((index + 1) / top.length) * 55)
    );
  }

  enriched.sort((a, b) => b.score - a.score);
  const chosen: ScoredFrame[] = [];
  for (const candidate of enriched) {
    if (chosen.length >= count) break;
    if (chosen.some(previous => hamming(previous.hash, candidate.hash) <= 12)) continue;
    chosen.push(candidate);
  }
  // If the video is static, fall back to the best distinct-ish frames.
  for (const candidate of enriched) {
    if (chosen.length >= count) break;
    if (chosen.includes(candidate)) continue;
    chosen.push(candidate);
  }

  options.onProgress?.('Writing previews…', 85);
  const result: ThumbnailCandidate[] = [];
  for (let index = 0; index < chosen.length; index += 1) {
    const frame = chosen[index];
    const id = `thumb-${index + 1}`;
    const previewPath = path.join(previewDir, `${path.parse(video.name).name}-${id}.jpg`);
    try {
      await extractPreview(video, frame.time, previewPath);
    } catch {
      continue;
    }
    result.push({
      id,
      frameTime: frame.time,
      score: Math.min(1, frame.score),
      path: previewPath,
      faceCount: frame.faces.length,
      overlayText: '',
      crop: frame.crop
    });
  }
  options.onProgress?.('Candidates ready', 100);
  return result;
}

export { scoreFrame as scoreThumbnailFrame };
