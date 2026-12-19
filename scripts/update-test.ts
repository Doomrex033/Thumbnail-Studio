import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  checkOnlineUpdates,
  compareVersions,
  downloadUpdate,
  parseLatestYml,
  UPDATE_DOWNLOAD_PREFIX
} from '../src/main/update';
import type { UpdateProgress } from '../src/shared/types';

const installer = Buffer.from('Thumbnail Studio fake installer bytes for the offline updater test');
const sha512 = createHash('sha512').update(installer).digest('base64');
const installerName = 'Thumbnail-Studio-Setup-0.4.1.exe';
const installerUrl = `${UPDATE_DOWNLOAD_PREFIX}v0.4.1/${installerName}`;
const yml = [
  'version: 0.4.1',
  'files:',
  `  - url: ${installerName}`,
  `    sha512: ${sha512}`,
  `    size: ${installer.length}`,
  `path: ${installerName}`,
  `sha512: ${sha512}`,
  "releaseDate: '2026-12-15T00:00:00.000Z'",
  ''
].join('\n');

const release = {
  tag_name: 'v0.4.1',
  body: 'In-app updates and vertical short preview.',
  html_url: 'https://github.com/Doomrex033/Thumbnail-Studio/releases/tag/v0.4.1',
  assets: [
    {
      name: 'latest.yml',
      browser_download_url: 'https://github.com/Doomrex033/Thumbnail-Studio/releases/download/v0.4.1/latest.yml'
    },
    { name: installerName, browser_download_url: installerUrl }
  ]
};

function jsonResponse(value: unknown, status = 200): any {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => value,
    text: async () => JSON.stringify(value)
  };
}

function textResponse(value: string): any {
  return { ok: true, status: 200, text: async () => value };
}

function downloadResponse(buffer: Buffer): any {
  return {
    ok: true,
    status: 200,
    headers: { get: () => String(buffer.length) },
    body: (async function* () {
      yield buffer.subarray(0, 20);
      yield buffer.subarray(20);
    })()
  };
}

const fakeFetch = (async (url: string) => {
  if (url.includes('/releases/latest')) return jsonResponse(release);
  if (url.endsWith('latest.yml')) return textResponse(yml);
  if (url === installerUrl) return downloadResponse(installer);
  throw new Error(`Unexpected URL: ${url}`);
}) as typeof fetch;

async function main() {
  assert.ok(compareVersions('0.4.1', '0.4.0') > 0);
  assert.equal(compareVersions('0.4.0', '0.4.0'), 0);
  const parsed = parseLatestYml(yml);
  assert.equal(parsed.version, '0.4.1');
  assert.equal(parsed.path, installerName);
  assert.equal(parsed.size, installer.length);
  assert.equal(parsed.sha512, sha512);

  const info = await checkOnlineUpdates('0.4.0', fakeFetch);
  assert.equal(info.upToDate, false);
  assert.equal(info.latestVersion, '0.4.1');
  assert.equal(info.installerUrl, installerUrl);
  assert.equal(info.sha512, sha512);
  assert.equal(info.source, 'github');
  assert.equal(info.offline, false);

  const current = await checkOnlineUpdates('0.4.1', fakeFetch);
  assert.equal(current.upToDate, true);

  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'thumbnail-update-test-'));
  try {
    const progress: UpdateProgress[] = [];
    const downloaded = await downloadUpdate(info, entry => progress.push(entry), fakeFetch, tempDir);
    assert.equal(path.basename(downloaded), installerName);
    const bytes = await readFile(downloaded);
    assert.equal(createHash('sha512').update(bytes).digest('base64'), sha512);
    assert.equal(progress.at(-1)?.stage, 'ready');
    assert.equal(progress.at(-1)?.percent, 100);

    await assert.rejects(
      downloadUpdate({ ...info, installerUrl: 'https://evil.example/setup.exe' }, undefined, fakeFetch, tempDir),
      /official release page/
    );
    await assert.rejects(
      downloadUpdate({ ...info, sha512: 'not-a-real-checksum' }, undefined, fakeFetch, tempDir),
      /checksum/
    );
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }

  console.log('IN-APP UPDATE TEST PASSED');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
