/**
 * Starts the packaged Windows build, drives the visible UI over CDP, saves a
 * screenshot, then shuts the app down again.
 *
 * Usage: node scripts/packaged-ui-test.cjs [port] [screenshot]
 */
const { spawn, spawnSync } = require('node:child_process');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const port = Number(process.argv[2] || 9228);
const screenshot = process.argv[3] || path.join(os.tmpdir(), 'thumbnail-studio-ui.png');
const exe = path.join(__dirname, '..', 'release', 'win-unpacked', 'Thumbnail Studio.exe');

function canReachDevtools() {
  return new Promise(resolve => {
    const request = http.get(
      { host: '127.0.0.1', port, path: '/json/list', timeout: 1500 },
      response => {
        response.resume();
        resolve(response.statusCode === 200);
      }
    );
    request.on('timeout', () => {
      request.destroy();
      resolve(false);
    });
    request.on('error', () => resolve(false));
  });
}

async function waitForDevtools(app) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (app.exitCode !== null) {
      throw new Error(`Packaged app exited before DevTools opened (code ${app.exitCode}).`);
    }
    if (await canReachDevtools()) return;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error('Packaged app did not open its DevTools port.');
}

function run(command, args) {
  return new Promise(resolve => {
    const child = spawn(command, args, { stdio: 'inherit' });
    child.on('error', error => {
      console.error(error);
      resolve(1);
    });
    child.on('close', code => resolve(code ?? 1));
  });
}

async function main() {
  const app = spawn(exe, [`--remote-debugging-port=${port}`], {
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let appErrors = '';
  app.stderr.on('data', chunk => { appErrors += chunk.toString(); });

  try {
    await waitForDevtools(app);
    const code = await run(process.execPath, [
      path.join(__dirname, 'cdp-ui-test.cjs'), String(port), screenshot
    ]);
    if (code !== 0 && appErrors.trim()) {
      console.error('APP STDERR');
      console.error(appErrors.trim());
    }
    process.exitCode = code;
  } finally {
    if (app.exitCode === null) {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        app.kill('SIGTERM');
      }
    }
  }
}

main().catch(error => {
  console.error('PACKAGED UI TEST FAILED', error);
  process.exit(1);
});
