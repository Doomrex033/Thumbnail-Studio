/**
 * Builds a clip that contains the same 5s shot twice and verifies the
 * duplicate detector flags the second copy.
 *
 * Run: npx tsx scripts/duplicate-test.ts
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import { probeVideo } from '../src/main/video/probe';
import { detectTrimRegions } from '../src/main/video/trim';

const dir = path.join(os.tmpdir(), 'thumbnail-studio-test');
fs.mkdirSync(dir, { recursive: true });
const ffmpeg = ffmpegPath as string;
const clip = path.join(dir, 'dup-clip.mp4');
const black = path.join(dir, 'dup-black.mp4');
const source = path.join(dir, 'duplicate.mp4');

if (!fs.existsSync(source)) {
  execFileSync(ffmpeg, ['-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-c:a', 'aac', '-shortest', clip
  ]);
  execFileSync(ffmpeg, ['-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=black:s=1280x720:r=30:d=3',
    '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo',
    '-t', '3', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-c:a', 'aac', black
  ]);
  const list = path.join(dir, 'dup-list.txt');
  fs.writeFileSync(list, `file '${clip.replace(/\\/g, '/')}'\nfile '${black.replace(/\\/g, '/')}'\nfile '${clip.replace(/\\/g, '/')}'\n`);
  execFileSync(ffmpeg, ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', source]);
}

async function main() {
  const info = await probeVideo(source);
  const regions = await detectTrimRegions(info, 0.5, -35, 150);
  console.log('duplicate sample duration', info.duration);
  for (const region of regions) {
    console.log(` - ${region.start.toFixed(2)}s -> ${region.end.toFixed(2)}s (${region.type}: ${region.reason})`);
  }
  const duplicate = regions.find(r => r.reason.includes('Duplicate') && r.start > 5);
  if (!duplicate) throw new Error('Expected the second copy of the shot to be flagged as a duplicate.');
  console.log('DUPLICATE TEST PASSED');
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
