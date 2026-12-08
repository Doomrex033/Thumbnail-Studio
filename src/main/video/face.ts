import { spawn } from 'node:child_process';
import path from 'node:path';
import { assetRoot } from '../util/assets';
import { ffmpegBinary } from './ffmpeg-util';
import type { FaceBox, FaceSample } from '../../shared/crop';
import type { VideoInfo } from '../../shared/types';

/**
 * YuNet face detection (OpenCV Zoo, MIT) through onnxruntime-node. The model
 * and all computation stay on this PC. Any failure degrades to "no faces" so
 * the editor keeps working with a center crop.
 */

const MODEL_FILE = 'face_detection_yunet_2023mar_int8.onnx';
const INPUT_SIZE = 640;
const SCORE_THRESHOLD = 0.6;
const NMS_THRESHOLD = 0.3;
const SAMPLE_WIDTH = 640;
const SAMPLE_HEIGHT = 360;

export interface FaceDetector {
  detect(rgb: Uint8Array, width: number, height: number): Promise<FaceBox[]>;
  dispose(): void;
}

type OrtModule = typeof import('onnxruntime-node');
type OrtSession = import('onnxruntime-node').InferenceSession;
type OrtTensor = import('onnxruntime-node').Tensor;

function modelPath(): string {
  return path.join(assetRoot(), 'assets', 'models', 'yunet', MODEL_FILE);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function iou(a: FaceBox, b: FaceBox): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  if (inter <= 0) return 0;
  return inter / Math.max(1, a.w * a.h + b.w * b.h - inter);
}

function nms(faces: FaceBox[], threshold: number): FaceBox[] {
  const sorted = [...faces].sort((a, b) => b.score - a.score);
  const kept: FaceBox[] = [];
  for (const face of sorted) {
    if (kept.every(other => iou(face, other) < threshold)) kept.push(face);
  }
  return kept;
}

class YuNetDetector implements FaceDetector {
  constructor(
    private readonly ort: OrtModule,
    private readonly session: OrtSession
  ) {}

  detect(rgb: Uint8Array, width: number, height: number): Promise<FaceBox[]> {
    if (width < 2 || height < 2 || rgb.length < width * height * 3) return Promise.resolve([]);
    const size = INPUT_SIZE;
    const pixels = size * size;
    const input = new Float32Array(3 * pixels);
    // OpenCV's YuNet preprocessing: resize to 640x640 and subtract the mean.
    for (let y = 0; y < size; y += 1) {
      const srcY = Math.min(height - 1, Math.floor((y * height) / size));
      for (let x = 0; x < size; x += 1) {
        const srcX = Math.min(width - 1, Math.floor((x * width) / size));
        const src = (srcY * width + srcX) * 3;
        const dst = y * size + x;
        input[dst] = rgb[src] - 104;
        input[pixels + dst] = rgb[src + 1] - 117;
        input[2 * pixels + dst] = rgb[src + 2] - 123;
      }
    }

    const tensor = new this.ort.Tensor('float32', input, [1, 3, size, size]);
    return Promise.resolve(this.session.run({ input: tensor }))
      .then(results => decodeResults(results as unknown as Record<string, OrtTensor>, width, height))
      .catch(() => []);
  }

  dispose(): void {
    // onnxruntime-node releases native memory when the session is GC'd.
  }
}

function decodeResults(
  results: Record<string, OrtTensor>,
  sourceWidth: number,
  sourceHeight: number
): FaceBox[] {
  const faces: FaceBox[] = [];
  const scaleX = sourceWidth / INPUT_SIZE;
  const scaleY = sourceHeight / INPUT_SIZE;

  for (const stride of [8, 16, 32]) {
    const cls = results[`cls_${stride}`];
    const obj = results[`obj_${stride}`];
    const bbox = results[`bbox_${stride}`];
    const kps = results[`kps_${stride}`];
    if (!cls || !obj || !bbox) continue;
    const cols = Math.floor(INPUT_SIZE / stride);
    const cells = cls.dims.reduce((product, value) => product * value, 1);
    const clsData = cls.data as Float32Array;
    const objData = obj.data as Float32Array;
    const bboxData = bbox.data as Float32Array;
    const kpsData = kps?.data as Float32Array | undefined;

    for (let index = 0; index < cells; index += 1) {
      const clsScore = clsData[index] ?? 0;
      const objScore = objData[index] ?? 0;
      const score = Math.sqrt(Math.max(0, clsScore) * Math.max(0, objScore));
      if (score < SCORE_THRESHOLD) continue;

      const row = Math.floor(index / cols);
      const col = index % cols;
      const base = index * 4;
      const cx = (col + (bboxData[base] ?? 0)) * stride;
      const cy = (row + (bboxData[base + 1] ?? 0)) * stride;
      const w = Math.exp(bboxData[base + 2] ?? 0) * stride;
      const h = Math.exp(bboxData[base + 3] ?? 0) * stride;
      if (!Number.isFinite(w) || !Number.isFinite(h) || w < 2 || h < 2) continue;

      const landmarks: Array<{ x: number; y: number }> = [];
      if (kpsData) {
        for (let point = 0; point < 5; point += 1) {
          landmarks.push({
            x: (col + (kpsData[index * 10 + point * 2] ?? 0)) * stride * scaleX,
            y: (row + (kpsData[index * 10 + point * 2 + 1] ?? 0)) * stride * scaleY
          });
        }
      }

      faces.push({
        x: clamp((cx - w / 2) * scaleX, 0, sourceWidth),
        y: clamp((cy - h / 2) * scaleY, 0, sourceHeight),
        w: Math.min(w * scaleX, sourceWidth),
        h: Math.min(h * scaleY, sourceHeight),
        score,
        landmarks
      });
    }
  }

  return nms(faces, NMS_THRESHOLD);
}

let detectorPromise: Promise<FaceDetector | null> | undefined;
let warned = false;

const NO_FACES: FaceDetector = {
  detect: () => Promise.resolve([]),
  dispose: () => undefined
};

/** Lazily create the singleton detector. Missing model/runtime returns a stub. */
export async function createFaceDetector(): Promise<FaceDetector> {
  detectorPromise ??= (async () => {
    try {
      const ort = await import('onnxruntime-node');
      const session = await ort.InferenceSession.create(modelPath(), {
        intraOpNumThreads: Math.max(1, Math.min(4, (await import('node:os')).cpus().length || 4))
      });
      return new YuNetDetector(ort, session);
    } catch (error) {
      if (!warned) {
        warned = true;
        console.warn('[face] YuNet unavailable, using center crop:', error);
      }
      return null;
    }
  })();
  return (await detectorPromise) ?? NO_FACES;
}

export function disposeFaceDetector(): void {
  detectorPromise = undefined;
}

function sampleRate(duration: number): number {
  // At most ~60 frames over the range, never more than 5 fps.
  const step = Math.max(1, Math.ceil((duration * 5) / 60));
  return 5 / step;
}

function extractRgbFrames(
  videoPath: string,
  start: number,
  duration: number,
  fps: number
): Promise<{ width: number; height: number; frames: Uint8Array[] }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegBinary(), [
      '-v', 'error',
      '-ss', Math.max(0, start).toFixed(3),
      '-t', Math.max(0.2, duration).toFixed(3),
      '-i', videoPath,
      '-vf', `fps=${fps},scale=${SAMPLE_WIDTH}:${SAMPLE_HEIGHT}`,
      '-f', 'rawvideo',
      '-pix_fmt', 'rgb24',
      '-'
    ], { windowsHide: true });

    const frameSize = SAMPLE_WIDTH * SAMPLE_HEIGHT * 3;
    const frames: Uint8Array[] = [];
    let buffer: Buffer = Buffer.alloc(0);
    let stderr = '';

    proc.stdout.on('data', (chunk: Buffer) => {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
      while (buffer.length >= frameSize) {
        frames.push(new Uint8Array(buffer.subarray(0, frameSize)));
        buffer = buffer.subarray(frameSize);
      }
    });
    proc.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    proc.on('error', reject);
    proc.on('close', code => {
      if (code === 0 || frames.length) resolve({ width: SAMPLE_WIDTH, height: SAMPLE_HEIGHT, frames });
      else reject(new Error(stderr.slice(-500) || `ffmpeg exited with code ${code}`));
    });
  });
}

const sampleCache = new Map<string, FaceSample[]>();

/**
 * Sample faces across a short range. Results are cached for the session so
 * previewing and rendering the same candidate does not decode frames twice.
 */
export async function sampleFaces(
  video: VideoInfo,
  start: number,
  end: number
): Promise<FaceSample[]> {
  const from = Math.max(0, start);
  const to = Math.min(video.duration || end, end);
  if (to <= from) return [];
  const key = `${video.path}|${from.toFixed(2)}|${to.toFixed(2)}`;
  const cached = sampleCache.get(key);
  if (cached) return cached;

  try {
    const fps = sampleRate(to - from);
    const { width, height, frames } = await extractRgbFrames(video.path, from, to, fps);
    const detector = await createFaceDetector();
    const samples: FaceSample[] = [];
    for (let index = 0; index < frames.length; index += 1) {
      samples.push({
        time: from + index / fps,
        faces: await detector.detect(frames[index], width, height)
      });
    }
    sampleCache.set(key, samples);
    return samples;
  } catch {
    sampleCache.set(key, []);
    return [];
  }
}

/** Detect faces in one frame (used by the thumbnail candidate scorer). */
export async function detectFacesAt(video: VideoInfo, time: number): Promise<FaceBox[]> {
  try {
    const { width, height, frames } = await extractRgbFrames(video.path, Math.max(0, time), 0.2, 5);
    if (!frames.length) return [];
    const detector = await createFaceDetector();
    return detector.detect(frames[0], width, height);
  } catch {
    return [];
  }
}
