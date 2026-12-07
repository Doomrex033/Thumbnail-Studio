/** Verifies probe/detect/render still work on a video without an audio track. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import { probeVideo } from '../src/main/video/probe';
import { detectTrimRegions } from '../src/main/video/trim';
import { renderVideo } from '../src/main/video/render';
import type { AudioLayer } from '../src/shared/types';

const dir = path.join(os.tmpdir(), 'thumbnail-studio-test');
fs.mkdirSync(dir, { recursive: true });
const source = path.join(dir, 'no-audio.mp4');
const music = path.join(dir, 'music.m4a');

if (!fs.existsSync(source)) {
  execFileSync(ffmpegPath as string, ['-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=4',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-an', source
  ]);
}

if (!fs.existsSync(music)) {
  execFileSync(ffmpegPath as string, ['-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'sine=frequency=660:duration=30',
    '-c:a', 'aac', '-b:a', '128k', music
  ]);
}

async function main() {
  const info = await probeVideo(source);
  console.log('probe:', info.width + 'x' + info.height, 'audio:', info.hasAudio);
  if (info.hasAudio) throw new Error('Expected no audio stream.');

  const regions = await detectTrimRegions(info, 0.5, -35, 150);
  console.log('regions:', regions.length);

  const layers: AudioLayer[] = [{
    id: 'layer-music',
    name: 'Music',
    muted: false,
    volume: 1,
    clips: [{
      id: 'clip-music',
      path: music,
      name: 'music.m4a',
      kind: 'audio',
      hasAudio: true,
      mediaDuration: 30,
      start: 0,
      end: 4,
      offset: 1,
      volume: 1
    }]
  }];

  const rendered = await renderVideo(info, regions, layers, {
    resolution: '720p', quality: 'balanced', fps: 'source', audioBitrate: '192k', outputDir: dir
  }, () => {});
  if (!fs.existsSync(rendered)) throw new Error('Render did not produce a file.');
  const renderedInfo = await probeVideo(rendered);
  if (!renderedInfo.hasAudio) throw new Error('An audio layer should add audio to a silent video.');
  console.log('rendered with audio layer:', renderedInfo.duration.toFixed(2) + 's', 'audio:', renderedInfo.hasAudio);
  console.log('NO AUDIO TEST PASSED');
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
