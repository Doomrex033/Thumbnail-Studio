import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';
import { unpackedBinary } from '../util/binary';
import type { TrimRegion, VideoInfo } from '../../shared/types';

const execFileAsync = promisify(execFile);

async function ffmpegStderr(binary: string, args: string[]): Promise<string> {
  try {
    const { stderr } = await execFileAsync(binary, args, { maxBuffer: 1024 * 1024 * 20 });
    return stderr;
  } catch (error: any) {
    return error?.stderr || '';
  }
}

function parseSilences(stderr: string, duration: number, minSilence: number, paddingMs: number): TrimRegion[] {
  const regions: TrimRegion[] = [];
  let start: number | null = null;
  const pad = paddingMs / 1000;
  for (const line of stderr.split(/\r?\n/)) {
    const s = line.match(/silence_start: ([0-9.]+)/);
    const e = line.match(/silence_end: ([0-9.]+)/);
    if (s) start = Number(s[1]);
    if (e && start !== null) {
      const end = Number(e[1]);
      const rs = Math.max(0, start + pad);
      const re = Math.min(duration, end - pad);
      if (re - rs >= minSilence) regions.push({ start: rs, end: re, type: 'silence', reason: 'Dead air / low audio' });
      start = null;
    }
  }
  return regions;
}

const SW = 160;
const SH = 90;
const BW = 10;
const BH = 10;
const HASH_BITS = 16 * 9;
const STATIC_MIN_SECONDS = 4;

const TW = 80;
const TH = 45;

interface FrameStat {
  hash: string;
  /** Mean absolute difference from the previous frame (0-255 scale). */
  mad: number;
  /** 80x45 gray thumbnail used to verify true duplicate clips. */
  thumb: Buffer;
  signature: number;
}

/** Average-hash the frame; stable against small compression noise. */
function hashFrame(gray: Uint8Array): string {
  let global = 0;
  for (let i = 0; i < gray.length; i++) global += gray[i];
  const mean = global / gray.length;

  let hash = '';
  for (let by = 0; by < 9; by++) {
    for (let bx = 0; bx < 16; bx++) {
      let sum = 0;
      for (let y = 0; y < BH; y++) {
        const row = (by * BH + y) * SW;
        for (let x = 0; x < BW; x++) sum += gray[row + bx * BW + x];
      }
      hash += sum / (BW * BH) >= mean ? '1' : '0';
    }
  }
  return hash;
}

function hamming(a: string, b: string): number {
  let d = 0;
  for (let i = 0; i < HASH_BITS; i++) if (a[i] !== b[i]) d++;
  return d;
}

function meanAbsoluteDiff(previous: Uint8Array, current: Uint8Array): number {
  let diff = 0;
  for (let i = 0; i < current.length; i++) diff += Math.abs(current[i] - previous[i]);
  return diff / current.length;
}

function makeThumb(gray: Uint8Array): Buffer {
  const thumb = Buffer.alloc(TW * TH);
  for (let y = 0; y < TH; y++) {
    for (let x = 0; x < TW; x++) {
      const top = y * 2 * SW + x * 2;
      thumb[y * TW + x] = (gray[top] + gray[top + 1] + gray[top + SW] + gray[top + SW + 1]) / 4;
    }
  }
  return thumb;
}

function signature(thumb: Buffer): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < thumb.length; i++) {
    hash ^= thumb[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function meanSquaredError(a: Buffer, b: Buffer): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  return sum / a.length;
}

async function extractFrameStats(video: VideoInfo): Promise<FrameStat[]> {
  const binary = unpackedBinary(ffmpegPath as string);
  return new Promise((resolve, reject) => {
    const proc = spawn(binary, [
      '-v', 'error', '-i', video.path,
      '-vf', `fps=1,scale=${SW}:${SH}`,
      '-f', 'rawvideo', '-pix_fmt', 'gray', '-'
    ]);

    const frameSize = SW * SH;
    const stats: FrameStat[] = [];
    let carry = Buffer.alloc(0);
    let previous: Buffer | null = null;
    let stderr = '';

    proc.stdout.on('data', (chunk: Buffer) => {
      carry = Buffer.concat([carry, chunk]);
      while (carry.length >= frameSize) {
        const frame = carry.subarray(0, frameSize);
        const thumb = makeThumb(frame);
        stats.push({
          hash: hashFrame(frame),
          mad: previous ? meanAbsoluteDiff(previous, frame) : 255,
          thumb,
          signature: signature(thumb)
        });
        previous = Buffer.from(frame);
        carry = carry.subarray(frameSize);
      }
    });
    proc.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve(stats);
      else reject(new Error(stderr.slice(-300) || `ffmpeg exited ${code}`));
    });
  });
}

function detectStaticAndRepeats(stats: FrameStat[], staticMad: number, mseThreshold: number): TrimRegion[] {
  const regions: TrimRegion[] = [];

  // 1. Held frames: consecutive frames with almost no pixel movement.
  let runStart = 0;
  for (let i = 1; i <= stats.length; i++) {
    const still = i < stats.length && stats[i].mad <= staticMad;
    if (!still) {
      const length = i - runStart;
      if (length >= STATIC_MIN_SECONDS) {
        regions.push({
          start: runStart,
          end: i,
          type: 'repeat',
          reason: `Static / unchanging footage (${Math.round(length)}s)`
        });
      }
      runStart = i;
    }
  }

  // 2. Pasted duplicate clips: only flag a later run when the downscaled frames
  // are near pixel-identical to an earlier run (MSE gate), not merely similar.
  const MIN_DUPLICATE_RUN = 5;
  const MIN_GAP_SECONDS = 6;
  const MAX_CANDIDATES = 200;
  const bySignature = new Map<number, number[]>();

  const insideStatic = (index: number) =>
    regions.some(r => r.reason.startsWith('Static') && index >= r.start && index < r.end);

  for (let i = 0; i < stats.length; i++) {
    const current = stats[i];
    if (!insideStatic(i)) {
      const candidates = bySignature.get(current.signature) ?? [];
      for (const previous of candidates) {
        const gap = i - previous;
        if (gap < MIN_GAP_SECONDS || insideStatic(previous)) continue;
        if (meanSquaredError(stats[previous].thumb, current.thumb) > mseThreshold) continue;

        let run = 1;
        while (
          run < MIN_DUPLICATE_RUN &&
          i - run >= 0 &&
          previous - run >= 0 &&
          stats[i - run].signature === stats[previous - run].signature &&
          meanSquaredError(stats[i - run].thumb, stats[previous - run].thumb) <= mseThreshold
        ) {
          run++;
        }
        if (run < MIN_DUPLICATE_RUN) continue;

        const start = i - run + 1;
        const end = i + 1;
        const existing = regions.find(
          r => r.reason.startsWith('Duplicate') && start <= r.end + 1 && end >= r.start - 1
        );
        if (existing) {
          existing.start = Math.min(existing.start, start);
          existing.end = Math.max(existing.end, end);
        } else {
          regions.push({ start, end, type: 'repeat', reason: 'Duplicate of earlier footage' });
        }
      }
      if (candidates.length >= MAX_CANDIDATES) candidates.shift();
      candidates.push(i);
      bySignature.set(current.signature, candidates);
    }
  }

  return regions;
}

function mergeRegions(regions: TrimRegion[], duration: number, paddingMs: number): TrimRegion[] {
  const pad = paddingMs / 1000;
  const sorted = regions
    .map(r => ({ ...r, start: Math.max(0, r.start), end: Math.min(duration, r.end) }))
    .filter(r => r.end - r.start >= 0.25)
    .sort((a, b) => a.start - b.start);

  const merged: TrimRegion[] = [];
  for (const region of sorted) {
    const last = merged[merged.length - 1];
    if (last && region.start <= last.end + pad) {
      last.end = Math.max(last.end, region.end);
      if (!last.reason.includes(region.reason)) last.reason = `${last.reason}; ${region.reason}`;
    } else {
      merged.push({ ...region });
    }
  }
  return merged;
}

export async function detectTrimRegions(
  video: VideoInfo,
  minSilenceSeconds: number,
  thresholdDb: number,
  paddingMs: number,
  repeatSensitivity = 6
): Promise<TrimRegion[]> {
  const binary = unpackedBinary(ffmpegPath as string);
  const sensitivity = Math.max(1, Math.min(10, repeatSensitivity));
  const staticMad = 0.2 + sensitivity * 0.08;
  const mseThreshold = 1 + sensitivity * 0.25;

  const silenceStderr = await ffmpegStderr(binary, [
    '-v', 'info', '-i', video.path,
    '-af', `silencedetect=noise=${thresholdDb}dB:d=${minSilenceSeconds}`,
    '-f', 'null', '-'
  ]);
  const silence = parseSilences(silenceStderr, video.duration, minSilenceSeconds, paddingMs);

  let repeats: TrimRegion[] = [];
  try {
    const stats = await extractFrameStats(video);
    repeats = detectStaticAndRepeats(stats, staticMad, mseThreshold);
  } catch {
    repeats = [];
  }

  const merged = mergeRegions([...silence, ...repeats], video.duration, paddingMs);

  // Safety net: never auto-remove almost the whole video. If detection is that
  // aggressive, prefer keeping the source intact and let the user decide.
  const removed = merged.reduce((sum, r) => sum + (r.end - r.start), 0);
  if (video.duration > 0 && removed / video.duration > 0.9) return [];
  return merged;
}
