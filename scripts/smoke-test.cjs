/**
 * Local smoke test for the ffmpeg layer: generates a small test clip,
 * probes it, extracts frames, detects silence and renders a trimmed output.
 *
 * Run: node scripts/smoke-test.cjs
 */
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ffmpeg = require('ffmpeg-static');
const ffprobe = require('ffprobe-static').path;
const dir = path.join(os.tmpdir(), 'thumbnail-studio-test');
fs.mkdirSync(dir, { recursive: true });
const src = path.join(dir, 'sample.mp4');

function run(bin, args, opts = {}) {
  return execFileSync(bin, args, { maxBuffer: 1024 * 1024 * 300, ...opts });
}

if (!fs.existsSync(src)) {
  console.log('generating sample video...');
  run(ffmpeg, [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=20',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=20',
    '-af', "volume=enable='between(t,5,9)':volume=0",
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28',
    '-c:a', 'aac', '-shortest', src
  ]);
}

const probe = JSON.parse(
  run(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', src]).toString()
);
const video = probe.streams.find(s => s.codec_type === 'video');
console.log('probe ok:', `${video.width}x${video.height}`, video.avg_frame_rate, 'duration', probe.format.duration);

const rawPath = path.join(dir, 'frames.raw');
run(ffmpeg, [
  '-y', '-v', 'error', '-i', src,
  '-vf', 'fps=1,scale=320:180,format=rgb24',
  '-frames:v', '400', '-f', 'rawvideo', '-pix_fmt', 'rgb24', rawPath
]);
const raw = fs.readFileSync(rawPath);
console.log('raw frames:', raw.length / (320 * 180 * 3), 'bytes/frame', 320 * 180 * 3);

const silenceRun = spawnSync(
  ffmpeg,
  ['-v', 'info', '-i', src, '-af', 'silencedetect=noise=-35dB:d=0.5', '-f', 'null', '-'],
  { maxBuffer: 1024 * 1024 * 20 }
);
const silence = (silenceRun.stderr || '').toString();
const silenceLines = silence.split(/\r?\n/).filter(line => /silence_(start|end)/.test(line));
console.log('silence:', silenceLines.join(' | ') || 'none');
if (!silenceLines.length) throw new Error('Expected the muted 5s-9s section to be detected as silence.');

const out = path.join(dir, 'out.mp4');
run(ffmpeg, [
  '-y', '-v', 'error', '-i', src,
  '-filter_complex',
  "[0:v]select='between(t,0,5)+between(t,9,20)',setpts=N/FRAME_RATE/TB,scale=1280:720:flags=lanczos,fps=30,format=yuv420p[v];" +
    "[0:a]aselect='between(t,0,5)+between(t,9,20)',asetpts=N/SR/TB,highpass=f=60,alimiter=limit=0.95,loudnorm=I=-16:TP=-1.5:LRA=11[a]",
  '-map', '[v]', '-map', '[a]',
  '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
  '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out
]);
console.log('render ok:', fs.statSync(out).size, 'bytes');
console.log('SMOKE TEST PASSED');
