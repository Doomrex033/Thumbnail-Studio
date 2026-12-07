/**
 * Drives a running packaged app over the Chrome DevTools Protocol so the
 * real asar-bundled ffmpeg/canvas paths are exercised.
 *
 * Usage:
 *   1. Start "Thumbnail Studio.exe --remote-debugging-port=9223"
 *   2. node scripts/cdp-e2e.cjs 9223
 */
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

const port = Number(process.argv[2] || 9223);
const dir = path.join(os.tmpdir(), 'thumbnail-studio-test');
const sample = path.join(dir, 'sample.mp4');
const feature = path.join(__dirname, '..', 'test-assets', 'features', 'feature-test.mp4');

function getTargets() {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/json/list' }, response => {
      let body = '';
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (error) {
          reject(error);
        }
      });
    }).on('error', reject);
  });
}

async function main() {
  const targets = await getTargets();
  const page = targets.find(target => target.type === 'page' && target.url.includes('index.html')) || targets.find(t => t.type === 'page');
  if (!page) throw new Error('No page target found. Is the app running with --remote-debugging-port?');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });

  let id = 0;
  const pending = new Map();
  ws.on('message', raw => {
    const message = JSON.parse(raw.toString());
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  });

  function send(method, params) {
    const requestId = ++id;
    ws.send(JSON.stringify({ id: requestId, method, params }));
    return new Promise(resolve => pending.set(requestId, resolve));
  }

  // The DevTools port opens before the renderer finishes loading. Evaluating
  // too early can hit a destroyed execution context and return no value.
  for (let attempt = 0; attempt < 100; attempt++) {
    const ready = await send('Runtime.evaluate', {
      expression: `document.readyState === 'complete' && typeof window.studio === 'object'`,
      returnByValue: true
    });
    if (ready.result?.result?.value === true) break;
    if (attempt === 99) throw new Error('Renderer did not finish loading.');
    await new Promise(resolve => setTimeout(resolve, 200));
  }

  const expression = `(async () => {
    const sample = ${JSON.stringify(sample)};
    const outDir = ${JSON.stringify(dir)};
    const settings = await window.studio.getSettings();
    const info = await window.studio.probe(sample);
    const thumbnail = await window.studio.generateThumbnail(sample, outDir);
    const manualThumb = await window.studio.useManualThumbnail(sample, thumbnail.path, outDir);
    const translated = await window.studio.translateSubtitles(
      [{ id: 'cue-e2e', start: 1, end: 3, text: 'Welcome to Thumbnail Studio.' }],
      'en',
      'hi'
    );
    const regions = await window.studio.detectTrim(sample);
    const coverInfo = await window.studio.probeMedia(thumbnail.path);
    const layers = [{
      id: 'layer-e2e',
      name: 'E2E video',
      muted: false,
      volume: 0.4,
      clips: [{
        id: 'clip-e2e',
        path: sample,
        name: 'sample.mp4',
        kind: 'video',
        hasAudio: true,
        mediaDuration: info.duration,
        start: 0,
        end: 6,
        offset: 1,
        volume: 1
      }]
    }, {
      id: 'layer-image',
      name: 'E2E image',
      muted: false,
      volume: 1,
      clips: [{
        id: 'clip-image',
        path: thumbnail.path,
        name: 'thumbnail.jpg',
        kind: coverInfo.kind,
        hasAudio: coverInfo.hasAudio,
        mediaDuration: coverInfo.duration,
        start: 1,
        end: 5,
        offset: 0,
        volume: 1
      }]
    }];
    const rendered = await window.studio.render(sample, regions, layers, {
      resolution: '480p', quality: 'fast', fps: '24', audioBitrate: '320k', outputDir: outDir
    });
    const renderedInfo = await window.studio.probe(rendered);
    const feature = ${JSON.stringify(feature)};
    const featureCaptions = ${fs.existsSync(feature) ? 'true' : 'false'}
      ? await window.studio.generateSubtitles(feature)
      : [];

    const video = document.createElement('video');
    video.src = window.studio.mediaUrl(sample);
    video.muted = true;
    video.playsInline = true;
    video.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;';
    document.body.appendChild(video);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('metadata timeout')), 10000);
      video.addEventListener('loadedmetadata', () => { clearTimeout(timer); resolve(); }, { once: true });
      video.addEventListener('error', () => { clearTimeout(timer); reject(new Error('video error')); }, { once: true });
    });
    await video.play();
    await new Promise(resolve => setTimeout(resolve, 2500));
    const player = { duration: video.duration, currentTime: video.currentTime, paused: video.paused };
    video.remove();

    return {
      settings,
      info: { width: info.width, height: info.height, duration: info.duration },
      thumbnail,
      manualThumb,
      translated,
      regions: regions.map(r => ({ start: r.start, end: r.end, type: r.type })),
      rendered,
      renderedInfo: {
        width: renderedInfo.width,
        height: renderedInfo.height,
        fps: renderedInfo.fps,
        hasAudio: renderedInfo.hasAudio
      },
      renderedAudio: renderedInfo.hasAudio,
      featureCaptions: featureCaptions.map(cue => cue.text),
      player
    };
  })()`;

  const response = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    timeout: 300000
  });

  ws.close();

  if (response.error) {
    console.error('PACKAGED E2E FAILED', JSON.stringify(response.error, null, 2));
    process.exit(1);
  }

  if (response.result?.exceptionDetails) {
    console.error('PACKAGED E2E FAILED', JSON.stringify(response.result.exceptionDetails, null, 2));
    process.exit(1);
  }

  const value = response.result?.result?.value;
  console.log('PACKAGED E2E RESULT', JSON.stringify(value, null, 2));
  if (!value?.rendered) {
    console.error('PACKAGED E2E FAILED: no rendered output');
    process.exit(1);
  }
  if (!value.renderedAudio) {
    console.error('PACKAGED E2E FAILED: rendered output lost audio from the extra layer');
    process.exit(1);
  }
  if (value.renderedInfo?.width !== 854 || value.renderedInfo?.height !== 480 ||
      Math.abs(Number(value.renderedInfo?.fps) - 24) > 0.05) {
    console.error('PACKAGED E2E FAILED: the chosen 480p / 24 fps export profile was not applied.',
      JSON.stringify(value.renderedInfo));
    process.exit(1);
  }
  {
    const { execFileSync } = require('node:child_process');
    const ffprobe = require('ffprobe-static').path;
    const probe = JSON.parse(execFileSync(ffprobe, [
      '-v', 'error', '-show_entries', 'stream=codec_type,sample_rate,channels,bit_rate', '-of', 'json',
      value.rendered
    ]).toString());
    const audio = probe.streams.find(stream => stream.codec_type === 'audio');
    if (!audio || Number(audio.sample_rate) !== 48_000 || Number(audio.channels) !== 2 ||
        Math.abs(Number(audio.bit_rate) - 320_000) > 320_000 * 0.1) {
      console.error('PACKAGED E2E FAILED: the chosen 320 kbps / 48 kHz stereo audio profile was not applied.',
        JSON.stringify(audio));
      process.exit(1);
    }
    console.log('PACKAGED EXPORT PROFILE PASSED (480p, 24 fps, 320 kbps, 48 kHz stereo)');
  }
  if (!value?.player || value.player.paused || !(value.player.currentTime > 0.5)) {
    console.error('PACKAGED E2E FAILED: preview player did not autoplay');
    process.exit(1);
  }
  if (value.manualThumb?.source !== 'manual' || !fs.existsSync(value.manualThumb.path) ||
      !value.manualThumb.path.includes('_thumbnail_manual')) {
    console.error('PACKAGED E2E FAILED: the bundled manual thumbnail handler did not save the image.',
      JSON.stringify(value.manualThumb));
    process.exit(1);
  }
  if (value.translated?.length !== 1 || value.translated[0].start !== 1 ||
      value.translated[0].end !== 3 || !/[\u0900-\u097f]/.test(value.translated[0].text)) {
    console.error('PACKAGED E2E FAILED: the bundled offline translation model did not translate captions.',
      JSON.stringify(value.translated));
    process.exit(1);
  }
  console.log('PACKAGED MANUAL THUMBNAIL + OFFLINE TRANSLATION PASSED');
  if (fs.existsSync(feature)) {
    const transcript = (value.featureCaptions || []).join(' ').toLowerCase();
    for (const phrase of ['welcome to thumbnail studio', 'this is the feature test video',
      'this red intro scene is kept in the final edit', 'back to the kept edit',
      'the pasted duplicate was removed automatically']) {
      if (!transcript.includes(phrase)) {
        console.error(`PACKAGED E2E FAILED: bundled speech model missed "${phrase}": ${transcript}`);
        process.exit(1);
      }
    }
    console.log('PACKAGED OFFLINE CAPTIONS PASSED');
  }
  console.log('PACKAGED E2E PASSED');
}

main().catch(error => {
  console.error('PACKAGED E2E FAILED', error);
  process.exit(1);
});
