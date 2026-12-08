import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import { normalizeCues, parseSubtitleText, parseWhisperJson } from '../../shared/subtitles';
import { unpackedBinary } from '../util/binary';
import { assetRoot } from '../util/assets';
import type { SubtitleCue, VideoInfo } from '../../shared/types';

const WHISPER_MODEL = 'ggml-small.en-q5_1.bin';

/** DTW model names understood by whisper.cpp, keyed by GGUF filename. */
const DTW_MODEL_BY_FILE: Record<string, string> = {
  'ggml-small.en-q5_1.bin': 'small.en',
  'ggml-large-v3-turbo-q5_0.bin': 'large-v3-turbo'
};

function whisperDir(): string {
  return path.join(assetRoot(), 'assets', 'whisper');
}

function whisperBinary(): string {
  return path.join(whisperDir(), 'whisper-cli.exe');
}

function whisperModel(): string {
  return path.join(whisperDir(), WHISPER_MODEL);
}

async function assertFile(filePath: string, label: string): Promise<void> {
  try {
    await access(filePath);
  } catch {
    throw new Error(
      `The bundled offline speech ${label} is missing. Reinstall Thumbnail Studio, or import an SRT/VTT file instead.`
    );
  }
}

function extractAudio(videoPath: string, wavPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(unpackedBinary(ffmpegPath as string), [
      '-y', '-v', 'error',
      '-i', videoPath,
      '-vn',
      '-ac', '1',
      '-ar', '16000',
      '-c:a', 'pcm_s16le',
      wavPath
    ]);
    let stderr = '';
    proc.stderr.on('data', chunk => { stderr += chunk.toString(); });
    proc.on('error', reject);
    proc.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error(stderr.slice(-700) || `ffmpeg exited with code ${code}`));
    });
  });
}

function transcribeWithWhisper(
  wavPath: string,
  outputBase: string,
  threads: number,
  onProgress?: (message: string) => void,
  wordTimestamps = true
): Promise<void> {
  const binary = whisperBinary();
  const model = whisperModel();
  const dtwModel = DTW_MODEL_BY_FILE[WHISPER_MODEL];
  const args = [
    '-m', model,
    '-f', wavPath,
    '-l', 'en',
    '-osrt',
    ...(wordTimestamps && dtwModel ? ['-ojf', '-dtw', dtwModel, '-nfa'] : []),
    '-of', outputBase,
    '-t', String(threads),
    '-bs', '5',
    '-bo', '5',
    '-sns',
    '-pp'
  ];
  return new Promise((resolve, reject) => {
    const proc = spawn(binary, args, {
      cwd: whisperDir(),
      windowsHide: true
    });

    let stderr = '';
    let lastPercent = -1;
    proc.stderr.on('data', chunk => {
      const text = chunk.toString();
      stderr = (stderr + text).slice(-64_000);
      const match = /progress\s*=\s*(\d+)%/.exec(text);
      if (match) {
        const percent = Number(match[1]);
        if (percent !== lastPercent && percent % 5 === 0) {
          lastPercent = percent;
          onProgress?.(`Transcribing on this PC… ${percent}%`);
        }
      }
    });
    proc.on('error', reject);
    proc.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error(
        stderr.trim()
          ? `The offline speech engine could not run: ${stderr.trim().slice(-700)}`
          : `The offline speech engine exited with code ${code}.`
      ));
    });
  });
}

/**
 * Transcribe the video's audio with the bundled whisper.cpp model.
 * Returns captions timed against the original (source) video timeline.
 */
export async function generateSubtitles(
  video: VideoInfo,
  onProgress?: (message: string) => void,
  options: { wordTimestamps?: boolean } = {}
): Promise<SubtitleCue[]> {
  if (process.platform !== 'win32') {
    throw new Error('Automatic captions use a bundled Windows speech engine. Import an SRT or VTT file on this platform.');
  }
  if (!video.hasAudio) {
    throw new Error('This video has no audio track, so there is nothing to transcribe. Import an SRT or VTT file instead.');
  }

  await assertFile(whisperBinary(), 'engine');
  await assertFile(whisperModel(), 'model');

  const dir = await mkdtemp(path.join(os.tmpdir(), 'thumbstudio-stt-'));
  try {
    const wavPath = path.join(dir, 'audio.wav');
    const outputBase = path.join(dir, 'captions');
    const wordTimestamps = options.wordTimestamps !== false;

    onProgress?.('Extracting the audio track…');
    await extractAudio(video.path, wavPath);

    const threads = Math.max(1, Math.min(8, os.cpus().length || 4));
    onProgress?.('Loading the offline speech model…');
    await transcribeWithWhisper(wavPath, outputBase, threads, onProgress, wordTimestamps);

    // Prefer DTW word timings from the JSON output, but keep SRT as a fallback
    // so captions still work if a future whisper build changes the JSON shape.
    let cues: SubtitleCue[] = [];
    if (wordTimestamps) {
      try {
        const json = await readFile(`${outputBase}.json`, 'utf8');
        cues = parseWhisperJson(json, video.duration);
      } catch {
        // Treated as "no JSON output" and retried with SRT below.
      }
    }
    if (!cues.length) {
      let srt = '';
      try {
        srt = await readFile(`${outputBase}.srt`, 'utf8');
      } catch {
        // Treated as "no speech found" below.
      }
      cues = normalizeCues(parseSubtitleText(srt), video.duration);
    }

    if (!cues.length) {
      throw new Error('No clear speech was detected in this video. You can import an SRT or VTT file instead.');
    }
    onProgress?.(`Recognized ${cues.length} caption${cues.length === 1 ? '' : 's'}.`);
    return cues;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
