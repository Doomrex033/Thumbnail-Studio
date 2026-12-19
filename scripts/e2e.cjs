/**
 * End-to-end check through the real preload bridge and main-process IPC:
 * settings, probe, thumbnail generation, trim detection and render.
 *
 * Run after `npm run build`: npx electron scripts/e2e.cjs
 */
const { app, BrowserWindow, dialog, safeStorage, shell } = require('electron');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ffmpeg = require('ffmpeg-static');

require('../dist-electron/main/index.js');

const dir = path.join(os.tmpdir(), 'thumbnail-studio-test');
const sample = path.join(dir, 'sample.mp4');
if (!fs.existsSync(sample)) {
  console.error(`Missing ${sample}. Run node scripts/smoke-test.cjs first.`);
  app.exit(1);
}

async function waitForWindow() {
  for (let attempt = 0; attempt < 50; attempt++) {
    const win = BrowserWindow.getAllWindows()[0];
    if (win && !win.webContents.isLoading()) return win;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error('Window did not become ready.');
}

app.whenReady().then(async () => {
  try {
    const win = await waitForWindow();
    const call = (expression) => win.webContents.executeJavaScript(expression);

    const settings = await call('window.studio.getSettings()');
    console.log('settings:', JSON.stringify(settings));

    // API keys are write-only from the renderer: only "saved" flags return.
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure storage is required for the API key test.');
    const googleSecret = 'e2e-google-secret';
    const customSecret = 'e2e-custom-secret';
    const keySettings = await call(`window.studio.setSettings({
      googleApiKey: ${JSON.stringify(googleSecret)},
      customApiKey: ${JSON.stringify(customSecret)},
      customApiEndpoint: "https://api.example.com/v1/chat/completions",
      customApiModel: "e2e-model"
    })`);
    if ('googleApiKey' in keySettings || 'customApiKey' in keySettings) {
      throw new Error('A raw API key was returned to the renderer.');
    }
    if (!keySettings.hasGoogleApiKey || !keySettings.hasCustomApiKey) {
      throw new Error('Saved API keys were not reported as saved.');
    }
    if (keySettings.customApiModel !== 'e2e-model') throw new Error('Custom provider config did not save.');
    const raw = fs.readFileSync(path.join(app.getPath('userData'), 'config.json'), 'utf8');
    if (raw.includes(googleSecret) || raw.includes(customSecret)) {
      throw new Error('An API key was written in plain text.');
    }
    const cleared = await call(`window.studio.setSettings({
      googleApiKey: "", customApiKey: "", aiEnabled: false, aiProvider: "google",
      customApiName: "Other API", customApiEndpoint: "https://api.openai.com/v1/chat/completions",
      customApiModel: "gpt-4o-mini", customApiAuthHeader: "bearer"
    })`);
    if (cleared.hasGoogleApiKey || cleared.hasCustomApiKey) throw new Error('API keys did not clear.');

    const info = await call(`window.studio.probe(${JSON.stringify(sample)})`);
    console.log('probe:', info.width + 'x' + info.height, info.duration + 's');
    if (!info.duration || !info.width) throw new Error('Probe returned incomplete data.');

    const thumb = await call(`window.studio.generateThumbnail(${JSON.stringify(sample)}, ${JSON.stringify(dir)})`);
    console.log('thumbnail:', thumb.source, thumb.path);
    if (!fs.existsSync(thumb.path)) throw new Error('Thumbnail file missing.');

    const manualThumb = await call(`window.studio.useManualThumbnail(${JSON.stringify(sample)}, ${JSON.stringify(thumb.path)}, ${JSON.stringify(dir)})`);
    console.log('manual thumbnail:', manualThumb.source, manualThumb.path);
    if (manualThumb.source !== 'manual' || !fs.existsSync(manualThumb.path) ||
        !manualThumb.path.includes('_thumbnail_manual')) {
      throw new Error('Manual thumbnail was not copied into the output folder.');
    }

    const regions = await call(`window.studio.detectTrim(${JSON.stringify(sample)})`);
    console.log('trim regions:', regions.length);
    if (!regions.some(region => region.type === 'silence')) throw new Error('Expected a silence region.');

    const coverInfo = await call(`window.studio.probeMedia(${JSON.stringify(thumb.path)})`);
    console.log('overlay media:', coverInfo.kind, coverInfo.duration + 's');
    if (coverInfo.kind !== 'image' || coverInfo.hasAudio) throw new Error('Expected the thumbnail to probe as a silent image.');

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
        path: thumb.path,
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

    const rendered = await call(`window.studio.render(${JSON.stringify(sample)}, ${JSON.stringify(regions)}, ${JSON.stringify(layers)}, ${JSON.stringify({
      resolution: '720p', quality: 'balanced', fps: 'source', audioBitrate: '320k', outputDir: dir
    })})`);
    console.log('rendered:', rendered);
    if (!fs.existsSync(rendered)) throw new Error('Rendered file missing.');
    const renderedInfo = await call(`window.studio.probe(${JSON.stringify(rendered)})`);
    if (!renderedInfo.hasAudio) throw new Error('Layer audio was not mixed into the render.');
    {
      const probe = JSON.parse(execFileSync(require('ffprobe-static').path, [
        '-v', 'error', '-show_entries', 'stream=codec_type,sample_rate,channels,bit_rate', '-of', 'json',
        rendered
      ]).toString());
      const audio = probe.streams.find(stream => stream.codec_type === 'audio');
      if (!audio || Number(audio.sample_rate) !== 48_000 || Number(audio.channels) !== 2 ||
          Math.abs(Number(audio.bit_rate) - 320_000) > 320_000 * 0.1) {
        throw new Error('The selected 320 kbps / 48 kHz stereo audio profile was not applied: ' +
          JSON.stringify(audio));
      }
      console.log('export profile: 720p, source fps, 320 kbps, 48 kHz stereo');
    }

    // Manual subtitle files reach the renderer through IPC and auto-map to cuts.
    const srtPath = path.join(dir, 'e2e-captions.srt');
    fs.writeFileSync(srtPath, '1\n00:00:00,500 --> 00:00:03,000\nE2E caption\n', 'utf8');
    const srtText = await call(`window.studio.readSubtitle(${JSON.stringify(srtPath)})`);
    if (!srtText.includes('E2E caption')) throw new Error('Imported subtitle text was not read back.');

    // Export the active captions to disk. The save dialog is stubbed so the
    // test can exercise the real IPC handler, serializer and file write.
    const originalSaveDialog = dialog.showSaveDialog;
    try {
      const srtExport = path.join(dir, 'e2e-export.srt');
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: srtExport });
      const srtSaved = await call(`window.studio.exportSubtitles(${JSON.stringify([
        { id: 'a', start: 1, end: 2.5, text: 'Exported caption' }
      ])}, 'e2e-export.srt')`);
      if (srtSaved !== srtExport || !fs.existsSync(srtExport)) throw new Error('SRT subtitle export file missing.');
      const srtFile = fs.readFileSync(srtExport, 'utf8');
      if (!srtFile.includes('00:00:01,000 --> 00:00:02,500') || !srtFile.includes('Exported caption')) {
        throw new Error('SRT subtitle export content was wrong.');
      }

      const vttExport = path.join(dir, 'e2e-export.vtt');
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: vttExport });
      const vttSaved = await call(`window.studio.exportSubtitles(${JSON.stringify([
        { id: 'b', start: 0, end: 1.25, text: 'VTT caption' }
      ])}, 'e2e-export.vtt')`);
      if (vttSaved !== vttExport) throw new Error('VTT subtitle export path was wrong.');
      const vttFile = fs.readFileSync(vttExport, 'utf8');
      if (!vttFile.startsWith('WEBVTT') || !vttFile.includes('00:00:00.000 --> 00:00:01.250')) {
        throw new Error('VTT subtitle export content was wrong.');
      }
      console.log('subtitle export: srt + vtt');
    } finally {
      dialog.showSaveDialog = originalSaveDialog;
    }

    // App metadata + offline update check run through the bridge.
    const appInfo = await call('window.studio.getAppInfo()');
    if (appInfo.version !== '0.4.0' || !appInfo.platform || !appInfo.electron) {
      throw new Error('App info was incomplete: ' + JSON.stringify(appInfo));
    }
    const updates = await call('window.studio.checkForUpdates()');
    if (!updates.upToDate || updates.currentVersion !== '0.4.0' || !updates.offline || updates.source !== 'bundled') {
      throw new Error('Offline update check was wrong: ' + JSON.stringify(updates));
    }
    const updateBridge = await call(`({
      online: typeof window.studio.checkForUpdatesOnline,
      download: typeof window.studio.downloadUpdate,
      install: typeof window.studio.installUpdate,
      progress: typeof window.studio.onUpdateProgress
    })`);
    if (Object.values(updateBridge).some(kind => kind !== 'function')) {
      throw new Error('In-app update bridge is incomplete: ' + JSON.stringify(updateBridge));
    }
    console.log('app info + updates: v' + appInfo.version + ' ' + appInfo.platform + ' (offline ' + updates.offline + ')');

    // Project save/load round-trip through the real IPC and dialog handlers.
    {
      const projectPath = path.join(dir, 'e2e-project.tstudio');
      const project = {
        version: 1,
        appVersion: '0.4.0',
        savedAt: new Date().toISOString(),
        projectName: 'E2E Project',
        videoPath: sample,
        renderOpts: { resolution: '720p', quality: 'balanced', fps: 'source', audioBitrate: '320k', outputDir: dir },
        regions,
        detectedRegions: regions,
        excluded: [0],
        clipIn: 1.5,
        clipOut: info.duration - 2,
        marks: [{ id: 'mark-e2e', time: 4.25 }],
        layers,
        subtitleTracks: [{
          id: 'track-e2e',
          name: 'E2E captions',
          language: 'en',
          cues: [{ id: 'cue-a', start: 0.5, end: 2, text: 'Saved caption' }],
          timing: 'source',
          origin: 'imported'
        }],
        activeSubtitleTrackId: 'track-e2e',
        captionTargetLanguage: 'hi',
        thumbnail: thumb
      };
      const originalSaveDialog = dialog.showSaveDialog;
      let saved;
      try {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: projectPath });
        saved = await call(`window.studio.saveProject(${JSON.stringify(project)})`);
      } finally {
        dialog.showSaveDialog = originalSaveDialog;
      }
      if (!saved || saved.path !== projectPath || saved.name !== 'e2e-project' || !fs.existsSync(projectPath)) {
        throw new Error('Project file was not written: ' + JSON.stringify(saved));
      }
      const loaded = await call(`window.studio.readProject(${JSON.stringify(projectPath)})`);
      if (loaded.videoPath !== sample || loaded.clipIn !== 1.5 || loaded.marks[0].time !== 4.25 ||
          loaded.subtitleTracks[0].cues[0].text !== 'Saved caption' ||
          loaded.captionTargetLanguage !== 'hi' || loaded.excluded[0] !== 0 ||
          loaded.renderOpts.audioBitrate !== '320k' || loaded.layers.length !== layers.length) {
        throw new Error('Project round-trip lost data: ' + JSON.stringify(loaded));
      }
      const raw = JSON.parse(fs.readFileSync(projectPath, 'utf8'));
      if (raw.version !== 1 || raw.projectName !== 'E2E Project' || !raw.savedAt) {
        throw new Error('Project file metadata was wrong: ' + JSON.stringify(raw));
      }
      console.log('project round-trip: ' + path.basename(projectPath) + ' (' + raw.projectName + ')');
    }

    // Report attachments are copied locally and embedded in an unsent email draft.
    {
      const attachmentInfo = await call(`window.studio.getReportAttachment(${JSON.stringify(thumb.path)})`);
      if (attachmentInfo.kind !== 'image' || attachmentInfo.size <= 0 || !attachmentInfo.name) {
        throw new Error('Report attachment info was wrong: ' + JSON.stringify(attachmentInfo));
      }
      const originalOpenPath = shell.openPath;
      let report;
      try {
        shell.openPath = async () => '';
        report = await call(`window.studio.sendReport(${JSON.stringify({
          subject: 'Thumbnail Studio report (v0.4.0)',
          body: 'E2E report body',
          attachmentPath: thumb.path
        })})`);
      } finally {
        shell.openPath = originalOpenPath;
      }
      if (!report?.opened || !fs.existsSync(report.reportPath) || !fs.existsSync(report.attachmentPath)) {
        throw new Error('Report draft was not written: ' + JSON.stringify(report));
      }
      const raw = fs.readFileSync(report.reportPath, 'utf8');
      if (!/X-Unsent: 1/.test(raw) || !/multipart\/mixed/.test(raw) ||
          !/Content-Disposition: attachment/.test(raw) || !/het54595@gmail.com/.test(raw)) {
        throw new Error('Report draft was not a mailable attachment message.');
      }
      console.log('report attachment: ' + path.basename(report.reportPath) + ' + ' + path.basename(report.attachmentPath));
    }

    // Offline speech recognition: synthesize a known phrase, mux it onto a
    // short clip, then transcribe it through the real IPC handler.
    const speechWav = path.join(dir, 'e2e-speech.wav');
    const speechVideo = path.join(dir, 'e2e-speech.mp4');
    const speechScript = path.join(dir, 'e2e-speech.ps1');
    if (!fs.existsSync(speechVideo)) {
      fs.writeFileSync(speechScript, [
        'Add-Type -AssemblyName System.Speech',
        `$s = New-Object System.Speech.Synthesis.SpeechSynthesizer`,
        `$s.SetOutputToWaveFile(${JSON.stringify(speechWav)})`,
        `$s.Speak('Hello and welcome to the thumbnail studio. This is a local caption test.')`,
        '$s.Dispose()'
      ].join('\n'), 'utf8');
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', speechScript]);
      execFileSync(ffmpeg, ['-y', '-v', 'error',
        '-f', 'lavfi', '-i', 'color=c=0x0b1220:s=640x360:d=6',
        '-i', speechWav,
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', speechVideo
      ]);
    }
    const speechInfo = await call(`window.studio.probe(${JSON.stringify(speechVideo)})`);
    if (!speechInfo.hasAudio) throw new Error('The speech test clip should contain audio.');
    const generated = await call(`window.studio.generateSubtitles(${JSON.stringify(speechVideo)})`);
    console.log('generated captions:', generated.length, generated.map(c => c.text).join(' | '));
    if (!generated.length) throw new Error('Offline speech recognition returned no captions.');
    if (generated.some(cue => !(cue.end > cue.start) || !cue.text.trim())) {
      throw new Error('Generated captions have invalid timing or text.');
    }
    const transcript = generated.map(cue => cue.text).join(' ').toLowerCase();
    for (const phrase of ['welcome', 'thumbnail studio', 'local caption test']) {
      if (!transcript.includes(phrase)) {
        throw new Error(`Offline speech recognition missed the spoken phrase "${phrase}": ${transcript}`);
      }
    }
    const captioned = await call(`window.studio.render(${JSON.stringify(speechVideo)}, [], [], ${JSON.stringify({
      resolution: '360p', quality: 'fast', fps: 'source', audioBitrate: '192k', outputDir: dir
    })}, ${JSON.stringify(generated)})`);
    if (!fs.existsSync(captioned)) throw new Error('Captioned render missing.');
    console.log('captioned render:', captioned);

    // Accuracy regression on the longer feature-test clip: every spoken sentence
    // must be recognized, not approximated.
    const feature = path.join(__dirname, '..', 'test-assets', 'features', 'feature-test.mp4');
    if (fs.existsSync(feature)) {
      const featureCues = await call(`window.studio.generateSubtitles(${JSON.stringify(feature)})`);
      const featureText = featureCues.map(cue => cue.text).join(' ').toLowerCase();
      console.log('feature captions:', featureCues.length, featureText);
      for (const phrase of [
        'welcome to thumbnail studio',
        'this is the feature test video',
        'this red intro scene is kept in the final edit',
        'this blue middle scene is kept',
        'the silent gap you just skipped was detected automatically',
        'back to the kept edit',
        'the pasted duplicate was removed automatically',
        'this ending scene is also kept',
        'subtitles can be generated offline or imported from a subtitle file'
      ]) {
        if (!featureText.includes(phrase)) {
          throw new Error(`Feature-clip caption missed "${phrase}": ${featureText}`);
        }
      }
      if (featureCues.some(cue => cue.start < 0 || cue.end > 64)) {
        throw new Error('Feature-clip captions are outside the source timeline.');
      }
    }

    console.log('E2E TEST PASSED');
    app.exit(0);
  } catch (error) {
    console.error('E2E TEST FAILED', error);
    app.exit(1);
  }
});
