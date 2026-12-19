/**
 * Optional UI drive test: loads the sample into the real React app by faking a
 * drop, then checks the preview player and trim handles.
 *
 * Usage: start the app with --remote-debugging-port=9226 then run
 *        node scripts/cdp-ui-test.cjs 9226 [screenshot.png]
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');
const ffmpeg = require('ffmpeg-static');

const port = Number(process.argv[2] || 9226);
const shotPath = process.argv[3] || path.join(os.tmpdir(), 'thumbnail-studio-ui.png');
const mediaDir = path.join(os.tmpdir(), 'thumbnail-studio-test');
const sample = path.join(mediaDir, 'sample.mp4');
const cover = path.join(mediaDir, 'cover.png');
const music = path.join(mediaDir, 'music.m4a');
const captionFile = path.join(mediaDir, 'ui-captions.en.srt');
const hindiCaptionFile = path.join(mediaDir, 'ui-captions.hi.srt');

if (!fs.existsSync(captionFile)) {
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.writeFileSync(captionFile, [
    '1',
    '00:00:00,000 --> 00:00:01,000',
    'Caption in trimmed start',
    '',
    '2',
    '00:00:03,000 --> 00:00:04,000',
    'Caption inside the kept clip',
    '',
    '3',
    '00:00:06,000 --> 00:00:08,000',
    'Caption inside the removed cut',
    ''
  ].join('\n'), 'utf8');
}

if (!fs.existsSync(hindiCaptionFile)) {
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.writeFileSync(hindiCaptionFile, [
    '1',
    '00:00:03,000 --> 00:00:04,000',
    'Hindi caption inside the kept clip',
    ''
  ].join('\n'), 'utf8');
}

if (!fs.existsSync(cover)) {
  execFileSync(ffmpeg, ['-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=0x16a34a:s=640x360:d=1',
    '-frames:v', '1', cover
  ]);
}
if (!fs.existsSync(music)) {
  execFileSync(ffmpeg, ['-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'sine=frequency=660:duration=20',
    '-c:a', 'aac', '-b:a', '128k', music
  ]);
}

function getTargets() {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/json/list' }, response => {
      let body = '';
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (error) { reject(error); }
      });
    }).on('error', reject);
  });
}

async function main() {
  const targets = await getTargets();
  const page = targets.find(t => t.type === 'page' && t.url.includes('index.html')) || targets.find(t => t.type === 'page');
  if (!page) throw new Error('No page target found.');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });

  let id = 0;
  const pending = new Map();
  ws.on('message', raw => {
    const message = JSON.parse(raw.toString());
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  });
  const send = (method, params) => {
    const requestId = ++id;
    ws.send(JSON.stringify({ id: requestId, method, params }));
    return new Promise(resolve => pending.set(requestId, resolve));
  };

  const probe = await send('Runtime.evaluate', {
    expression: `({
      frozen: Object.isFrozen(window.studio),
      exportApi: typeof window.studio.exportSubtitles === 'function',
      manualThumbApi: typeof window.studio.useManualThumbnail === 'function',
      descriptor: (() => { const d = Object.getOwnPropertyDescriptor(window, 'studio'); return d ? { writable: d.writable, configurable: d.configurable } : null; })()
    })`,
    returnByValue: true
  });
  console.log('BRIDGE', JSON.stringify(probe.result?.result?.value));
  const bridge = probe.result?.result?.value;
  if (!bridge?.frozen || !bridge.exportApi || !bridge.manualThumbApi) {
    console.error('UI DRIVE FAILED: the preload bridge is missing APIs.', JSON.stringify(bridge));
    process.exit(1);
  }

  const rect = await send('Runtime.evaluate', {
    expression: `(async () => {
      for (let i = 0; i < 100; i++) {
        if (document.querySelector('.drop') || document.querySelector('.trim-track')) break;
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      const target = document.querySelector('.drop');
      if (!target) return null;
      const r = target.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`,
    awaitPromise: true,
    returnByValue: true
  });
  const point = rect.result?.result?.value;

  let drive;
  if (point) {
    const dragData = { items: [], files: [sample], dragOperationsMask: 1 };
    await send('Input.dispatchDragEvent', { type: 'dragEnter', x: point.x, y: point.y, data: dragData });
    await send('Input.dispatchDragEvent', { type: 'dragOver', x: point.x, y: point.y, data: dragData });
    await send('Input.dispatchDragEvent', { type: 'drop', x: point.x, y: point.y, data: dragData });

    drive = await send('Runtime.evaluate', {
      expression: `(async () => {
        for (let i = 0; i < 100; i++) {
          await new Promise(resolve => setTimeout(resolve, 300));
          if (document.querySelector('.trim-track') && !document.querySelector('.drop')) break;
        }
        await new Promise(resolve => setTimeout(resolve, 3000));
        const video = document.querySelector('.player-video');
        return {
          dropped: true,
          player: !!video,
          handles: document.querySelectorAll('.trim-handle').length,
          regions: document.querySelectorAll('.region').length,
          playing: video ? !video.paused : false,
          currentTime: video ? video.currentTime : 0,
          heading: document.querySelector('h2')?.textContent || ''
        };
      })()`,
      awaitPromise: true,
      returnByValue: true,
      timeout: 60000
    });
  } else {
    drive = { result: { result: { value: { patched: false, reason: 'drop zone not found' } } } };
  }

  if (drive.result?.exceptionDetails) {
    console.error('UI DRIVE ERROR', JSON.stringify(drive.result.exceptionDetails, null, 2));
    process.exit(1);
  }
  const result = drive.result?.result?.value;
  console.log('UI DRIVE', JSON.stringify(result));

  if (!result?.player || !result.playing || !(result.currentTime > 0.2) || result.handles < 1) {
    console.error('UI DRIVE FAILED: player did not load/autoplay.');
    process.exit(1);
  }

  const evaluate = async expression => {
    // Keep the page-side promise referenced while CDP awaits it. Without this,
    // V8 can garbage-collect it mid-await and Chromium reports
    // "Promise was collected" instead of the result.
    const retained = `(() => {
      const value = (${expression});
      if (value && typeof value.then === 'function') {
        window.__cdpPending = value;
        const clear = () => { if (window.__cdpPending === value) window.__cdpPending = null; };
        value.then(clear, clear);
      }
      return value;
    })()`;
    const response = await send('Runtime.evaluate', {
      expression: retained,
      awaitPromise: true,
      returnByValue: true,
      timeout: 60000
    });
    if (response.error) throw new Error(JSON.stringify(response.error));
    if (response.result?.exceptionDetails) {
      throw new Error(JSON.stringify(response.result.exceptionDetails));
    }
    return response.result?.result?.value;
  };

  const clickAtRatio = async ratio => {
    const point = await evaluate(`(() => {
      const track = document.querySelector('.trim-track');
      if (!track) return null;
      track.scrollIntoView({ block: 'center' });
      const rect = track.getBoundingClientRect();
      return {
        x: Math.round(rect.left + rect.width * ${ratio}),
        y: Math.round(rect.top + rect.height / 8)
      };
    })()`);
    if (!point) throw new Error('Timeline track not found.');
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button: 'none' });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
    await new Promise(resolve => setTimeout(resolve, 300));
  };

  const dragHandleToRatio = async (selector, ratio) => {
    const points = await evaluate(`(() => {
      const handle = document.querySelector(${JSON.stringify(selector)});
      if (!handle) return null;
      const lane = handle.closest('.track-lane');
      if (!lane) return null;
      lane.scrollIntoView({ block: 'center' });
      const hr = handle.getBoundingClientRect();
      const lr = lane.getBoundingClientRect();
      return {
        sx: Math.round(Math.max(lr.left + 3, Math.min(lr.right - 3, hr.left + hr.width / 2))),
        sy: Math.round(hr.top + hr.height / 2),
        tx: Math.round(lr.left + lr.width * ${ratio}),
        ty: Math.round(lr.top + lr.height / 2)
      };
    })()`);
    if (!points) throw new Error(`Trim handle not found: ${selector}`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points.sx, y: points.sy, button: 'none' });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points.sx, y: points.sy, button: 'left', clickCount: 1 });
    for (let step = 1; step <= 8; step += 1) {
      const x = Math.round(points.sx + ((points.tx - points.sx) * step) / 8);
      const y = Math.round(points.sy + ((points.ty - points.sy) * step) / 8);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left' });
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.tx, y: points.ty, button: 'left', clickCount: 1 });
    await new Promise(resolve => setTimeout(resolve, 350));
  };

  const clickButton = async text => {
    const clicked = await evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find(b => b.textContent.trim().includes(${JSON.stringify(text)}));
      if (!button) return false;
      button.click();
      return true;
    })()`);
    if (!clicked) throw new Error(`Button not found: ${text}`);
    await new Promise(resolve => setTimeout(resolve, 350));
  };

  const readPlayerTime = () => evaluate(`(() => {
    const text = document.querySelector('.time')?.textContent || '';
    const [currentLabel = '0:00', totalLabel = '0:00'] = text.split('/').map(part => part.trim());
    const toSeconds = value => {
      const parts = value.split(':').map(Number);
      return parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
    };
    return {
      current: toSeconds(currentLabel),
      total: toSeconds(totalLabel),
      button: document.querySelector('.player-btn')?.textContent || ''
    };
  })()`);

  const pauseTimeline = async () => {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const state = await readPlayerTime();
      if (!state.button.includes('❚❚')) return;
      await clickButton('❚❚');
    }
    throw new Error('Could not pause the preview timeline.');
  };

  const seekToTime = async seconds => {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const state = await readPlayerTime();
      const total = Math.max(state.total, seconds + 0.5);
      const ratio = Math.min(0.98, Math.max(0, seconds / total));
      await clickAtRatio(ratio);
      const after = await readPlayerTime();
      if (Math.abs(after.current - seconds) < 1.2) return after;
    }
    throw new Error(`Could not seek the preview to ${seconds}s.`);
  };

  // Marks: two red lines around 10s-12.4s remove that range and can be restored.
  await pauseTimeline();
  const beforeMarks = await evaluate(`({
    regions: document.querySelectorAll('.region').length,
    removed: document.querySelectorAll('.seg-remove').length,
    handles: document.querySelectorAll('.trim-handle').length,
    removedRows: document.querySelectorAll('.removed-row').length,
    marks: document.querySelectorAll('.timeline-mark').length
  })`);

  await clickAtRatio(0.5);
  await clickButton('+ Add mark');
  const firstMark = await evaluate(`({
    marks: document.querySelectorAll('.timeline-mark').length,
    pending: document.querySelectorAll('.mark-row-pending').length,
    removedRows: document.querySelectorAll('.removed-row').length
  })`);
  if (firstMark.marks !== 1 || firstMark.pending !== 1 || firstMark.removedRows !== beforeMarks.removedRows) {
    console.error('UI DRIVE FAILED: first mark was not added as a pending cut.', JSON.stringify(firstMark));
    process.exit(1);
  }

  await clickAtRatio(0.62);
  await clickButton('+ Add mark');
  const marked = await evaluate(`({
    marks: document.querySelectorAll('.timeline-mark').length,
    pending: document.querySelectorAll('.mark-row-pending').length,
    markRows: document.querySelectorAll('.mark-row').length,
    removedRows: document.querySelectorAll('.removed-row').length,
    output: document.querySelector('.time-output')?.textContent || ''
  })`);
  console.log('MARKED RANGE', JSON.stringify(marked));
  if (marked.marks !== 2 || marked.pending !== 0 || marked.markRows !== 1 ||
      marked.removedRows !== beforeMarks.removedRows + 1) {
    console.error('UI DRIVE FAILED: two marks did not create a removable range.');
    process.exit(1);
  }

  // Remove deletes both marks and restores the marked footage.
  const markRemoved = await evaluate(`(() => {
    const button = document.querySelector('.mark-row .btn');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (!markRemoved) {
    console.error('UI DRIVE FAILED: marked range has no Remove button.');
    process.exit(1);
  }
  await new Promise(resolve => setTimeout(resolve, 350));
  const restored = await evaluate(`({
    regions: document.querySelectorAll('.region').length,
    removed: document.querySelectorAll('.seg-remove').length,
    handles: document.querySelectorAll('.trim-handle').length,
    removedRows: document.querySelectorAll('.removed-row').length,
    marks: document.querySelectorAll('.timeline-mark').length,
    markRows: document.querySelectorAll('.mark-row').length
  })`);
  console.log('RESTORED MARKS', JSON.stringify(restored));
  if (restored.marks !== 0 || restored.markRows !== 0 || restored.removedRows !== beforeMarks.removedRows ||
      restored.regions !== beforeMarks.regions || restored.removed !== beforeMarks.removed ||
      restored.handles !== beforeMarks.handles) {
    console.error('UI DRIVE FAILED: removing the marks did not restore the marked range.');
    process.exit(1);
  }

  // Removed-part playback: a detected cut can be watched without restoring it.
  await pauseTimeline();
  const cutButtonCount = await evaluate(`document.querySelectorAll('.region .cut-play').length`);
  if (cutButtonCount < 1) {
    console.error('UI DRIVE FAILED: detected cuts have no play button.');
    process.exit(1);
  }
  await evaluate(`(() => {
    const button = document.querySelector('.region .cut-play');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  await new Promise(resolve => setTimeout(resolve, 800));
  const cutPreviewA = await evaluate(`({
    badge: document.querySelector('.player-badge')?.textContent || '',
    output: document.querySelector('.time-output')?.textContent || '',
    button: document.querySelector('.player-btn')?.textContent || '',
    current: (() => {
      const text = (document.querySelector('.time')?.textContent || '').split('/')[0].trim();
      const parts = text.split(':').map(Number);
      return parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
    })()
  })`);
  await new Promise(resolve => setTimeout(resolve, 700));
  const cutPreviewB = await evaluate(`({
    current: (() => {
      const text = (document.querySelector('.time')?.textContent || '').split('/')[0].trim();
      const parts = text.split(':').map(Number);
      return parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
    })()
  })`);
  console.log('REMOVED PART PREVIEW', JSON.stringify({ cutPreviewA, cutPreviewB }));
  if (!cutPreviewA.badge.includes('Removed part preview') ||
      !cutPreviewA.output.includes('Previewing removed part') ||
      !cutPreviewA.button.includes('❚❚') ||
      !(cutPreviewB.current > cutPreviewA.current)) {
    console.error('UI DRIVE FAILED: the removed-part play button did not start a cut preview.');
    process.exit(1);
  }
  await pauseTimeline();

  // Subtitles panel is available without network access.
  const subtitleUi = await evaluate(`({
    generate: [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Generate captions'),
    importButton: [...document.querySelectorAll('button')].some(b => b.textContent.includes('Import SRT')),
    exportButton: [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Export subtitle'),
    exportDisabled: [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Export subtitle')?.disabled ?? true,
    panel: !!document.querySelector('.subtitle-panel')
  })`);
  console.log('SUBTITLE UI', JSON.stringify(subtitleUi));
  if (!subtitleUi.generate || !subtitleUi.importButton || !subtitleUi.exportButton ||
      !subtitleUi.exportDisabled || !subtitleUi.panel) {
    console.error('UI DRIVE FAILED: the subtitles panel is missing.');
    process.exit(1);
  }

  // AI controls: force AI off so no model/API work can begin accidentally,
  // even if a previous run left it enabled in the persisted settings.
  await evaluate(`(() => {
    const toggle = document.querySelector('.ai-panel .ai-toggle input');
    if (toggle && toggle.checked) toggle.click();
    return true;
  })()`);
  await new Promise(resolve => setTimeout(resolve, 200));
  const aiUi = await evaluate(`(() => {
    const panel = document.querySelector('.ai-panel');
    const toggle = panel?.querySelector('.ai-toggle input');
    const provider = panel?.querySelector('.ai-provider-row select');
    const key = panel?.querySelector('.ai-key-row input');
    const generate = panel ? [...panel.querySelectorAll('button')]
      .find(b => b.textContent.includes('Generate shorts')) : null;
    return {
      panel: !!panel,
      toggle: !!toggle,
      toggleOff: !!toggle && !toggle.checked,
      provider: provider?.value || '',
      providerOptions: provider ? [...provider.options].map(o => o.value) : [],
      key: !!key,
      keyType: key?.type || '',
      keyValue: key?.value || '',
      showButton: panel ? [...panel.querySelectorAll('button')]
        .some(b => b.textContent.trim() === 'Show') : false,
      generateDisabled: generate ? generate.disabled : true
    };
  })()`);
  console.log('AI PANEL UI', JSON.stringify(aiUi));
  if (!aiUi.panel || !aiUi.toggle || !aiUi.toggleOff || aiUi.provider !== 'google' ||
      !aiUi.providerOptions.includes('custom') || !aiUi.key || aiUi.keyType !== 'password' ||
      aiUi.keyValue !== '' || aiUi.showButton || !aiUi.generateDisabled) {
    console.error('UI DRIVE FAILED: AI panel toggle/provider/key controls are missing or the key is visible.');
    process.exit(1);
  }

  // Shorts preview temporarily switches the program monitor to 9:16, then
  // returns it to the normal horizontal editor view.
  const shortPreviewUi = await evaluate(`(async () => {
    const panel = document.querySelector('.shorts-panel');
    if (!panel) return { panel: false };
    const analyze = [...panel.querySelectorAll('button')]
      .find(b => b.textContent.includes('Analyze moments'));
    if (!analyze) return { analyze: false };
    analyze.click();
    const until = (test, timeout) => new Promise(resolve => {
      const started = Date.now();
      const loop = () => {
        const value = test();
        if (value || Date.now() - started > timeout) resolve(Boolean(value));
        else setTimeout(loop, 200);
      };
      loop();
    });
    const found = await until(() => [...panel.querySelectorAll('button')]
      .find(b => b.textContent.trim() === 'Preview'), 30000);
    if (!found) return { analyze: true, candidates: false };
    const ratioOf = element => {
      const rect = element?.getBoundingClientRect();
      return rect && rect.height ? Math.round((rect.width / rect.height) * 100) / 100 : 0;
    };
    const before = !!document.querySelector('.player-stage.is-short');
    [...panel.querySelectorAll('button')].find(b => b.textContent.trim() === 'Preview').click();
    await new Promise(resolve => setTimeout(resolve, 400));
    const stage = document.querySelector('.player-stage');
    const during = {
      vertical: !!stage?.classList.contains('is-short'),
      ratio: ratioOf(stage),
      badge: document.querySelector('.player-badge')?.textContent || ''
    };
    // Simulate metadata arriving after the preview started; it must not cancel 9:16.
    document.querySelector('.player-video')?.dispatchEvent(new Event('loadedmetadata'));
    await new Promise(resolve => setTimeout(resolve, 250));
    const afterMetadata = {
      vertical: !!document.querySelector('.player-stage.is-short'),
      ratio: ratioOf(document.querySelector('.player-stage'))
    };
    const returned = await until(() => !document.querySelector('.player-stage.is-short'), 30000);
    const afterStage = document.querySelector('.player-stage');
    const after = {
      horizontal: !afterStage?.classList.contains('is-short'),
      ratio: ratioOf(afterStage)
    };
    return { panel: true, analyze: true, candidates: true, before, during, afterMetadata, after, returned };
  })()`);
  console.log('SHORT PREVIEW UI', JSON.stringify(shortPreviewUi));
  if (!shortPreviewUi.panel || !shortPreviewUi.analyze || !shortPreviewUi.candidates ||
      shortPreviewUi.before || !shortPreviewUi.during.vertical ||
      !(shortPreviewUi.during.ratio > 0.45 && shortPreviewUi.during.ratio < 0.7) ||
      !shortPreviewUi.during.badge.includes('Short preview') ||
      !shortPreviewUi.afterMetadata.vertical ||
      !(shortPreviewUi.afterMetadata.ratio > 0.45 && shortPreviewUi.afterMetadata.ratio < 0.7) ||
      !shortPreviewUi.returned ||
      !shortPreviewUi.after.horizontal || !(shortPreviewUi.after.ratio > 1.5)) {
    console.error('UI DRIVE FAILED: Shorts preview did not switch to 9:16 and back.');
    process.exit(1);
  }

  // Project + menu UI: File/Help menus and key modals must be present.
  const menuUi = await evaluate(`({
    fileMenu: !![...document.querySelectorAll('.menu-trigger')].find(b => b.textContent.includes('File')),
    helpMenu: !![...document.querySelectorAll('.menu-trigger')].find(b => b.textContent.includes('Help')),
    saveEnabled: [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Save' && !b.disabled),
    saveButtons: [...document.querySelectorAll('button')]
      .filter(b => b.textContent.trim() === 'Save')
      .map(b => ({ disabled: b.disabled, className: b.className })),
    projectLabel: document.querySelector('.project-pill strong')?.textContent || '',
    unsaved: !!document.querySelector('.project-pill.is-dirty em')
  })`);
  console.log('PROJECT MENU UI', JSON.stringify(menuUi));
  if (!menuUi.fileMenu || !menuUi.helpMenu || !menuUi.saveEnabled || !menuUi.projectLabel || !menuUi.unsaved) {
    console.error('UI DRIVE FAILED: project/menu UI is missing or dirty state is wrong.');
    process.exit(1);
  }

  const aboutUi = await evaluate(`(async () => {
    const help = [...document.querySelectorAll('.menu-trigger')].find(b => b.textContent.includes('Help'));
    help?.click();
    await new Promise(resolve => setTimeout(resolve, 60));
    const about = [...document.querySelectorAll('.menu-item')].find(b => b.textContent.includes('About Us'));
    about?.click();
    for (let i = 0; i < 20; i++) {
      if (document.querySelector('.modal-head h2')?.textContent === 'Thumbnail Studio') break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const title = document.querySelector('.modal-head h2')?.textContent || '';
    const body = document.querySelector('.modal-content')?.textContent || '';
    [...document.querySelectorAll('.modal-footer .btn')].find(b => b.textContent.trim() === 'Done')?.click();
    for (let i = 0; i < 20; i++) {
      if (!document.querySelector('.modal-head h2')) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return { title, hasVersion: /0\.4\.0/.test(body), hasDev: body.includes('Het Patel') };
  })()`);
  console.log('ABOUT UI', JSON.stringify(aboutUi));
  if (aboutUi.title !== 'Thumbnail Studio' || !aboutUi.hasVersion || !aboutUi.hasDev) {
    console.error('UI DRIVE FAILED: About modal is missing expected content.');
    process.exit(1);
  }

  const contactUi = await evaluate(`(async () => {
    const help = [...document.querySelectorAll('.menu-trigger')].find(b => b.textContent.includes('Help'));
    help?.click();
    await new Promise(resolve => setTimeout(resolve, 60));
    const contact = [...document.querySelectorAll('.menu-item')].find(b => b.textContent.includes('Contact Us'));
    contact?.click();
    for (let i = 0; i < 20; i++) {
      if (document.querySelector('.report-input')) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const title = document.querySelector('.modal-head h2')?.textContent || '';
    const email = document.querySelector('.contact-card em')?.textContent || '';
    const hasTextarea = !!document.querySelector('.report-input');
    const attachmentButton = document.querySelector('.report-drop')?.textContent || '';
    document.querySelector('.modal-close')?.click();
    return { title, email, hasTextarea, attachmentButton };
  })()`);
  console.log('CONTACT UI', JSON.stringify(contactUi));
  if (contactUi.title !== 'Report a problem' || contactUi.email !== 'het54595@gmail.com' ||
      !contactUi.hasTextarea || !/photo or video/i.test(contactUi.attachmentButton)) {
    console.error('UI DRIVE FAILED: Contact modal is missing expected content.');
    process.exit(1);
  }

  // A photo or video can be dropped straight onto the report attachment area.
  const attachPoint = await evaluate(`(async () => {
    const help = [...document.querySelectorAll('.menu-trigger')].find(b => b.textContent.includes('Help'));
    help?.click();
    await new Promise(resolve => setTimeout(resolve, 80));
    [...document.querySelectorAll('.menu-item')].find(b => b.textContent.includes('Contact Us'))?.click();
    for (let i = 0; i < 20; i++) {
      if (document.querySelector('.report-drop')) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const target = document.querySelector('.report-drop');
    if (!target) return null;
    const rect = target.getBoundingClientRect();
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
  })()`);
  if (!attachPoint) {
    console.error('UI DRIVE FAILED: the report attachment drop area is missing.');
    process.exit(1);
  }
  const attachmentDrag = { items: [], files: [cover], dragOperationsMask: 1 };
  await send('Input.dispatchDragEvent', { type: 'dragEnter', x: attachPoint.x, y: attachPoint.y, data: attachmentDrag });
  await send('Input.dispatchDragEvent', { type: 'dragOver', x: attachPoint.x, y: attachPoint.y, data: attachmentDrag });
  await send('Input.dispatchDragEvent', { type: 'drop', x: attachPoint.x, y: attachPoint.y, data: attachmentDrag });
  const attachmentUi = await evaluate(`(async () => {
    for (let i = 0; i < 40; i++) {
      if (document.querySelector('.attachment-card')) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const card = document.querySelector('.attachment-card');
    const name = card?.querySelector('.attachment-meta strong')?.textContent || '';
    const meta = card?.querySelector('.attachment-meta span')?.textContent || '';
    const preview = card?.querySelector('img.attachment-preview')?.getAttribute('src') || '';
    card?.querySelector('.icon-btn.danger')?.click();
    for (let i = 0; i < 20; i++) {
      if (document.querySelector('.report-drop')) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const removed = !!document.querySelector('.report-drop');
    document.querySelector('.modal-close')?.click();
    return { name, meta, preview, removed };
  })()`);
  console.log('REPORT ATTACHMENT UI', JSON.stringify(attachmentUi));
  if (!/cover\.png/.test(attachmentUi.name) || !/Photo/.test(attachmentUi.meta) ||
      !/^studio-media:/.test(attachmentUi.preview) || !attachmentUi.removed) {
    console.error('UI DRIVE FAILED: report attachment preview or removal did not work.');
    process.exit(1);
  }

  const updateUi = await evaluate(`(async () => {
    const help = [...document.querySelectorAll('.menu-trigger')].find(b => b.textContent.includes('Help'));
    help?.click();
    await new Promise(resolve => setTimeout(resolve, 60));
    const updates = [...document.querySelectorAll('.menu-item')].find(b => b.textContent.includes('Check for Updates'));
    updates?.click();
    for (let i = 0; i < 20; i++) {
      if (document.querySelector('.version-compare')) break;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    const current = document.querySelector('.version-compare strong')?.textContent || '';
    const state = document.querySelector('.version-state')?.textContent || '';
    [...document.querySelectorAll('.modal-footer .btn')].find(b => b.textContent.trim() === 'Close')?.click();
    return { current, state };
  })()`);
  console.log('UPDATE UI', JSON.stringify(updateUi));
  if (updateUi.current !== 'v0.4.0' || !/Up to date/.test(updateUi.state)) {
    console.error('UI DRIVE FAILED: Update check did not report the bundled version.');
    process.exit(1);
  }

  // Clip-edge trim handle: drag the start edge to ~10% of the timeline.
  const beforeEdge = await evaluate(`({
    rows: document.querySelectorAll('.removed-row').length,
    output: document.querySelector('.time-output')?.textContent || '',
    left: document.querySelector('.clip-edge-start')?.style.left || ''
  })`);
  await dragHandleToRatio('.clip-edge-start', 0.1);
  const afterEdge = await evaluate(`({
    rows: document.querySelectorAll('.removed-row').length,
    trimmedLeft: document.querySelectorAll('.clip-trimmed-left').length,
    output: document.querySelector('.time-output')?.textContent || '',
    left: document.querySelector('.clip-edge-start')?.style.left || '',
    addBackTexts: [...document.querySelectorAll('.removed-row button')].map(b => b.textContent.trim())
  })`);
  console.log('EDGE TRIM', JSON.stringify({ beforeEdge, afterEdge }));
  if (afterEdge.trimmedLeft !== 1 || afterEdge.rows !== beforeEdge.rows + 1 ||
      afterEdge.left === beforeEdge.left || afterEdge.output === beforeEdge.output) {
    console.error('UI DRIVE FAILED: dragging the clip-edge handle did not trim the clip.');
    process.exit(1);
  }

  // Extra layers: a generic layer accepts audio, video and image files.
  await clickButton('+ Add layer');
  const layerResult = await evaluate(`({
    layers: document.querySelectorAll('.layer-row').length,
    lanes: document.querySelectorAll('.layer-lane').length,
    addMediaButtons: [...document.querySelectorAll('button')].filter(b => b.textContent.trim() === '+ Media').length,
    summary: document.querySelector('.layer-summary')?.textContent || ''
  })`);
  console.log('LAYERS', JSON.stringify(layerResult));
  if (layerResult.layers !== 1 || layerResult.lanes !== 1 || layerResult.addMediaButtons !== 1) {
    console.error('UI DRIVE FAILED: generic layer was not added to the timeline.');
    process.exit(1);
  }

  const dropFilesOn = async (selector, files, index = 0) => {
    const point = await evaluate(`(() => {
      const targets = document.querySelectorAll(${JSON.stringify(selector)});
      const target = targets[${index}];
      if (!target) return null;
      target.scrollIntoView({ block: 'center' });
      const rect = target.getBoundingClientRect();
      return {
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + rect.height / 2)
      };
    })()`);
    if (!point) throw new Error(`Drop target not found: ${selector} #${index}`);
    const dragData = { items: [], files, dragOperationsMask: 1 };
    await send('Input.dispatchDragEvent', { type: 'dragEnter', x: point.x, y: point.y, data: dragData });
    await send('Input.dispatchDragEvent', { type: 'dragOver', x: point.x, y: point.y, data: dragData });
    await send('Input.dispatchDragEvent', { type: 'drop', x: point.x, y: point.y, data: dragData });
    await new Promise(resolve => setTimeout(resolve, 1200));
  };

  // Drop an SRT onto the subtitles panel. Cues in the trimmed start and the
  // removed cut must disappear, while the kept-clip cue survives and previews.
  await pauseTimeline();
  await dropFilesOn('.subtitle-panel', [captionFile], 0);
  const subtitleImport = await evaluate(`(async () => {
    for (let i = 0; i < 40; i++) {
      if (document.querySelector('.subtitle-line')) break;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    const language = document.querySelector('#subtitle-language');
    return {
      lines: document.querySelectorAll('.subtitle-line').length,
      meta: document.querySelector('.subtitle-meta')?.textContent || '',
      timing: document.querySelector('#subtitle-timing')?.value || '',
      language: language?.value || '',
      languageText: language?.selectedOptions?.[0]?.textContent?.trim() || '',
      languageOptions: language ? language.options.length : 0,
      sourceOptions: document.querySelector('#subtitle-source')?.options.length ?? 0,
      exportEnabled: !([...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Export subtitle')?.disabled ?? true)
    };
  })()`);
  console.log('SUBTITLE IMPORT', JSON.stringify(subtitleImport));
  if (subtitleImport.lines < 2 || !subtitleImport.meta.includes('1 after cuts') ||
      subtitleImport.timing !== 'source' || subtitleImport.language !== 'original' ||
      !subtitleImport.languageText.includes('Original') ||
      subtitleImport.languageOptions < 10 || subtitleImport.sourceOptions !== 0 ||
      !subtitleImport.exportEnabled) {
    console.error('UI DRIVE FAILED: the imported SRT did not auto-sync to the edited timeline.',
      JSON.stringify(subtitleImport));
    process.exit(1);
  }
  const autoPlayState = await readPlayerTime();
  console.log('SUBTITLE AUTOPLAY', JSON.stringify(autoPlayState));
  if (!autoPlayState.button.includes('❚❚')) {
    console.error('UI DRIVE FAILED: importing captions did not start preview playback.',
      JSON.stringify(autoPlayState));
    process.exit(1);
  }
  await pauseTimeline();
  await seekToTime(3.5);
  const captionPreview = await evaluate(`({
    text: document.querySelector('.player-caption')?.textContent || '',
    lines: document.querySelectorAll('.subtitle-line').length
  })`);
  console.log('SUBTITLE PREVIEW', JSON.stringify(captionPreview));
  if (!captionPreview.text.includes('Caption inside the kept clip')) {
    console.error('UI DRIVE FAILED: the imported caption was not shown in the preview.',
      JSON.stringify(captionPreview));
    process.exit(1);
  }

  // A second imported language track can be selected without changing audio.
  await pauseTimeline();
  await dropFilesOn('.subtitle-panel', [hindiCaptionFile], 0);
  await pauseTimeline();
  await seekToTime(3.5);
  const hindiPreview = await evaluate(`(() => {
    const source = document.querySelector('#subtitle-source');
    return {
      text: document.querySelector('.player-caption')?.textContent || '',
      options: source ? source.options.length : 0,
      selected: source?.selectedOptions?.[0]?.textContent?.trim() || '',
      target: document.querySelector('#subtitle-language')?.value || ''
    };
  })()`);
  console.log('SUBTITLE SOURCE TRACK', JSON.stringify(hindiPreview));
  if (hindiPreview.options !== 2 || !hindiPreview.selected.includes('Hindi') ||
      hindiPreview.target !== 'original' || !hindiPreview.text.includes('Hindi caption')) {
    console.error('UI DRIVE FAILED: a second imported caption track was not selectable.',
      JSON.stringify(hindiPreview));
    process.exit(1);
  }

  // Switch back to the English track, then machine-translate it to Hindi on
  // this PC. The audio element must keep the same source (never re-translated).
  await evaluate(`(() => {
    const source = document.querySelector('#subtitle-source');
    if (!source) return false;
    const english = [...source.options].find(option => option.textContent.includes('ui-captions.en.srt'));
    if (!english) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(source, english.value);
    source.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await new Promise(resolve => setTimeout(resolve, 600));
  const audioBefore = await evaluate(`(() => {
    const video = document.querySelector('video');
    return { src: video?.currentSrc || video?.src || '', muted: !!video?.muted };
  })()`);
  const translated = await evaluate(`(async () => {
    const target = document.querySelector('#subtitle-language');
    if (!target) return { applied: false };
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(target, 'hi');
    target.dispatchEvent(new Event('change', { bubbles: true }));
    for (let i = 0; i < 360; i++) {
      const text = document.querySelector('.player-caption')?.textContent || '';
      const line = document.querySelector('.subtitle-line p')?.textContent || '';
      if (/[\\u0900-\\u097f]/.test(text) || /[\\u0900-\\u097f]/.test(line)) {
        const video = document.querySelector('video');
        return {
          applied: true,
          text,
          line,
          target: target.value,
          status: document.querySelector('.subtitle-status')?.textContent || '',
          meta: document.querySelector('.subtitle-meta')?.textContent || '',
          src: video?.currentSrc || video?.src || '',
          muted: !!video?.muted
        };
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    return {
      applied: false,
      text: document.querySelector('.player-caption')?.textContent || '',
      status: document.querySelector('.subtitle-status')?.textContent || '',
      target: target.value
    };
  })()`);
  console.log('SUBTITLE TRANSLATION', JSON.stringify(translated));
  if (!translated.applied || translated.target !== 'hi' ||
      !translated.meta.includes('translated') || translated.src !== audioBefore.src ||
      translated.muted !== audioBefore.muted) {
    console.error('UI DRIVE FAILED: captions were not machine-translated without changing the audio.',
      JSON.stringify({ translated, audioBefore }));
    process.exit(1);
  }

  // Restore the original English captions.
  await evaluate(`(() => {
    const target = document.querySelector('#subtitle-language');
    if (!target) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(target, 'original');
    target.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await new Promise(resolve => setTimeout(resolve, 500));
  const restoredPreview = await evaluate(`(() => {
    const source = document.querySelector('#subtitle-source');
    return {
      text: document.querySelector('.player-caption')?.textContent || '',
      selected: source?.selectedOptions?.[0]?.textContent?.trim() || '',
      target: document.querySelector('#subtitle-language')?.value || ''
    };
  })()`);
  console.log('SUBTITLE LANGUAGE RESTORED', JSON.stringify(restoredPreview));
  if (!restoredPreview.selected.includes('English') || restoredPreview.target !== 'original' ||
      !restoredPreview.text.includes('Caption inside the kept clip')) {
    console.error('UI DRIVE FAILED: switching back to the original English captions did not work.',
      JSON.stringify(restoredPreview));
    process.exit(1);
  }

  // Video file -> a full-screen continuation placed after the main video.
  await dropFilesOn('.layer-lane', [sample], 0);
  const clipResult = await evaluate(`(async () => {
    for (let i = 0; i < 40; i++) {
      if (document.querySelector('.clip-kind-video')) break;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    const clip = document.querySelector('.audio-clip');
    const lane = document.querySelector('.layer-lane');
    const overlay = document.querySelector('.layer-overlays video');
    const timeText = document.querySelector('.time')?.textContent || '';
    const totalLabel = timeText.split('/').pop().trim();
    const toSeconds = value => {
      const parts = value.split(':').map(Number);
      return parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
    };
    return {
      clips: document.querySelectorAll('.audio-clip').length,
      videoClips: document.querySelectorAll('.clip-kind-video').length,
      overlayVideos: document.querySelectorAll('.layer-overlays video').length,
      clipWidth: clip ? clip.getBoundingClientRect().width : 0,
      laneWidth: lane ? lane.getBoundingClientRect().width : 0,
      overlaySrc: overlay ? overlay.getAttribute('src') : '',
      totalSeconds: toSeconds(totalLabel),
      clipLeftPercent: clip ? parseFloat(clip.style.left) : 0,
      clipTitle: clip ? clip.getAttribute('title') : '',
      summary: document.querySelector('.layer-summary')?.textContent || ''
    };
  })()`);
  console.log('VIDEO LAYER CLIP', JSON.stringify(clipResult));
  if (clipResult.clips !== 1 || clipResult.videoClips !== 1 || clipResult.overlayVideos !== 1 ||
      !clipResult.overlaySrc.includes('sample.mp4')) {
    console.error('UI DRIVE FAILED: dropping a video onto the layer did not create a full-screen clip.');
    process.exit(1);
  }

  // The new video starts where the main video ends, so the timeline grows.
  const clipStart = (clipResult.clipLeftPercent / 100) * clipResult.totalSeconds;
  if (!(clipStart > 19.5) || !(clipResult.totalSeconds > clipStart + 1)) {
    console.error('UI DRIVE FAILED: the second video was not placed after the main video.', JSON.stringify({
      clipStart,
      totalSeconds: clipResult.totalSeconds,
      title: clipResult.clipTitle
    }));
    process.exit(1);
  }

  // Seek inside the second video and confirm it takes over the preview frame
  // while the playhead sits past the end of the main video.
  await pauseTimeline();
  await seekToTime(clipStart + 1.5);
  const extensionState = await evaluate(`(() => {
    const totalText = (document.querySelector('.time')?.textContent || '').split('/').pop().trim();
    const toSeconds = value => {
      const parts = value.split(':').map(Number);
      return parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
    };
    return {
      totalSeconds: toSeconds(totalText),
      covered: !!document.querySelector('.player-video.is-covered'),
      fullFrame: !!document.querySelector('.layer-overlay-media.is-full-frame.is-visible'),
      playheadPercent: parseFloat(document.querySelector('.playhead')?.style.left || '0')
    };
  })()`);
  console.log('SECOND VIDEO PREVIEW', JSON.stringify(extensionState));
  if (!extensionState.covered || !extensionState.fullFrame || !(extensionState.playheadPercent > 50)) {
    console.error('UI DRIVE FAILED: the second video did not take over the preview after the main video.');
    process.exit(1);
  }

  await clickButton('▶');
  await new Promise(resolve => setTimeout(resolve, 900));
  const extensionPlayback = await evaluate(`(() => {
    const overlay = document.querySelector('.layer-overlay-media.is-full-frame');
    const totalText = (document.querySelector('.time')?.textContent || '').split('/')[0].trim();
    const toSeconds = value => {
      const parts = value.split(':').map(Number);
      return parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
    };
    return {
      overlayPaused: overlay ? overlay.paused : null,
      overlayTime: overlay ? overlay.currentTime : 0,
      currentSeconds: toSeconds(totalText),
      playheadPercent: parseFloat(document.querySelector('.playhead')?.style.left || '0')
    };
  })()`);
  console.log('SECOND VIDEO PLAYBACK', JSON.stringify(extensionPlayback));
  if (extensionPlayback.overlayPaused || !(extensionPlayback.overlayTime > 0.1) ||
      !(extensionPlayback.currentSeconds > clipStart) || !(extensionPlayback.playheadPercent > 50)) {
    console.error('UI DRIVE FAILED: the playhead did not continue into the second video.');
    process.exit(1);
  }
  await pauseTimeline();

  // Trim the video clip's right edge in half.
  await dragHandleToRatio('.audio-clip .clip-handle-end', 0.5);
  const trimmedClip = await evaluate(`(() => {
    const clip = document.querySelector('.audio-clip');
    const lane = document.querySelector('.layer-lane');
    return {
      clipWidth: clip ? clip.getBoundingClientRect().width : 0,
      laneWidth: lane ? lane.getBoundingClientRect().width : 0
    };
  })()`);
  console.log('TRIMMED LAYER CLIP', JSON.stringify(trimmedClip));
  if (!(trimmedClip.clipWidth < clipResult.clipWidth * 0.75)) {
    console.error('UI DRIVE FAILED: layer clip trim handle did not shorten the clip.');
    process.exit(1);
  }

  // Image file -> a full-screen still placed after the existing clips.
  await clickButton('+ Add layer');
  await dropFilesOn('.layer-lane', [cover], 1);
  const imageResult = await evaluate(`(async () => {
    for (let i = 0; i < 40; i++) {
      if (document.querySelector('.clip-kind-image')) break;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    const clip = document.querySelector('.clip-kind-image');
    const overlay = document.querySelector('.layer-overlays img');
    const timeText = document.querySelector('.time')?.textContent || '';
    const totalLabel = timeText.split('/').pop().trim();
    const toSeconds = value => {
      const parts = value.split(':').map(Number);
      return parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
    };
    return {
      imageClips: document.querySelectorAll('.clip-kind-image').length,
      overlayImages: document.querySelectorAll('.layer-overlays img').length,
      overlaySrc: overlay ? overlay.getAttribute('src') : '',
      totalSeconds: toSeconds(totalLabel),
      clipLeftPercent: clip ? parseFloat(clip.style.left) : 0,
      clipTitle: clip ? clip.getAttribute('title') : ''
    };
  })()`);
  console.log('IMAGE LAYER CLIP', JSON.stringify(imageResult));
  if (imageResult.imageClips !== 1 || imageResult.overlayImages !== 1 || !imageResult.overlaySrc.includes('cover.png')) {
    console.error('UI DRIVE FAILED: dropping an image onto the layer did not create a full-screen clip.');
    process.exit(1);
  }
  const imageStart = (imageResult.clipLeftPercent / 100) * imageResult.totalSeconds;
  if (!(imageStart > clipStart) || !(imageResult.totalSeconds > imageStart + 1)) {
    console.error('UI DRIVE FAILED: the image was not placed after the existing video.', JSON.stringify({
      imageStart,
      clipStart,
      totalSeconds: imageResult.totalSeconds,
      title: imageResult.clipTitle
    }));
    process.exit(1);
  }

  // Seek into the image and confirm it takes over the preview frame.
  await pauseTimeline();
  await seekToTime(imageStart + 1);
  const imageFullScreen = await evaluate(`({
    covered: !!document.querySelector('.player-video.is-covered'),
    fullFrameImage: !!document.querySelector('.layer-overlays img.is-full-frame.is-visible'),
    visibleVideos: document.querySelectorAll('.layer-overlays video.is-visible').length,
    playheadPercent: parseFloat(document.querySelector('.playhead')?.style.left || '0')
  })`);
  console.log('IMAGE FULL-SCREEN PREVIEW', JSON.stringify(imageFullScreen));
  if (!imageFullScreen.covered || !imageFullScreen.fullFrameImage || imageFullScreen.visibleVideos !== 0 ||
      !(imageFullScreen.playheadPercent > 50)) {
    console.error('UI DRIVE FAILED: the image did not take over the preview after the video.');
    process.exit(1);
  }

  // Audio file -> mixed audio track.
  await clickButton('+ Add layer');
  await dropFilesOn('.layer-lane', [music], 2);
  const audioResult = await evaluate(`(async () => {
    for (let i = 0; i < 40; i++) {
      if (document.querySelector('.audio-mix audio')) break;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    const audio = document.querySelector('.audio-mix audio');
    return {
      layers: document.querySelectorAll('.layer-row').length,
      audioClips: document.querySelectorAll('.clip-kind-audio').length,
      audioElements: document.querySelectorAll('.audio-mix audio').length,
      audioSrc: audio ? audio.getAttribute('src') : ''
    };
  })()`);
  console.log('AUDIO LAYER CLIP', JSON.stringify(audioResult));
  if (audioResult.layers !== 3 || audioResult.audioClips !== 1 || audioResult.audioElements !== 1 ||
      !audioResult.audioSrc.includes('music.m4a')) {
    console.error('UI DRIVE FAILED: dropping audio onto the layer did not create an audio clip.');
    process.exit(1);
  }

  // Layer audio follows the preview inside the main video. The second video is
  // not active yet, so it stays paused until the playhead reaches it.
  await pauseTimeline();
  await seekToTime(4);
  await clickButton('▶');
  const audioPlayback = await evaluate(`(async () => {
    await new Promise(resolve => setTimeout(resolve, 900));
    const video = document.querySelector('.player-video');
    const audio = document.querySelector('.audio-mix audio');
    const overlay = document.querySelector('.layer-overlays video');
    return {
      videoPlaying: video ? !video.paused : false,
      videoTime: video ? video.currentTime : 0,
      audioPaused: audio ? audio.paused : null,
      audioTime: audio ? audio.currentTime : 0,
      overlayPaused: overlay ? overlay.paused : null,
      overlayTime: overlay ? overlay.currentTime : 0
    };
  })()`);
  console.log('LAYER MEDIA SYNC', JSON.stringify(audioPlayback));
  if (!audioPlayback?.videoPlaying || !(audioPlayback.videoTime > 3.5) ||
      audioPlayback.audioPaused || !(audioPlayback.audioTime > 0.1) ||
      audioPlayback.overlayPaused !== true) {
    console.error('UI DRIVE FAILED: layer media did not follow the preview timeline.');
    process.exit(1);
  }
  await pauseTimeline();

  // Closing the window must warn about unsaved work instead of quitting.
  const closePrompt = await evaluate(`(async () => {
    window.close();
    for (let i = 0; i < 40; i++) {
      if (document.querySelector('.modal-head h2')?.textContent.includes('before closing')) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const title = document.querySelector('.modal-head h2')?.textContent || '';
    const buttons = [...document.querySelectorAll('.modal-footer .btn')].map(b => b.textContent.trim());
    [...document.querySelectorAll('.modal-footer .btn')].find(b => b.textContent.trim() === 'Cancel')?.click();
    return { title, buttons };
  })()`);
  console.log('CLOSE PROMPT', JSON.stringify(closePrompt));
  if (!/before closing/i.test(closePrompt.title) ||
      !closePrompt.buttons.some(b => /Don.t save/i.test(b)) ||
      !closePrompt.buttons.some(b => b.includes('Save project'))) {
    console.error('UI DRIVE FAILED: closing the window did not show the save warning.');
    process.exit(1);
  }
  await new Promise(resolve => setTimeout(resolve, 200));

  // Starting a new project while dirty must show the same save warning.
  const newProjectPrompt = await evaluate(`(async () => {
    [...document.querySelectorAll('.menu-trigger')].find(b => b.textContent.includes('File'))?.click();
    await new Promise(resolve => setTimeout(resolve, 60));
    [...document.querySelectorAll('.menu-item')].find(b => b.textContent.includes('New Project'))?.click();
    for (let i = 0; i < 20; i++) {
      if (document.querySelector('.modal-head h2')?.textContent.includes('new project')) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const title = document.querySelector('.modal-head h2')?.textContent || '';
    [...document.querySelectorAll('.modal-footer .btn')].find(b => b.textContent.trim() === 'Cancel')?.click();
    return { title };
  })()`);
  console.log('NEW PROJECT PROMPT', JSON.stringify(newProjectPrompt));
  if (!/new project/i.test(newProjectPrompt.title)) {
    console.error('UI DRIVE FAILED: New Project did not warn about unsaved work.');
    process.exit(1);
  }

  const screenshot = await send('Page.captureScreenshot', { format: 'png' });
  const data = screenshot.result?.data;
  if (data) {
    fs.writeFileSync(shotPath, Buffer.from(data, 'base64'));
    console.log('SCREENSHOT', shotPath);
  }

  ws.close();
  console.log('UI DRIVE PASSED');
}

main().catch(error => { console.error('UI DRIVE FAILED', error); process.exit(1); });
