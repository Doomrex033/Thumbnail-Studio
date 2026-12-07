import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';
import {
  audioMixSegments,
  extensionAudioSegments,
  extensionDuration,
  extensionVisualSegments,
  visualMixSegments
} from '../../shared/audio';
import { cuesToAss } from '../../shared/subtitles';
import { keepSegments, totalKept } from '../../shared/timeline';
import { unpackedBinary } from '../util/binary';
import type { AudioLayer, RenderOptions, SubtitleCue, TrimRegion, VideoInfo } from '../../shared/types';

const RES: Record<string, [number, number]> = {
  '360p': [640, 360],
  '480p': [854, 480],
  '720p': [1280, 720],
  '1080p': [1920, 1080],
  '1440p': [2560, 1440],
  '4k': [3840, 2160]
};

function qualityToCrf(quality: RenderOptions['quality']): number {
  return quality === 'high' ? 18 : quality === 'fast' ? 28 : 23;
}

const execFileAsync = promisify(execFile);
let aacMfSupport: Promise<boolean> | undefined;

/**
 * The native AAC encoder cannot reach 320 kbps at 48 kHz: one AAC frame holds
 * at most 6144 bits, and 48 kHz only has ~47 frames per second. Media
 * Foundation's AAC encoder does honour 320 kbps, so use it when this ffmpeg
 * build can actually open it, and fall back to the native encoder otherwise.
 */
function supportsAacMf(binary: string): Promise<boolean> {
  aacMfSupport ??= execFileAsync(binary, [
    '-hide_banner', '-v', 'error',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '0.1',
    '-c:a', 'aac_mf', '-f', 'null', '-'
  ]).then(() => true).catch(() => false);
  return aacMfSupport;
}

export async function renderVideo(
  video: VideoInfo,
  removeRegions: TrimRegion[],
  layers: AudioLayer[],
  options: RenderOptions,
  onProgress: (p: number) => void,
  subtitles: SubtitleCue[] = []
): Promise<string> {
  const binary = unpackedBinary(ffmpegPath as string);
  await mkdir(options.outputDir, { recursive: true });

  const base = path.parse(video.name).name;
  const outputPath = path.join(options.outputDir, `${base}_trimmed_${options.resolution}.mp4`);
  const keeps = keepSegments(removeRegions, video.duration);
  if (!keeps.length) {
    throw new Error('Nothing left to render — every section is set to REMOVE.');
  }
  const totalKeep = totalKept(keeps);
  // Layer media placed after the last kept frame extends the export. The base
  // video is held on its last frame while that media plays.
  const baseEnd = keeps[keeps.length - 1][1];
  const extension = extensionDuration(layers, baseEnd);
  const totalOutput = totalKeep + extension;
  const needsCut = keeps.length > 1 || keeps[0][0] > 0.01 || keeps[0][1] < video.duration - 0.01;

  const [targetW, targetH] = options.resolution === 'source'
    ? [video.width, video.height]
    : RES[options.resolution];
  const isUpscale = options.resolution !== 'source' && targetW * targetH > video.width * video.height;
  const sourceFps = video.fps > 0 ? video.fps : 30;
  const fps = options.fps === 'source' ? sourceFps : Number(options.fps);
  const fpsFilter = Number.isInteger(fps) ? String(fps) : fps.toFixed(6);

  const videoChain: string[] = [];
  if (needsCut) {
    const expr = keeps.map(([s, e]) => `between(t,${s.toFixed(3)},${e.toFixed(3)})`).join('+');
    videoChain.push(`select='${expr}'`, 'setpts=N/FRAME_RATE/TB');
  }
  videoChain.push(`scale=${targetW}:${targetH}:flags=lanczos`);
  // An explicit resolution means square pixels; otherwise 854x480 and similar
  // non-exact 16:9 sizes keep a non-1:1 SAR and are no longer the exact size
  // the user picked. "Source" keeps the original pixel shape.
  if (options.resolution !== 'source') videoChain.push('setsar=1');
  if (isUpscale) videoChain.push('unsharp=5:5:0.6:3:3:0.0');
  videoChain.push(`fps=${fpsFilter}`, 'format=yuv420p');
  // Hold the last kept frame while timed layer media after the main video is
  // composited on top of it.
  if (extension > 0.02) {
    videoChain.push(`tpad=stop_mode=clone:stop_duration=${extension.toFixed(3)}`);
  }

  const filterParts = [`[0:v]${videoChain.join(',')}[v]`];
  const inputArgs: string[] = ['-i', video.path];

  // Each audible slice of an extra layer becomes its own input + filter chain.
  const mixSegments = [
    ...audioMixSegments(layers, keeps),
    ...extensionAudioSegments(layers, baseEnd, totalKeep)
  ];
  for (const segment of mixSegments) inputArgs.push('-i', segment.path);

  // Visual layer clips are composited full-screen on top of the base video.
  // Videos and still images replace the main picture while active, and clips
  // after the main video's end continue on the extended timeline.
  // Still images are decoded once and extended by the loop filter below.
  const visualSegments = [
    ...visualMixSegments(layers, keeps),
    ...extensionVisualSegments(layers, baseEnd, totalKeep)
  ];
  for (const segment of visualSegments) {
    inputArgs.push('-i', segment.path);
  }

  const audioLabels: string[] = [];

  if (video.hasAudio) {
    const audioChain: string[] = [];
    if (needsCut) {
      const expr = keeps.map(([s, e]) => `between(t,${s.toFixed(3)},${e.toFixed(3)})`).join('+');
      audioChain.push(`aselect='${expr}'`, 'asetpts=N/SR/TB');
    }
    audioChain.push('aresample=48000');
    filterParts.push(`[0:a]${audioChain.join(',')}[abase]`);
    audioLabels.push('[abase]');
  }

  mixSegments.forEach((segment, index) => {
    const start = Math.max(0, segment.mediaStart).toFixed(3);
    const end = Math.max(0, segment.mediaStart + segment.duration).toFixed(3);
    const delayMs = Math.max(0, Math.round(segment.outputStart * 1000));
    filterParts.push(
      `[${index + 1}:a]atrim=start=${start}:end=${end},asetpts=PTS-STARTPTS,` +
      `aresample=48000,volume=${segment.gain.toFixed(3)},adelay=${delayMs}|${delayMs}[extra${index}]`
    );
    audioLabels.push(`[extra${index}]`);
  });

  if (audioLabels.length) {
    let mixLabel = audioLabels[0];
    if (audioLabels.length > 1) {
      filterParts.push(
        `${audioLabels.join('')}amix=inputs=${audioLabels.length}:duration=longest:dropout_transition=0:normalize=0[amixed]`
      );
      mixLabel = '[amixed]';
    }
    filterParts.push(`${mixLabel}highpass=f=60,alimiter=limit=0.95,loudnorm=I=-16:TP=-1.5:LRA=11,` +
      `apad=whole_dur=${totalOutput.toFixed(3)},atrim=0:${totalOutput.toFixed(3)},` +
      `aresample=48000[a]`);
  }

  let videoLabel = '[v]';
  const visualInputStart = 1 + mixSegments.length;
  visualSegments.forEach((segment, index) => {
    const inputIndex = visualInputStart + index;
    // A still image is the same frame at every in-point, so start it at 0 and
    // repeat that one decoded frame for the requested duration.
    const mediaIn = segment.kind === 'image' ? 0 : segment.mediaStart;
    const start = Math.max(0, mediaIn).toFixed(3);
    const end = Math.max(0, mediaIn + segment.duration).toFixed(3);
    const delay = Math.max(0, segment.outputStart).toFixed(3);
    const endTime = Math.max(0, segment.outputStart + segment.duration).toFixed(3);
    const visualLabel = `[vis${index}]`;
    const nextLabel = `[v${index}]`;
    const source = segment.kind === 'image'
      ? `loop=loop=-1:size=1:start=0,trim=duration=${segment.duration.toFixed(3)}`
      : `trim=start=${start}:end=${end}`;
    const visualScale = `scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease,` +
      `pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2,setsar=1`;

    filterParts.push(
      `[${inputIndex}:v]${source},setpts=PTS-STARTPTS+${delay}/TB,` +
      `${visualScale},format=yuva420p${visualLabel}`
    );
    filterParts.push(
      `${videoLabel}${visualLabel}overlay=0:0:enable='between(t,${delay},${endTime})':` +
      `eof_action=pass${nextLabel}`
    );
    videoLabel = nextLabel;
  });

  let subtitleDir = '';
  try {
    if (subtitles.length) {
      subtitleDir = await mkdtemp(path.join(os.tmpdir(), 'thumbstudio-subs-'));
      await writeFile(path.join(subtitleDir, 'captions.ass'), cuesToAss(subtitles), 'utf8');
      // Resolving the ASS file relative to the ffmpeg working directory avoids
      // Windows drive-colon escaping problems inside the filter graph.
      filterParts.push(`${videoLabel}ass=filename=captions.ass[subtitled]`);
      videoLabel = '[subtitled]';
    }

    const audioEncoder = audioLabels.length && await supportsAacMf(binary) ? 'aac_mf' : 'aac';
    const buildArgs = (encoder: 'aac' | 'aac_mf'): string[] => {
      const args: string[] = ['-y', '-v', 'error', '-progress', 'pipe:1', ...inputArgs];
      args.push('-filter_complex', filterParts.join(';'), '-map', videoLabel);
      if (audioLabels.length) {
        // Stereo output keeps mono sources from capping the AAC encoder at
        // about 192 kbps, which would ignore a 320 kbps selection.
        args.push('-map', '[a]', '-c:a', encoder, '-b:a', options.audioBitrate, '-ar', '48000', '-ac', '2');
      } else {
        args.push('-an');
      }

      args.push(
        '-t', totalOutput.toFixed(3),
        '-c:v', 'libx264',
        '-preset', options.quality === 'fast' ? 'veryfast' : 'medium',
        '-crf', String(qualityToCrf(options.quality)),
        '-movflags', '+faststart',
        outputPath
      );
      return args;
    };

    const runFfmpeg = (encoder: 'aac' | 'aac_mf') => new Promise<void>((resolve, reject) => {
      const proc = spawn(binary, buildArgs(encoder), subtitleDir ? { cwd: subtitleDir } : undefined);
      let progressBuffer = '';
      let stderr = '';

      proc.stdout.on('data', (chunk: Buffer) => {
        progressBuffer += chunk.toString();
        const matches = progressBuffer.match(/out_time_ms=(\d+)/g);
        if (matches) {
          const last = Number(matches[matches.length - 1].split('=')[1]);
          const secondsOut = last / 1_000_000;
          onProgress(Math.max(0, Math.min(99, (secondsOut / Math.max(totalOutput, 0.1)) * 100)));
        }
      });
      proc.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
      proc.on('error', reject);
      proc.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(stderr.slice(-800) || `ffmpeg exited with code ${code}`));
      });
    });

    try {
      await runFfmpeg(audioEncoder);
    } catch (error) {
      // Media Foundation can be absent (for example Windows N without the
      // media feature pack). Retry with the bundled native AAC encoder so the
      // export still succeeds.
      if (audioEncoder !== 'aac_mf') throw error;
      console.warn('[render] Media Foundation AAC failed, retrying with native AAC:', error);
      onProgress(0);
      await runFfmpeg('aac');
    }

    onProgress(100);
    await writeFile(
      path.join(options.outputDir, 'edit-log.txt'),
      [
        `Source: ${video.path}`,
        `Output: ${outputPath}`,
        `Profile: ${options.resolution === 'source'
          ? `${targetW}x${targetH} (source)`
          : options.resolution} at ${fpsFilter} fps, ` +
          `${options.quality} quality (CRF ${qualityToCrf(options.quality)}), ` +
          `${video.hasAudio || mixSegments.length ? `${options.audioBitrate} AAC, 48 kHz stereo` : 'no audio'}.`,
        `Kept ${keeps.length} segment(s), ${totalKeep.toFixed(1)}s of ${video.duration.toFixed(1)}s.`,
        extension > 0.01
          ? `Extended by ${extension.toFixed(1)}s for layer media after the main video.`
          : 'No layer media after the main video.',
        `Output length: ${totalOutput.toFixed(1)}s.`,
        `Captions: ${subtitles.length ? `${subtitles.length} burned in` : 'none'}.`,
        'Removed regions:',
        removeRegions.length
          ? removeRegions.map(r => `- ${r.start.toFixed(2)}s to ${r.end.toFixed(2)}s (${r.type}: ${r.reason})`).join('\n')
          : '- none',
        'Extra layers:',
        layers.length
          ? layers.map(layer => {
            const clips = layer.clips.length
              ? layer.clips.map(c => `  - ${c.name} [${c.kind}${c.hasAudio ? ' + audio' : ''}] ${c.start.toFixed(2)}s -> ${c.end.toFixed(2)}s (media ${c.offset.toFixed(2)}s, gain ${(c.volume * layer.volume).toFixed(2)})`).join('\n')
              : '  - no clips';
            return `- ${layer.name}${layer.muted ? ' (muted)' : ''} volume ${layer.volume.toFixed(2)}\n${clips}`;
          }).join('\n')
          : '- none'
      ].join('\n'),
      'utf8'
    );

    return outputPath;
  } finally {
    if (subtitleDir) await rm(subtitleDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
