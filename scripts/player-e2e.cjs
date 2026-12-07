/**
 * Verifies the custom media protocol and autoplay behavior in the real window:
 * the preview <video> must load the local file and advance without a click.
 *
 * Run after `npm run build`: npx electron scripts/player-e2e.cjs
 */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

require('../dist-electron/main/index.js');

const sample = path.join(os.tmpdir(), 'thumbnail-studio-test', 'sample.mp4');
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
    const result = await win.webContents.executeJavaScript(`(async () => {
      const src = window.studio.mediaUrl(${JSON.stringify(sample)});
      const video = document.createElement('video');
      video.src = src;
      video.muted = true;
      video.playsInline = true;
      video.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;';
      document.body.appendChild(video);

      const loaded = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('metadata timeout')), 10000);
        video.addEventListener('loadedmetadata', () => { clearTimeout(timer); resolve(true); }, { once: true });
        video.addEventListener('error', () => { clearTimeout(timer); reject(new Error('video error: ' + (video.error && video.error.message))); }, { once: true });
      });

      await video.play();
      await new Promise(resolve => setTimeout(resolve, 2500));
      return {
        loaded,
        duration: video.duration,
        currentTime: video.currentTime,
        paused: video.paused,
        readyState: video.readyState,
        mediaUrl: src
      };
    })()`);

    console.log('PLAYER STATE', JSON.stringify(result));
    if (!result.loaded) throw new Error('Video metadata did not load.');
    if (!(result.duration > 19)) throw new Error('Unexpected duration; range/protocol may be broken.');
    if (result.paused || !(result.currentTime > 0.5)) throw new Error('Preview did not autoplay.');
    console.log('PLAYER TEST PASSED');
    app.exit(0);
  } catch (error) {
    console.error('PLAYER TEST FAILED', error);
    app.exit(1);
  }
});
