import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import ffprobePath from 'ffprobe-static';
import { unpackedBinary } from '../util/binary';
import type { MediaInfo, MediaKind, VideoInfo } from '../../shared/types';

const execFileAsync = promisify(execFile);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.tif', '.tiff', '.avif', '.heic', '.heif']);
const IMAGE_CODECS = new Set(['png', 'mjpeg', 'bmp', 'webp', 'gif', 'tiff', 'avif', 'heif']);

function parseRate(rate: string): number {
  if (!rate || rate === '0/0') return 30;
  const [a, b] = rate.split('/').map(Number);
  return b ? a / b : a;
}

export async function probeVideo(pathToFile: string): Promise<VideoInfo> {
  const binary = unpackedBinary((ffprobePath as any).path || (ffprobePath as unknown as string));
  const { stdout } = await execFileAsync(binary, [
    '-v', 'error',
    '-show_streams',
    '-show_format',
    '-of', 'json',
    pathToFile
  ], { maxBuffer: 1024 * 1024 * 20 });

  const data = JSON.parse(stdout);
  const videoStream = data.streams.find((s: any) => s.codec_type === 'video');
  const audioStream = data.streams.find((s: any) => s.codec_type === 'audio');

  if (!videoStream) throw new Error('No video stream found in this file.');

  const size = (await stat(pathToFile)).size;
  return {
    path: pathToFile,
    name: path.basename(pathToFile),
    duration: Number(data.format?.duration || videoStream.duration || 0),
    width: videoStream.width || 0,
    height: videoStream.height || 0,
    fps: parseRate(videoStream.avg_frame_rate || videoStream.r_frame_rate || '30/1'),
    hasAudio: Boolean(audioStream),
    size
  };
}

/** Probe any media that can be used on an extra layer (audio, video or still image). */
export async function probeMedia(pathToFile: string): Promise<MediaInfo> {
  const binary = unpackedBinary((ffprobePath as any).path || (ffprobePath as unknown as string));
  const { stdout } = await execFileAsync(binary, [
    '-v', 'error',
    '-show_streams',
    '-show_format',
    '-of', 'json',
    pathToFile
  ], { maxBuffer: 1024 * 1024 * 20 });

  const data = JSON.parse(stdout);
  // Album art is an attached picture, not a usable video layer source.
  const videoStream = data.streams.find((s: any) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audioStream = data.streams.find((s: any) => s.codec_type === 'audio');

  const ext = path.extname(pathToFile).toLowerCase();
  const codecName = String(videoStream?.codec_name || '').toLowerCase();
  const rawDuration = Number(
    data.format?.duration ||
    videoStream?.duration ||
    audioStream?.duration ||
    videoStream?.tags?.DURATION ||
    0
  );
  // Extension wins; the codec fallback only covers single-frame image files
  // (for example .jfif) and must not turn a silent MJPEG video into a still.
  const isImage = IMAGE_EXTS.has(ext) || Boolean(
    videoStream &&
    !audioStream &&
    IMAGE_CODECS.has(codecName) &&
    (!Number.isFinite(rawDuration) || rawDuration < 1)
  );
  const kind: MediaKind = isImage ? 'image' : videoStream ? 'video' : 'audio';
  let duration = rawDuration;

  if (!videoStream && !audioStream) throw new Error('No audio, video or image stream found in this file.');
  // Still images often report a single-frame duration (or none); give them a usable default length.
  if (kind === 'image' && (!Number.isFinite(duration) || duration < 0.5)) duration = 5;
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('Could not read the duration of this file.');

  return {
    path: pathToFile,
    name: path.basename(pathToFile),
    kind,
    duration,
    hasAudio: Boolean(audioStream),
    hasVideo: Boolean(videoStream)
  };
}
