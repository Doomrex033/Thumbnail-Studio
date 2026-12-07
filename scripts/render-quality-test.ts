/**
 * Render profile tests: every export option the user can pick must actually
 * show up in the rendered file (resolution, frame rate, audio bitrate and
 * quality/bitrate), not just in the UI.
 *
 * Run: npx tsx scripts/render-quality-test.ts
 */
import { execFile } from 'node:child_process';
import { mkdtemp, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';
import ffprobePath from 'ffprobe-static';
import { probeVideo } from '../src/main/video/probe';
import { renderVideo } from '../src/main/video/render';
import { unpackedBinary } from '../src/main/util/binary';
import type { RenderOptions, TrimRegion, VideoInfo } from '../src/shared/types';

const execFileAsync = promisify(execFile);
const ffmpeg = unpackedBinary(ffmpegPath as unknown as string);
const ffprobe = unpackedBinary((ffprobePath as any).path || (ffprobePath as unknown as string));
const sample = path.join(__dirname, '..', 'test-assets', 'features', 'feature-test.mp4');

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function rate(value: string | undefined): number {
  if (!value || value === '0/0') return 0;
  const [a, b] = value.split('/').map(Number);
  return b ? a / b : a;
}

interface RenderProbe {
  width: number;
  height: number;
  sar: string;
  fps: number;
  videoBitrate: number;
  audioBitrate: number;
  sampleRate: number;
  channels: number;
  size: number;
}

async function probeRender(file: string): Promise<RenderProbe> {
  const { stdout } = await execFileAsync(ffprobe, [
    '-v', 'error', '-show_streams', '-show_format', '-of', 'json', file
  ], { maxBuffer: 1024 * 1024 * 10 });
  const data = JSON.parse(stdout);
  const video = data.streams.find((s: any) => s.codec_type === 'video');
  const audio = data.streams.find((s: any) => s.codec_type === 'audio');
  expect(video, `Rendered file has no video stream: ${file}`);
  return {
    width: Number(video.width),
    height: Number(video.height),
    sar: String(video.sample_aspect_ratio || '1:1'),
    fps: rate(video.avg_frame_rate || video.r_frame_rate),
    videoBitrate: Number(video.bit_rate || 0),
    audioBitrate: Number(audio?.bit_rate || 0),
    sampleRate: Number(audio?.sample_rate || 0),
    channels: Number(audio?.channels || 0),
    size: (await stat(file)).size
  };
}

async function main() {
  const source: VideoInfo = await probeVideo(sample);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'thumbstudio-render-profile-'));
  const remove: TrimRegion[] = [
    { start: 2.5, end: source.duration, type: 'manual', reason: 'profile test: keep a short slice' }
  ];
  console.log('SOURCE', JSON.stringify(source));
  console.log('OUTPUT DIR', dir);

  async function render(
    label: string,
    options: Partial<RenderOptions>,
    video = source,
    regions = remove
  ): Promise<{ file: string; probe: RenderProbe }> {
    const outputDir = path.join(dir, label);
    const file = await renderVideo(
      video,
      regions,
      [],
      {
        resolution: '720p',
        quality: 'balanced',
        fps: 'source',
        audioBitrate: '192k',
        outputDir,
        ...options
      },
      () => undefined
    );
    const probe = await probeRender(file);
    console.log(label.padEnd(28), JSON.stringify(probe));
    return { file, probe };
  }

  // 1. Every resolution label must produce exactly that frame size.
  const RES: Array<[RenderOptions['resolution'], number, number]> = [
    ['source', source.width, source.height],
    ['360p', 640, 360],
    ['480p', 854, 480],
    ['720p', 1280, 720],
    ['1080p', 1920, 1080],
    ['1440p', 2560, 1440],
    ['4k', 3840, 2160]
  ];
  for (const [resolution, width, height] of RES) {
    const { probe } = await render(`res-${resolution}`, { resolution, fps: 'source' });
    expect(probe.width === width && probe.height === height,
      `${resolution} was rendered as ${probe.width}x${probe.height}, expected ${width}x${height}.`);
    expect(probe.sar === '1:1', `${resolution} output has non-square pixels (SAR ${probe.sar}).`);
  }

  // 2. Frame-rate choices must be honoured (source is 30 fps).
  for (const [fps, expected] of [['24', 24], ['30', 30], ['60', 60]] as const) {
    const { probe } = await render(`fps-${fps}`, { resolution: '360p', fps });
    expect(Math.abs(probe.fps - expected) < 0.05,
      `Frame rate ${fps} was rendered as ${probe.fps.toFixed(3)} fps.`);
  }
  {
    const { probe } = await render('fps-source', { resolution: '360p', fps: 'source' });
    expect(Math.abs(probe.fps - source.fps) < 0.05,
      `Match source rendered ${probe.fps.toFixed(3)} fps instead of ${source.fps.toFixed(3)} fps.`);
  }
  {
    // "Match source" must keep fractional rates such as 23.976 instead of
    // rounding them to 24.
    const ntscFile = path.join(dir, 'ntsc-source.mp4');
    await execFileAsync(ffmpeg, [
      '-y', '-v', 'error', '-i', sample, '-t', '2.5',
      '-vf', 'fps=24000/1001', '-c:v', 'libx264', '-crf', '20', '-c:a', 'aac', '-b:a', '128k',
      ntscFile
    ]);
    const ntsc = await probeVideo(ntscFile);
    expect(Math.abs(ntsc.fps - 24000 / 1001) < 0.01, `Test source should be 23.976 fps, got ${ntsc.fps}.`);
    const ntscRemove: TrimRegion[] = [
      { start: 2.2, end: ntsc.duration, type: 'manual', reason: 'profile test: short NTSC slice' }
    ];
    const { probe } = await render('fps-source-ntsc', { resolution: '360p', fps: 'source' },
      ntsc, ntscRemove);
    expect(Math.abs(probe.fps - ntsc.fps) < 0.01,
      `Match source rounded 23.976 fps to ${probe.fps.toFixed(3)} fps.`);
    const explicit = await render('fps-24-ntsc', { resolution: '360p', fps: '24' }, ntsc, ntscRemove);
    expect(Math.abs(explicit.probe.fps - 24) < 0.05,
      `24 fps selection on a 23.976 source rendered ${explicit.probe.fps.toFixed(3)} fps.`);
  }

  // 3. Audio bitrate choices must be honoured.
  for (const [audioBitrate, expected] of [['192k', 192_000], ['320k', 320_000]] as const) {
    const { probe } = await render(`audio-${audioBitrate}`, { resolution: '360p', audioBitrate });
    expect(probe.sampleRate === 48_000, `Audio sample rate should stay 48 kHz, got ${probe.sampleRate}.`);
    expect(probe.channels === 2, `Audio should be encoded as stereo, got ${probe.channels} channel(s).`);
    expect(Math.abs(probe.audioBitrate - expected) <= expected * 0.12,
      `Audio bitrate ${audioBitrate} was encoded at ${probe.audioBitrate} bps.`);
  }

  // 4. Quality must change the encoded video bitrate in the expected direction.
  const qualityResults: Array<{ quality: string; bitrate: number; size: number }> = [];
  for (const q of ['high', 'balanced', 'fast'] as const) {
    const { probe } = await render(`quality-${q}`, { resolution: '720p', quality: q });
    qualityResults.push({ quality: q, bitrate: probe.videoBitrate, size: probe.size });
  }
  const high = qualityResults.find(r => r.quality === 'high')!;
  const balanced = qualityResults.find(r => r.quality === 'balanced')!;
  const fast = qualityResults.find(r => r.quality === 'fast')!;
  expect(high.bitrate > balanced.bitrate && balanced.bitrate > fast.bitrate,
    `Quality presets did not change video bitrate: ${JSON.stringify(qualityResults)}.`);
  console.log('QUALITY BITRATES', JSON.stringify(qualityResults));

  console.log('\nRENDER PROFILE TEST PASSED');
}

main().catch(error => {
  console.error('RENDER PROFILE TEST FAILED', error);
  process.exit(1);
});
