import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { planCrop } from '../../shared/crop';
import { chunkCues, cuesToAss } from '../../shared/subtitles';
import { ffmpegBinary, killProcessTree, qualityToCrf, supportsAacMf } from './ffmpeg-util';
import type {
  CaptionStyle,
  CropRect,
  RenderOptions,
  SubtitleCue,
  VideoInfo
} from '../../shared/types';

const SHORT_RES: Record<string, [number, number]> = {
  '1080x1920': [1080, 1920],
  '720x1280': [720, 1280]
};

export interface ShortRenderInput {
  video: VideoInfo;
  start: number;
  end: number;
  crop: CropRect;
  outputDir: string;
  outputName: string;
  profile: '1080x1920' | '720x1280';
  captions: SubtitleCue[];
  captionStyle: CaptionStyle;
  quality: RenderOptions['quality'];
  fps: RenderOptions['fps'];
  audioBitrate: RenderOptions['audioBitrate'];
  onProgress: (p: number) => void;
  signal?: AbortSignal;
}

export function abortError(): Error {
  const error = new Error('Render cancelled.');
  error.name = 'AbortError';
  return error;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/**
 * Render one vertical short. The frame is cropped (never letterboxed), scaled
 * to the target profile, and optional captions are burned in.
 */
export async function renderShort(input: ShortRenderInput): Promise<string> {
  if (input.signal?.aborted) throw abortError();

  const start = Math.max(0, Math.min(input.start, input.video.duration));
  const end = Math.max(start + 0.2, Math.min(input.end, input.video.duration));
  const duration = end - start;
  if (!(duration > 0.1)) throw new Error('The selected short is too short to render.');

  const [targetW, targetH] = SHORT_RES[input.profile] ?? SHORT_RES['1080x1920'];
  const crop = input.crop?.w > 1 && input.crop?.h > 1
    ? input.crop
    : planCrop(input.video.width, input.video.height, targetW, targetH, 0.5, 0.42);

  // Clamp the crop to the source frame so a stale saved crop cannot make
  // ffmpeg fail on an out-of-range rectangle.
  const safeW = Math.min(crop.w, input.video.width);
  const safeH = Math.min(crop.h, input.video.height);
  const safeX = Math.max(0, Math.min(crop.x, input.video.width - safeW));
  const safeY = Math.max(0, Math.min(crop.y, input.video.height - safeH));

  const binary = ffmpegBinary();
  await mkdir(input.outputDir, { recursive: true });
  const outputPath = path.join(input.outputDir, input.outputName || 'short.mp4');

  const sourceFps = input.video.fps > 0 ? input.video.fps : 30;
  const fps = input.fps === 'source' ? sourceFps : Number(input.fps);
  const fpsFilter = Number.isInteger(fps) ? String(fps) : fps.toFixed(6);

  const captions = input.captions.length
    ? input.captionStyle === 'chunked' ? chunkCues(input.captions, 3) : input.captions
    : [];

  let subtitleDir = '';
  try {
    const filterParts: string[] = [
      `[0:v]crop=${safeW}:${safeH}:${safeX}:${safeY},` +
      `scale=${targetW}:${targetH}:flags=lanczos,setsar=1,fps=${fpsFilter},format=yuv420p[v0]`
    ];
    let videoLabel = '[v0]';

    if (captions.length) {
      subtitleDir = await mkdtemp(path.join(os.tmpdir(), 'thumbstudio-short-subs-'));
      await writeFile(
        path.join(subtitleDir, 'captions.ass'),
        cuesToAss(captions, {
          playResX: targetW,
          playResY: targetH,
          fontSize: targetW >= 1080 ? 64 : 44,
          alignment: 2,
          marginL: Math.round(targetW * 0.083),
          marginR: Math.round(targetW * 0.083),
          marginV: targetH >= 1920 ? 220 : 150,
          outline: 4,
          bold: 1,
          maxLineChars: 20
        }),
        'utf8'
      );
      filterParts.push(`${videoLabel}ass=filename=captions.ass[subtitled]`);
      videoLabel = '[subtitled]';
    }

    const audioLabels: string[] = [];
    if (input.video.hasAudio) {
      filterParts.push(
        `[0:a]aresample=48000,highpass=f=60,alimiter=limit=0.95,` +
        `loudnorm=I=-16:TP=-1.5:LRA=11,apad=whole_dur=${duration.toFixed(3)},` +
        `atrim=0:${duration.toFixed(3)}[a]`
      );
      audioLabels.push('[a]');
    }

    const audioEncoder = audioLabels.length && await supportsAacMf(binary) ? 'aac_mf' : 'aac';
    const buildArgs = (encoder: 'aac' | 'aac_mf'): string[] => {
      const args: string[] = [
        '-y', '-v', 'error', '-progress', 'pipe:1',
        '-ss', start.toFixed(3),
        '-t', duration.toFixed(3),
        '-i', input.video.path,
        '-filter_complex', filterParts.join(';'),
        '-map', videoLabel
      ];
      if (audioLabels.length) {
        args.push('-map', '[a]', '-c:a', encoder, '-b:a', input.audioBitrate, '-ar', '48000', '-ac', '2');
      } else {
        args.push('-an');
      }
      args.push(
        '-t', duration.toFixed(3),
        '-c:v', 'libx264',
        '-preset', input.quality === 'fast' ? 'veryfast' : 'medium',
        '-crf', String(qualityToCrf(input.quality)),
        '-movflags', '+faststart',
        outputPath
      );
      return args;
    };

    const runFfmpeg = (encoder: 'aac' | 'aac_mf') => new Promise<void>((resolve, reject) => {
      if (input.signal?.aborted) return reject(abortError());
      const proc = spawn(binary, buildArgs(encoder), subtitleDir ? { cwd: subtitleDir } : undefined);
      let progressBuffer = '';
      let stderr = '';
      let settled = false;

      const onAbort = () => {
        if (settled) return;
        killProcessTree(proc.pid);
        settled = true;
        reject(abortError());
      };
      input.signal?.addEventListener('abort', onAbort, { once: true });

      proc.stdout.on('data', (chunk: Buffer) => {
        progressBuffer += chunk.toString();
        const matches = progressBuffer.match(/out_time_ms=(\d+)/g);
        if (matches) {
          const last = Number(matches[matches.length - 1].split('=')[1]);
          const secondsOut = last / 1_000_000;
          input.onProgress(Math.max(0, Math.min(99, (secondsOut / Math.max(duration, 0.1)) * 100)));
        }
      });
      proc.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
      proc.on('error', error => {
        input.signal?.removeEventListener('abort', onAbort);
        if (settled) return;
        settled = true;
        reject(error);
      });
      proc.on('close', code => {
        input.signal?.removeEventListener('abort', onAbort);
        if (settled) return;
        settled = true;
        if (code === 0) resolve();
        else if (input.signal?.aborted) reject(abortError());
        else reject(new Error(stderr.slice(-800) || `ffmpeg exited with code ${code}`));
      });
    });

    try {
      await runFfmpeg(audioEncoder);
    } catch (error) {
      if (isAbortError(error)) throw error;
      if (audioEncoder !== 'aac_mf') throw error;
      // Media Foundation can be unavailable on Windows N builds.
      input.onProgress(0);
      await runFfmpeg('aac');
    }

    input.onProgress(100);
    return outputPath;
  } catch (error) {
    if (isAbortError(error)) {
      await rm(outputPath, { force: true }).catch(() => undefined);
    }
    throw error;
  } finally {
    if (subtitleDir) await rm(subtitleDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
