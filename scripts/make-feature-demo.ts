/**
 * Builds a complete feature-test package for the new 0.4.0 features:
 * - feature-test.mp4: narrated 16:9 source with two silent/static gaps and a
 *   pasted duplicate, so auto-trim and duplicate detection both fire.
 * - feature-layer-video.mp4 / feature-layer-image.png: full-screen media that
 *   can be dropped after the main video to test sequential layer playback.
 * - feature-test-manual.srt: source-timed captions that exercise auto-sync
 *   across cuts (including a caption that spans a cut and gets split).
 * - feature-test-auto-captions.srt: the same audio transcribed by the bundled
 *   offline Whisper engine, proving local caption generation works here.
 * - feature-test-edited.mp4: the expected finished cut, rendered with captions
 *   and full-screen layer media through the real render pipeline.
 *
 * Run: npm run make:feature-demo
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import ffprobePath from 'ffprobe-static';
import { probeMedia, probeVideo } from '../src/main/video/probe';
import { detectTrimRegions } from '../src/main/video/trim';
import { renderVideo } from '../src/main/video/render';
import { generateSubtitles } from '../src/main/video/subtitles';
import { cuesToSrt, mapCuesToOutput, parseSubtitleText } from '../src/shared/subtitles';
import { keepSegments } from '../src/shared/timeline';
import type { AudioLayer, SubtitleCue, TrimRegion } from '../src/shared/types';

const root = path.join(__dirname, '..');
const outDir = path.join(root, 'test-assets', 'features');
const tmpDir = path.join(outDir, '.tmp');
const font = "fontfile='C\\\\:/Windows/Fonts/arial.ttf'";
const ffmpeg = ffmpegPath as unknown as string;
const ffprobe = (ffprobePath as any).path || (ffprobePath as unknown as string);

fs.mkdirSync(outDir, { recursive: true });
fs.rmSync(tmpDir, { recursive: true, force: true });
fs.mkdirSync(tmpDir, { recursive: true });

function ffmpegRun(args: string[]) {
  try {
    execFileSync(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (error: any) {
    if (error?.stderr) console.error(error.stderr.toString());
    throw error;
  }
}

function probeDuration(file: string): number {
  const value = execFileSync(ffprobe, [
    '-v', 'error', '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1', file
  ]).toString().trim();
  return Number(value);
}

function makeSpeech(name: string, text: string): string {
  const wav = path.join(tmpDir, name);
  const textFile = path.join(tmpDir, `${name}.txt`);
  const script = path.join(tmpDir, 'tts.ps1');
  fs.writeFileSync(textFile, text, 'utf8');
  fs.writeFileSync(script, [
    'Add-Type -AssemblyName System.Speech',
    '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
    '$s.Rate = -1',
    '$s.Volume = 100',
    `$s.SetOutputToWaveFile(${JSON.stringify(wav)})`,
    `$s.Speak([IO.File]::ReadAllText(${JSON.stringify(textFile)}))`,
    '$s.Dispose()'
  ].join('\r\n'), 'utf8');
  execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  // A bed of quiet room tone keeps the silence detector from cutting the natural
  // pauses between spoken sentences, while leaving the deliberate silent gaps
  // completely silent. The level stays well above the -35 dB detection floor.
  const mixed = path.join(tmpDir, `${name}-roomtone.wav`);
  const noiseDuration = probeDuration(wav) + 1.5;
  ffmpegRun([
    '-y', '-v', 'error',
    '-i', wav,
    '-f', 'lavfi', '-i', `anoisesrc=color=pink:amplitude=0.1:sample_rate=48000:d=${noiseDuration.toFixed(3)}`,
    '-filter_complex', '[0:a]volume=1.0[speech];[1:a]volume=1.0[room];[speech][room]amix=inputs=2:duration=longest:normalize=0[mixed]',
    '-map', '[mixed]', '-ar', '48000', '-ac', '2', mixed
  ]);
  return mixed;
}

interface SceneOptions {
  name: string;
  color: string;
  title: string;
  detail: string;
  duration: number;
  speech?: string;
  accent: string;
  moving?: boolean;
}

function makeScene(options: SceneOptions): string {
  const output = path.join(tmpDir, options.name);
  let duration = options.duration;
  let speechWav = '';
  if (options.speech) {
    speechWav = makeSpeech(`${options.name}.wav`, options.speech);
    duration = Math.max(duration, probeDuration(speechWav) + 0.6);
  }
  // Keep every scene on a whole-second boundary. The duplicate detector samples
  // at 1 fps, so an integer boundary makes the pasted copy line up frame for
  // frame with the original clip.
  duration = Math.ceil(duration);

  const textFilters = [
    `drawbox=x=0:y=0:w=1280:h=8:color=${options.accent}@0.9:t=fill`,
    `drawtext=${font}:text='${options.title}':fontsize=62:fontcolor=white:x=(w-text_w)/2:y=90:box=1:boxcolor=black@0.45:boxborderw=18`,
    `drawtext=${font}:text='${options.detail}':fontsize=30:fontcolor=white@0.86:x=(w-text_w)/2:y=190`
  ];
  if (!options.moving) {
    textFilters.push(`drawtext=${font}:text='STATIC / SILENT':fontsize=26:fontcolor=white@0.55:x=(w-text_w)/2:y=600`);
  }

  const args = [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=${options.color}:s=1280x720:r=30:d=${duration}`
  ];
  const hasBox = Boolean(options.moving);
  if (hasBox) {
    args.push('-f', 'lavfi', '-i', `color=c=${options.accent}:s=180x180:r=30:d=${duration}`);
  }
  if (speechWav) {
    args.push('-i', speechWav);
  } else {
    args.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
  }

  const audioIndex = hasBox ? 2 : 1;
  const filter = hasBox
    ? `[0:v][1:v]overlay=x='mod(t*210,1460)-180':y=360:shortest=1[base];[base]${textFilters.join(',')}[v]`
    : `[0:v]${textFilters.join(',')}[v]`;

  args.push(
    '-filter_complex', filter,
    '-map', '[v]', '-map', `${audioIndex}:a`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', '30',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
    '-t', String(duration), output
  );
  ffmpegRun(args);
  return output;
}

function makeLayerVideo(): string {
  const output = path.join(outDir, 'feature-layer-video.mp4');
  const speech = makeSpeech('layer-voice.wav', 'This full screen video layer plays after the main video ends.');
  const duration = Math.max(5, probeDuration(speech) + 0.7);
  ffmpegRun([
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=0x0E7490:s=1280x720:r=30:d=${duration}`,
    '-i', speech,
    '-vf', [
      `drawbox=x=0:y=0:w=1280:h=8:color=0x22D3EE@0.9:t=fill`,
      `drawtext=${font}:text='LAYER VIDEO':fontsize=72:fontcolor=white:x=(w-text_w)/2:y=120:box=1:boxcolor=black@0.45:boxborderw=18`,
      `drawtext=${font}:text='full-screen · sequential':fontsize=32:fontcolor=white@0.85:x=(w-text_w)/2:y=230`,
      `drawbox=x='mod(t*260,1460)-180':y=390:w=180:h=180:color=0x22D3EE@0.85:t=fill`
    ].join(','),
    '-af', 'apad',
    '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', '30',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
    '-t', String(duration), output
  ]);
  return output;
}

function makeLayerImage(): string {
  const output = path.join(outDir, 'feature-layer-image.png');
  ffmpegRun([
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=0x7C2D12:s=1280x720:d=1',
    '-vf', [
      `drawbox=x=0:y=0:w=1280:h=8:color=0xFB923C@0.9:t=fill`,
      `drawtext=${font}:text='IMAGE LAYER':fontsize=76:fontcolor=white:x=(w-text_w)/2:y=140:box=1:boxcolor=black@0.45:boxborderw=18`,
      `drawtext=${font}:text='full-screen still after the video layer':fontsize=32:fontcolor=white@0.85:x=(w-text_w)/2:y=250`,
      `drawbox=x=300:y=360:w=680:h=220:color=0xFB923C@0.5:t=fill`,
      `drawbox=x=340:y=400:w=600:h=140:color=0x111827@0.85:t=fill`,
      `drawtext=${font}:text='SEQUENTIAL IMAGE':fontsize=40:fontcolor=0xFDBA74:x=(w-text_w)/2:y=455`
    ].join(','),
    '-frames:v', '1', output
  ]);
  return output;
}

function makeAudioLayer(): string {
  const output = path.join(outDir, 'feature-layer-audio.m4a');
  ffmpegRun([
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'sine=frequency=196:sample_rate=48000:duration=40',
    '-af', 'volume=0.16', '-c:a', 'aac', '-b:a', '128k', output
  ]);
  return output;
}

async function main() {
  console.log('Generating narration and scene segments...');
  const intro = makeScene({
    name: 'scene-intro.mp4',
    color: '0x9F1239',
    title: 'INTRO SCENE',
    detail: 'kept · tests normal playback',
    duration: 6.4,
    speech: 'Welcome to Thumbnail Studio. This is the feature test video. This red intro scene is kept in the final edit.',
    accent: '0xF43F5E',
    moving: true
  });
  const cutOne = makeScene({
    name: 'scene-gap-one.mp4',
    color: '0x111827',
    title: 'SILENT GAP ONE',
    detail: 'auto-detected cut · 5 seconds',
    duration: 5,
    accent: '0x64748B',
    moving: false
  });
  const middle = makeScene({
    name: 'scene-middle.mp4',
    color: '0x1E3A8A',
    title: 'MIDDLE SCENE',
    detail: 'kept · auto-sync captions',
    duration: 6.8,
    speech: 'This blue middle scene is kept. The silent gap you just skipped was detected automatically.',
    accent: '0x60A5FA',
    moving: true
  });
  const bridge = makeScene({
    name: 'scene-bridge.mp4',
    color: '0x5B21B6',
    title: 'BACK TO THE EDIT',
    detail: 'kept · after the duplicate',
    duration: 3,
    speech: 'Back to the kept edit. The pasted duplicate was removed automatically.',
    accent: '0xA78BFA',
    moving: true
  });
  const cutTwo = makeScene({
    name: 'scene-gap-two.mp4',
    color: '0x111827',
    title: 'SILENT GAP TWO',
    detail: 'auto-detected cut · 5 seconds',
    duration: 5,
    accent: '0x64748B',
    moving: false
  });
  const ending = makeScene({
    name: 'scene-ending.mp4',
    color: '0x065F46',
    title: 'ENDING SCENE',
    detail: 'kept · captions in export',
    duration: 6.8,
    speech: 'This ending scene is also kept. Subtitles can be generated offline or imported from a subtitle file.',
    accent: '0x34D399',
    moving: true
  });

  const introInfo = await probeVideo(intro);
  const middleInfo = await probeVideo(middle);
  const bridgeInfo = await probeVideo(bridge);
  const endingInfo = await probeVideo(ending);
  const GAP = 5;
  const introEnd = introInfo.duration;
  const cutOneStart = introEnd;
  const cutOneEnd = cutOneStart + GAP;
  const middleStart = cutOneEnd;
  const middleEnd = middleStart + middleInfo.duration;
  const duplicateStart = middleEnd;
  const duplicateEnd = duplicateStart + introInfo.duration;
  const bridgeStart = duplicateEnd;
  const bridgeEnd = bridgeStart + bridgeInfo.duration;
  const cutTwoStart = bridgeEnd;
  const cutTwoEnd = cutTwoStart + GAP;
  const endingStart = cutTwoEnd;
  const endingEnd = endingStart + endingInfo.duration;
  const segments = [
    { file: intro, start: 0, end: introEnd, kind: 'intro' },
    { file: cutOne, start: cutOneStart, end: cutOneEnd, kind: 'cut' },
    { file: middle, start: middleStart, end: middleEnd, kind: 'middle' },
    { file: intro, start: duplicateStart, end: duplicateEnd, kind: 'duplicate' },
    { file: bridge, start: bridgeStart, end: bridgeEnd, kind: 'bridge' },
    { file: cutTwo, start: cutTwoStart, end: cutTwoEnd, kind: 'cut' },
    { file: ending, start: endingStart, end: endingEnd, kind: 'ending' }
  ];

  const concatList = path.join(tmpDir, 'concat.txt');
  fs.writeFileSync(concatList, segments.map(s => `file '${s.file.replace(/\\/g, '/')}'`).join('\n'), 'utf8');
  const mainVideo = path.join(outDir, 'feature-test.mp4');
  console.log('Concatenating feature-test.mp4...');
  ffmpegRun([
    '-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', concatList,
    '-c', 'copy', '-movflags', '+faststart', mainVideo
  ]);

  console.log('Generating layer media...');
  const layerVideo = makeLayerVideo();
  const layerImage = makeLayerImage();
  const layerAudio = makeAudioLayer();

  const info = await probeVideo(mainVideo);
  const cutOneRange = { start: cutOneStart, end: cutOneEnd };
  const middleRange = { start: middleStart, end: middleEnd };
  const duplicateRange = { start: duplicateStart, end: duplicateEnd };
  const bridgeRange = { start: bridgeStart, end: bridgeEnd };
  const cutTwoRange = { start: cutTwoStart, end: cutTwoEnd };
  const endingRange = { start: endingStart, end: endingEnd };

  const manualCues: SubtitleCue[] = [
    { id: 'manual-1', start: 0.5, end: introEnd - 0.4, text: 'Manual caption one: the intro plays as expected.' },
    { id: 'manual-2', start: cutOneRange.start + 0.5, end: cutOneRange.end - 0.5, text: 'This manual caption is inside the first silent gap and should disappear.' },
    { id: 'manual-3', start: cutOneRange.start - 0.5, end: cutOneRange.end + 1.0, text: 'This manual caption spans the cut and should reappear after it.' },
    { id: 'manual-4', start: cutOneRange.end + 1.5, end: middleRange.end - 0.5, text: 'The middle scene caption stays in sync after automatic cuts.' },
    { id: 'manual-5', start: duplicateRange.start + 0.6, end: duplicateRange.start + 3.2, text: 'This caption is inside duplicate footage and should disappear.' },
    { id: 'manual-6', start: bridgeRange.start + 0.5, end: bridgeRange.end - 0.5, text: 'Back in the kept edit, the timeline continues after the duplicate.' },
    { id: 'manual-7', start: cutTwoRange.start + 0.5, end: cutTwoRange.end - 0.5, text: 'This caption is inside the second silent gap and should disappear.' },
    { id: 'manual-8', start: endingRange.start + 0.5, end: endingRange.end - 0.4, text: 'The ending caption follows the edited output timeline.' }
  ];
  const manualSrt = cuesToSrt(manualCues);
  const manualPath = path.join(outDir, 'feature-test-manual.srt');
  fs.writeFileSync(manualPath, manualSrt, 'utf8');

  console.log('Checking auto-detection...');
  const detected = await detectTrimRegions(info, 0.5, -35, 150, 6);
  for (const region of detected) {
    console.log(`  cut ${region.start.toFixed(2)}s -> ${region.end.toFixed(2)}s (${region.type}: ${region.reason})`);
  }

  console.log('Transcribing with the bundled offline Whisper engine...');
  let autoCaptionPath = '';
  try {
    const autoCues = await generateSubtitles(info, message => console.log(`  ${message}`));
    autoCaptionPath = path.join(outDir, 'feature-test-auto-captions.srt');
    fs.writeFileSync(autoCaptionPath, cuesToSrt(autoCues), 'utf8');
    console.log(`  generated ${autoCues.length} captions`);
  } catch (error: any) {
    console.warn(`  auto-caption check skipped: ${error?.message || error}`);
  }

  console.log('Rendering the expected edited result...');
  const removeRegions: TrimRegion[] = [
    { start: cutOneRange.start, end: cutOneRange.end, type: 'silence', reason: 'Silent gap one' },
    { start: duplicateRange.start, end: duplicateRange.end, type: 'repeat', reason: 'Duplicate intro footage' },
    { start: cutTwoRange.start, end: cutTwoRange.end, type: 'silence', reason: 'Silent gap two' }
  ];
  const keeps = keepSegments(removeRegions, info.duration);
  const mapped = mapCuesToOutput(parseSubtitleText(manualSrt), keeps);

  const layerVideoInfo = await probeMedia(layerVideo);
  const layerImageInfo = await probeMedia(layerImage);
  const layerAudioInfo = await probeMedia(layerAudio);
  const baseEnd = keeps[keeps.length - 1][1];
  const videoLayer: AudioLayer = {
    id: 'feature-layer-video', name: 'Feature layer video', muted: false, volume: 1,
    clips: [{
      id: 'feature-video-clip', path: layerVideo, name: layerVideoInfo.name, kind: 'video',
      hasAudio: layerVideoInfo.hasAudio, mediaDuration: layerVideoInfo.duration,
      start: baseEnd, end: baseEnd + layerVideoInfo.duration, offset: 0, volume: 1
    }]
  };
  const imageLayer: AudioLayer = {
    id: 'feature-layer-image', name: 'Feature layer image', muted: false, volume: 1,
    clips: [{
      id: 'feature-image-clip', path: layerImage, name: layerImageInfo.name, kind: 'image',
      hasAudio: false, mediaDuration: layerImageInfo.duration,
      start: baseEnd + layerVideoInfo.duration, end: baseEnd + layerVideoInfo.duration + 5,
      offset: 0, volume: 1
    }]
  };
  const audioLayer: AudioLayer = {
    id: 'feature-layer-audio', name: 'Feature layer audio', muted: false, volume: 1,
    clips: [{
      id: 'feature-audio-clip', path: layerAudio, name: layerAudioInfo.name, kind: 'audio',
      hasAudio: true, mediaDuration: layerAudioInfo.duration,
      start: 0, end: Math.min(info.duration, layerAudioInfo.duration), offset: 0, volume: 0.4
    }]
  };

  const rendered = await renderVideo(info, removeRegions, [videoLayer, imageLayer, audioLayer], {
    resolution: '720p', quality: 'balanced', fps: 'source', audioBitrate: '192k', outputDir: outDir
  }, progress => {
    if (progress === 100 || progress === 0) console.log(`  render ${progress}%`);
  }, mapped);
  const edited = path.join(outDir, 'feature-test-edited.mp4');
  fs.renameSync(rendered, edited);

  const readme = `# Feature test package

Generated by \`npm run make:feature-demo\`. Everything is local, offline and safe to delete.

## Files

- **feature-test.mp4** — 16:9 narrated source to open in Thumbnail Studio.
- **feature-layer-video.mp4** — full-screen continuation video with its own audio.
- **feature-layer-image.png** — full-screen still image for the next layer.
- **feature-layer-audio.m4a** — quiet audio layer for mix testing.
- **feature-test-manual.srt** — source-timed captions with cues inside cuts, spanning a cut, and in kept scenes.
- **feature-test-auto-captions.srt** — captions produced by the bundled offline Whisper engine while building this package (if available).
- **feature-test-edited.mp4** — expected result rendered by the real pipeline: three cuts removed, manual captions burned in, full-screen video then image after the ending.
- **edit-log.txt** — the render report for that expected result (segment count, cuts, burned-in captions, layer placement).

## Built-in test moments

| Time | What is there | Feature it tests |
| --- | --- | --- |
| ${introRange()} | Red moving "INTRO SCENE" + narration | normal playback, thumbnail, local captions |
| ${cutOneRange.start.toFixed(1)}–${cutOneRange.end.toFixed(1)}s | Static "SILENT GAP ONE", no audio | auto cut + **▶ Play** on a removed part |
| ${middleRange.start.toFixed(1)}–${middleRange.end.toFixed(1)}s | Blue moving "MIDDLE SCENE" + narration | kept footage after a cut |
| ${duplicateRange.start.toFixed(1)}–${duplicateRange.end.toFixed(1)}s | Exact repeat of the intro | duplicate detection + removed-part playback |
| ${bridgeRange.start.toFixed(1)}–${bridgeRange.end.toFixed(1)}s | Purple moving "BACK TO THE EDIT" + narration | kept footage resumes after the duplicate |
| ${cutTwoRange.start.toFixed(1)}–${cutTwoRange.end.toFixed(1)}s | Static "SILENT GAP TWO", no audio | second removed part |
| ${endingRange.start.toFixed(1)}–${endingRange.end.toFixed(1)}s | Green moving "ENDING SCENE" + narration | captions in the export |

## Walkthrough

1. Open **feature-test.mp4** and let auto-detect finish. Expect the two silent gaps and the pasted intro duplicate under **Detected cuts / Removed parts**.
2. Click **▶ Play** on each detected cut. The badge should say **Removed part preview**, the footage should play, and the cut should stay removed afterwards.
3. Click **Generate captions**. The bundled offline Whisper engine should return accurate timed cues over the preview.
4. Drag **feature-test-manual.srt** onto the Subtitles panel. The *after cuts* count should drop, and the caption at the first silent gap should vanish while the spanning caption reappears after the cut.
5. Under **+ Add layer**, drop **feature-layer-video.mp4** and **feature-layer-image.png**. They should auto-place after the ending and take over the full preview frame in sequence. Drop **feature-layer-audio.m4a** on a third layer for mix testing.
6. Press **Render & save**. The edited preview should start playing automatically and keep looping (cuts, captions and full-screen layers) until rendering finishes.
7. Compare the result with **feature-test-edited.mp4**.

## Detection note

The app adds a small amount of padding around auto-detected cuts, so the exact cut boundaries can differ slightly from the scene boundaries above. That is expected.
`;
  // Local helper used only inside the README template.
  function introRange() {
    return `0.0–${introEnd.toFixed(1)}s`;
  }
  fs.writeFileSync(path.join(outDir, 'README.md'), readme, 'utf8');

  fs.rmSync(tmpDir, { recursive: true, force: true });
  for (const file of [mainVideo, edited, layerVideo, layerImage, layerAudio, manualPath, autoCaptionPath].filter(Boolean)) {
    const size = fs.statSync(file).size;
    console.log(`${path.basename(file)}: ${(size / 1024 / 1024).toFixed(2)} MB`);
  }
  console.log('FEATURE DEMO READY');
}

main().catch(error => {
  console.error('FEATURE DEMO FAILED', error);
  process.exit(1);
});
