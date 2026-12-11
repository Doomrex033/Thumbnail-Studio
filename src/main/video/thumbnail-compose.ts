import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createCanvas, GlobalFonts, loadImage, type SKRSContext2D } from '@napi-rs/canvas';
import { assetRoot } from '../util/assets';
import { planCrop } from '../../shared/crop';
import type { CropRect, ThumbnailOverlay, ThumbnailResult, VideoInfo } from '../../shared/types';
import { ffmpegBinary } from './ffmpeg-util';

/**
 * Compose a finished 1280x720 thumbnail: one source frame, a 16:9 crop, a
 * bottom scrim and a wrapped overlay kept clear of the progress bar and the
 * duration badge. Everything runs locally with canvas + ffmpeg.
 */

const WIDTH = 1280;
const HEIGHT = 720;
const MAX_BYTES = 2 * 1024 * 1024;
const LEFT = 64;
const TOP = 56;
const SAFE_BOTTOM = HEIGHT - Math.round(HEIGHT * 0.08);
const SAFE_RIGHT = WIDTH - Math.round(WIDTH * 0.18) - 40;

export interface ComposeThumbnailInput {
  video: VideoInfo;
  frameTime: number;
  crop: CropRect | null;
  overlay: ThumbnailOverlay;
  outputDir: string;
  /** Optional explicit font path; bundled Noto fonts are used by default. */
  fontPath?: string;
}

function cleanText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function wrapOverlayText(text: string, maxChars = 18, maxLines = 2): string[] {
  const words = cleanText(text).split(' ').filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length <= maxChars) {
      current = next;
      continue;
    }
    if (current) lines.push(current);
    current = word.length > maxChars ? `${word.slice(0, maxChars - 1)}…` : word;
    if (lines.length >= maxLines) break;
  }
  if (current && lines.length < maxLines) lines.push(current);
  if (!lines.length) return [];
  if (lines.length > maxLines) lines.length = maxLines;
  return lines;
}

function scriptFor(text: string): 'latin' | 'devanagari' | 'gujarati' {
  if (/[\u0A80-\u0AFF]/.test(text)) return 'gujarati';
  if (/[\u0900-\u097F]/.test(text)) return 'devanagari';
  return 'latin';
}

const fontsRoot = () => path.join(assetRoot(), 'fonts');
const FONT_FILES = {
  latin: 'NotoSans-Bold.ttf',
  devanagari: 'NotoSansDevanagari-Bold.ttf',
  gujarati: 'NotoSansGujarati-Bold.ttf'
} as const;

let registered = new Set<string>();

function register(fontPath: string): string {
  const alias = `TSOverlay-${path.parse(fontPath).name.replace(/[^\w-]/g, '')}`;
  if (!registered.has(alias)) {
    GlobalFonts.registerFromPath(fontPath, alias);
    registered.add(alias);
  }
  return alias;
}

function fontFamily(text: string, explicit?: string): string {
  if (explicit) {
    if (!existsSync(explicit)) throw new Error(`The thumbnail font is missing: ${explicit}`);
    return register(explicit);
  }
  const script = scriptFor(text);
  const file = path.join(fontsRoot(), FONT_FILES[script]);
  if (existsSync(file)) return register(file);
  // Latin overlays can degrade to the platform font; other scripts cannot.
  if (script === 'latin') return 'sans-serif';
  throw new Error(
    `The ${script} thumbnail font is missing. Reinstall the app so assets/fonts is restored.`
  );
}

function drawOverlay(
  ctx: SKRSContext2D,
  overlay: ThumbnailOverlay,
  family: string
): void {
  const text = cleanText(overlay.text);
  if (!text) return;
  const fontSize = Math.max(32, Math.min(140, overlay.fontSize || 72));
  ctx.font = `800 ${fontSize}px "${family}"`;
  const lines = wrapOverlayText(text, 20, 2);
  if (!lines.length) return;

  const lineHeight = Math.round(fontSize * 1.12);
  const blockHeight = lines.length * lineHeight;
  let blockTop: number;
  if (overlay.position === 'top') blockTop = TOP;
  else if (overlay.position === 'center') blockTop = Math.max(TOP, Math.round((HEIGHT - blockHeight) / 2));
  else blockTop = Math.max(TOP, SAFE_BOTTOM - blockHeight - 12);

  // The base bottom scrim already backs bottom-aligned text. Top/center text
  // gets a local gradient so it stays readable on bright frames.
  if (overlay.position !== 'bottom') {
    const scrimTop = overlay.position === 'top'
      ? 0
      : Math.max(0, blockTop - 36);
    const scrimHeight = overlay.position === 'top'
      ? Math.min(HEIGHT * 0.42, blockTop + blockHeight + 48)
      : Math.min(HEIGHT, blockTop + blockHeight + 48 - scrimTop);
    const scrim = ctx.createLinearGradient(0, scrimTop, 0, scrimTop + scrimHeight);
    if (overlay.position === 'top') {
      scrim.addColorStop(0, 'rgba(0,0,0,0.62)');
      scrim.addColorStop(1, 'rgba(0,0,0,0)');
    } else {
      scrim.addColorStop(0, 'rgba(0,0,0,0)');
      scrim.addColorStop(1, 'rgba(0,0,0,0.72)');
    }
    ctx.fillStyle = scrim;
    ctx.fillRect(0, scrimTop, WIDTH, scrimHeight);
  }

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.lineJoin = 'round';
  ctx.shadowColor = 'rgba(0,0,0,0.65)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;
  lines.forEach((line, index) => {
    const y = blockTop + index * lineHeight;
    ctx.strokeStyle = 'rgba(0,0,0,0.88)';
    ctx.lineWidth = Math.max(6, Math.round(fontSize * 0.12));
    ctx.strokeText(line, LEFT, y, SAFE_RIGHT - LEFT);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(line, LEFT, y, SAFE_RIGHT - LEFT);
  });
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
}

function extractFrame(input: ComposeThumbnailInput, target: string): Promise<void> {
  const source = input.crop && input.crop.w >= 2 && input.crop.h >= 2
    ? input.crop
    : planCrop(input.video.width, input.video.height, WIDTH, HEIGHT, 0.5, 0.42);
  let w = Math.min(input.video.width, Math.max(2, Math.round(source.w)));
  let h = Math.min(input.video.height, Math.max(2, Math.round(source.h)));
  if (w % 2 !== 0) w -= 1;
  if (h % 2 !== 0) h -= 1;
  const x = Math.max(0, Math.min(Math.round(source.x), input.video.width - w));
  const y = Math.max(0, Math.min(Math.round(source.y), input.video.height - h));
  const time = Math.max(0, Math.min(input.frameTime, Math.max(0, input.video.duration - 0.05)));

  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegBinary(), [
      '-y', '-v', 'error',
      '-ss', time.toFixed(3),
      '-i', input.video.path,
      '-frames:v', '1',
      '-vf', `crop=${w}:${h}:${x}:${y},scale=${WIDTH}:${HEIGHT}:flags=lanczos,setsar=1`,
      '-q:v', '2',
      target
    ], { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', chunk => { stderr += chunk.toString(); });
    proc.on('error', reject);
    proc.on('close', code => (code === 0 ? resolve() : reject(new Error(stderr.slice(-400) || `ffmpeg exited with code ${code}`))));
  });
}

export async function composeThumbnail(input: ComposeThumbnailInput): Promise<ThumbnailResult> {
  await mkdir(input.outputDir, { recursive: true });
  const base = path.basename(input.video.name, path.extname(input.video.name));
  const outputPath = path.join(input.outputDir, `${base}_thumbnail.jpg`);
  const temp = path.join(
    input.outputDir,
    `.ts-compose-${process.pid}-${Date.now()}.jpg`
  );

  try {
    await extractFrame(input, temp);
    const image = await loadImage(temp);
    const canvas = createCanvas(WIDTH, HEIGHT);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0, WIDTH, HEIGHT);

    // Base bottom scrim (spec: lower 42%) regardless of text position.
    const scrim = ctx.createLinearGradient(0, HEIGHT * 0.58, 0, HEIGHT);
    scrim.addColorStop(0, 'rgba(0,0,0,0)');
    scrim.addColorStop(1, 'rgba(0,0,0,0.72)');
    ctx.fillStyle = scrim;
    ctx.fillRect(0, HEIGHT * 0.58, WIDTH, HEIGHT * 0.42);

    if (input.overlay.enabled) {
      const family = fontFamily(input.overlay.text, input.fontPath);
      drawOverlay(ctx, input.overlay, family);
    }

    let data = await canvas.encode('jpeg', 90);
    if (data.byteLength > MAX_BYTES) data = await canvas.encode('jpeg', 85);
    if (data.byteLength > MAX_BYTES) {
      throw new Error('The composed thumbnail is larger than 2 MB even at quality 85.');
    }
    await writeFile(outputPath, data);

    return {
      path: outputPath,
      source: 'auto-selected',
      confidence: 0.9,
      frameTime: Math.max(0, Math.min(input.frameTime, input.video.duration))
    };
  } finally {
    await rm(temp, { force: true }).catch(() => undefined);
  }
}

/** Throw a clear error early when the bundled fonts are missing. */
export function assertThumbnailFonts(text = 'Aa'): void {
  const script = scriptFor(text);
  const file = path.join(fontsRoot(), FONT_FILES[script]);
  if (!existsSync(file)) {
    throw new Error(`The ${script} thumbnail font is missing: ${file}`);
  }
}

export async function composedFileSize(filePath: string): Promise<number> {
  return (await stat(filePath)).size;
}
