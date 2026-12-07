/**
 * Exercises the main-process pipeline against the smoke-test clip.
 * Run after scripts/smoke-test.cjs has generated the sample:
 *   npx tsx scripts/core-test.ts
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import { probeMedia, probeVideo } from '../src/main/video/probe';
import { generateThumbnail } from '../src/main/video/thumbnail';
import { detectTrimRegions } from '../src/main/video/trim';
import { renderVideo } from '../src/main/video/render';
import { keepSegments, totalKept } from '../src/shared/timeline';
import type { AudioLayer } from '../src/shared/types';

async function main() {
  const dir = path.join(os.tmpdir(), 'thumbnail-studio-test');
  const src = path.join(dir, 'sample.mp4');
  const music = path.join(dir, 'music.m4a');
  const cover = path.join(dir, 'cover.png');
  if (!fs.existsSync(src)) throw new Error(`Missing sample video at ${src}. Run node scripts/smoke-test.cjs first.`);

  if (!fs.existsSync(music)) {
    execFileSync(ffmpegPath as string, ['-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'sine=frequency=660:duration=30',
      '-c:a', 'aac', '-b:a', '128k', music
    ]);
  }
  if (!fs.existsSync(cover)) {
    execFileSync(ffmpegPath as string, ['-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=0x16a34a:s=640x360:d=1',
      '-frames:v', '1', cover
    ]);
  }
  const blueVideo = path.join(dir, 'second-blue.mp4');
  if (!fs.existsSync(blueVideo)) {
    execFileSync(ffmpegPath as string, ['-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=0x1d4ed8:s=640x360:d=3',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-t', '3', blueVideo
    ]);
  }
  const musicInfo = await probeMedia(music);
  if (!musicInfo.hasAudio || musicInfo.duration < 10) throw new Error('Expected an audio-only layer source.');
  if (musicInfo.kind !== 'audio') throw new Error('Expected music to be detected as audio.');
  const coverInfo = await probeMedia(cover);
  if (coverInfo.kind !== 'image' || coverInfo.hasAudio) throw new Error('Expected the PNG to be detected as a silent image.');
  const blueInfo = await probeMedia(blueVideo);
  if (blueInfo.kind !== 'video') throw new Error('Expected the generated second clip to be detected as video.');
  console.log('layer media:', musicInfo.name, musicInfo.kind, musicInfo.duration.toFixed(2) + 's', '|', coverInfo.name, coverInfo.kind, coverInfo.duration.toFixed(2) + 's');

  const info = await probeVideo(src);
  console.log('probe:', info.width + 'x' + info.height, info.fps + 'fps', info.duration + 's', 'audio:', info.hasAudio);

  const thumbnail = await generateThumbnail(info, dir);
  console.log('thumbnail:', thumbnail.source, 'confidence', thumbnail.confidence.toFixed(3), 'at', thumbnail.frameTime + 's', thumbnail.path);
  if (!fs.existsSync(thumbnail.path) || fs.statSync(thumbnail.path).size < 10_000) throw new Error('Thumbnail output looks invalid.');

  const regions = await detectTrimRegions(info, 0.5, -35, 150);
  console.log('regions:', regions.length);
  for (const region of regions) {
    console.log(` - ${region.start.toFixed(2)}s -> ${region.end.toFixed(2)}s (${region.type}: ${region.reason})`);
  }
  const hasSilence = regions.some(r => r.type === 'silence' && Math.abs(r.start - 5) < 1.5);
  if (!hasSilence) throw new Error('Expected the silenced 5s-9s section to be detected.');

  const keeps = keepSegments(regions, info.duration);
  if (!keeps.length) throw new Error('Expected at least one kept range.');
  const baseEnd = keeps[keeps.length - 1][1];
  const totalKeep = totalKept(keeps);
  const imageLength = 2;
  const secondLength = Math.min(3, blueInfo.duration);
  const expectedOutput = totalKeep + imageLength + secondLength;
  console.log('keeps:', keeps, 'baseEnd:', baseEnd.toFixed(2), 'expected output:', expectedOutput.toFixed(2) + 's');

  const layers: AudioLayer[] = [{
    id: 'layer-test',
    name: 'Music',
    muted: false,
    volume: 0.5,
    clips: [{
      id: 'clip-test',
      path: music,
      name: 'music.m4a',
      kind: 'audio',
      hasAudio: true,
      mediaDuration: musicInfo.duration,
      start: 0,
      end: 14,
      offset: 2,
      volume: 1
    }]
  }, {
    id: 'layer-image',
    name: 'Full-screen image',
    muted: false,
    volume: 1,
    clips: [{
      id: 'clip-image',
      path: cover,
      name: 'cover.png',
      kind: 'image',
      hasAudio: false,
      mediaDuration: coverInfo.duration,
      start: baseEnd,
      end: baseEnd + imageLength,
      offset: 0,
      volume: 1
    }]
  }, {
    id: 'layer-second',
    name: 'Second video',
    muted: false,
    volume: 1,
    clips: [{
      id: 'clip-second',
      path: blueVideo,
      name: 'second-blue.mp4',
      kind: 'video',
      hasAudio: false,
      mediaDuration: blueInfo.duration,
      start: baseEnd + imageLength,
      end: baseEnd + imageLength + secondLength,
      offset: 0,
      volume: 1
    }]
  }];

  const rendered = await renderVideo(info, regions, layers, {
    resolution: '720p',
    quality: 'balanced',
    fps: 'source',
    audioBitrate: '192k',
    outputDir: dir
  }, () => {});
  const renderedInfo = await probeVideo(rendered);
  console.log('rendered:', renderedInfo.width + 'x' + renderedInfo.height, renderedInfo.duration.toFixed(2) + 's', 'audio:', renderedInfo.hasAudio, rendered);
  if (Math.abs(renderedInfo.duration - expectedOutput) > 0.6) {
    throw new Error(`Rendered duration ${renderedInfo.duration.toFixed(2)}s should match ${expectedOutput.toFixed(2)}s including the full-screen image and second video.`);
  }
  if (!renderedInfo.hasAudio) throw new Error('Rendered output should contain the mixed layer audio.');

  // The green image plays full-screen after the main video ends.
  const imagePixelPath = path.join(dir, 'image-pixel.raw');
  execFileSync(ffmpegPath as string, [
    '-y', '-v', 'error', '-ss', (totalKeep + 1).toFixed(2), '-i', rendered,
    '-frames:v', '1', '-vf', 'crop=8:8:636:356', '-f', 'rawvideo', '-pix_fmt', 'rgb24', imagePixelPath
  ]);
  const imagePixel = fs.readFileSync(imagePixelPath);
  const [imgRed, imgGreen, imgBlue] = [imagePixel[0], imagePixel[1], imagePixel[2]];
  console.log('full-screen image sample:', `${imgRed},${imgGreen},${imgBlue}`);
  if (!(imgGreen > 110 && imgGreen > imgRed + 40 && imgGreen > imgBlue + 40)) {
    throw new Error('The image was not rendered full-screen after the main video.');
  }

  // The second video plays full-screen after the image ends.
  const extensionPixelPath = path.join(dir, 'extension-pixel.raw');
  execFileSync(ffmpegPath as string, [
    '-y', '-v', 'error', '-ss', (totalKeep + imageLength + 1).toFixed(2), '-i', rendered,
    '-frames:v', '1', '-vf', 'crop=8:8:636:356', '-f', 'rawvideo', '-pix_fmt', 'rgb24', extensionPixelPath
  ]);
  const extensionPixel = fs.readFileSync(extensionPixelPath);
  const [extRed, extGreen, extBlue] = [extensionPixel[0], extensionPixel[1], extensionPixel[2]];
  console.log('second video sample:', `${extRed},${extGreen},${extBlue}`);
  if (!(extBlue > 120 && extBlue > extRed + 40 && extBlue > extGreen + 40)) {
    throw new Error('The second video was not rendered full-screen after the main video.');
  }

  // Subtitle burn-in: a caption rendered on a black clip must light up the
  // lower-center of the frame only while its cue is active.
  const captionSource = path.join(dir, 'caption-black.mp4');
  if (!fs.existsSync(captionSource)) {
    execFileSync(ffmpegPath as string, ['-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=black:s=640x360:d=3',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-t', '3', captionSource
    ]);
  }
  const captionInfo = await probeVideo(captionSource);
  const captioned = await renderVideo(captionInfo, [], [], {
    resolution: '360p',
    quality: 'fast',
    fps: 'source',
    audioBitrate: '192k',
    outputDir: dir
  }, () => {}, [
    { id: 'cue-test', start: 0.2, end: 2.6, text: 'WHITE CAPTION TEST' }
  ]);

  const sampleCaption = (seconds: number, name: string) => {
    const rawPath = path.join(dir, name);
    execFileSync(ffmpegPath as string, [
      '-y', '-v', 'error', '-ss', seconds.toFixed(2), '-i', captioned,
      '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', rawPath
    ]);
    const raw = fs.readFileSync(rawPath);
    let max = 0;
    let bright = 0;
    for (let index = 0; index < raw.length; index += 3) {
      const value = Math.max(raw[index], raw[index + 1], raw[index + 2]);
      if (value > max) max = value;
      if (value > 180) bright += 1;
    }
    return { max, bright, pixels: raw.length / 3 };
  };
  const duringCue = sampleCaption(1.2, 'caption-on.raw');
  const afterCue = sampleCaption(2.85, 'caption-off.raw');
  console.log('caption pixels:', { duringCue, afterCue });
  if (!(duringCue.bright > 60 && duringCue.max > 200)) {
    throw new Error('The caption was not burned into the rendered video.');
  }
  if (afterCue.bright > duringCue.bright / 5) {
    throw new Error('Captions should stop appearing when their cue ends.');
  }

  console.log('CORE TEST PASSED');
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
