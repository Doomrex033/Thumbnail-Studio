import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { app } from 'electron';
import { assetRoot } from './util/assets';
import type { UpdateInfo, UpdateProgress } from '../shared/types';

/** Official GitHub release channel. The app never uploads media here. */
export const UPDATE_REPO = 'Doomrex033/Thumbnail-Studio';
export const RELEASE_API = `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`;
export const RELEASE_PAGE = `https://github.com/${UPDATE_REPO}/releases/latest`;
export const UPDATE_DOWNLOAD_PREFIX = `https://github.com/${UPDATE_REPO}/releases/download/`;
const USER_AGENT = 'Thumbnail-Studio-Updater';
const METADATA_TIMEOUT_MS = 12000;

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

interface GithubAsset {
  name: string;
  browser_download_url: string;
  size?: number;
}

interface GithubRelease {
  tag_name?: string;
  body?: string;
  html_url?: string;
  assets?: GithubAsset[];
}

interface LatestYml {
  version?: string;
  sha512?: string;
  size?: number;
  path?: string;
}

let pendingInstaller = '';
let pendingQuitListener: (() => void) | null = null;

export function compareVersions(left: string, right: string): number {
  const parts = (value: string) => String(value || '0')
    .replace(/^v/i, '')
    .split(/[.+-]/)
    .slice(0, 3)
    .map(part => Number.parseInt(part, 10) || 0);
  const a = parts(left);
  const b = parts(right);
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
}

function normalizeVersion(value: string | undefined, fallback: string): string {
  const match = String(value || '').match(/\d+(?:\.\d+){1,3}/);
  return match ? match[0] : fallback;
}

function topValue(text: string, key: string): string {
  const match = text.match(new RegExp(`^${key}:\\s*(.+)$`, 'm'));
  return match ? match[1].trim().replace(/^['"]|['"]$/g, '') : '';
}

/** Reads electron-builder's latest.yml without a YAML dependency. */
export function parseLatestYml(text: string): LatestYml {
  const sizeMatch = text.match(/^\s+size:\s*(\d+)\s*$/m) ?? text.match(/^size:\s*(\d+)\s*$/m);
  return {
    version: topValue(text, 'version'),
    sha512: topValue(text, 'sha512'),
    size: sizeMatch ? Number(sizeMatch[1]) : undefined,
    path: topValue(text, 'path') || topValue(text, 'url')
  };
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function fetchWithTimeout(url: string, init: RequestInit, fetchImpl: FetchLike, timeoutMs = METADATA_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Offline fallback: the release manifest shipped with this build. */
export async function getBundledUpdateInfo(currentVersion: string): Promise<UpdateInfo> {
  let manifest: { version?: string; notes?: string; downloadUrl?: string } = {};
  try {
    manifest = JSON.parse(await readFile(path.join(assetRoot(), 'app', 'latest.json'), 'utf8'));
  } catch {
    // A missing manifest simply means this is the newest bundled build.
  }
  const latestVersion = normalizeVersion(manifest.version, currentVersion);
  return {
    currentVersion,
    latestVersion,
    upToDate: compareVersions(currentVersion, latestVersion) >= 0,
    notes: manifest.notes || 'You are running the newest offline release of Thumbnail Studio.',
    downloadUrl: manifest.downloadUrl || '',
    installerUrl: '',
    installerName: '',
    sha512: '',
    size: 0,
    checkedAt: new Date().toISOString(),
    offline: true,
    source: 'bundled'
  };
}

/**
 * Checks the official GitHub release for a newer build. `fetchImpl` is
 * injectable so the whole flow can be tested without a network connection.
 */
export async function checkOnlineUpdates(currentVersion: string, fetchImpl: FetchLike = fetch): Promise<UpdateInfo> {
  const releaseResponse = await fetchWithTimeout(RELEASE_API, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/vnd.github+json' }
  }, fetchImpl);
  if (!releaseResponse.ok) throw new Error(`Release check failed (${releaseResponse.status}).`);

  const release = await releaseResponse.json() as GithubRelease;
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const tag = String(release.tag_name || '');
  const latestVersion = normalizeVersion(tag || release.tag_name, currentVersion);
  const notes = String(release.body || '').trim().slice(0, 1800) ||
    'A newer Thumbnail Studio build is available.';

  let sha512 = '';
  let size = 0;
  let installerName = '';
  const ymlAsset = assets.find(asset => asset.name.toLowerCase() === 'latest.yml');
  if (ymlAsset) {
    const ymlResponse = await fetchWithTimeout(ymlAsset.browser_download_url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/plain,*/*' }
    }, fetchImpl);
    if (ymlResponse.ok) {
      // The release tag is authoritative for the version; latest.yml supplies
      // the installer name, size and published checksum.
      const yml = parseLatestYml(await ymlResponse.text());
      sha512 = yml.sha512 || '';
      size = Number(yml.size) || 0;
      installerName = yml.path || '';
    }
  }

  if (!installerName) {
    const exe = assets.find(asset => /\.exe$/i.test(asset.name) && /setup/i.test(asset.name)) ||
      assets.find(asset => /\.exe$/i.test(asset.name));
    installerName = exe?.name || '';
  }
  const installerAsset = assets.find(asset => asset.name.toLowerCase() === installerName.toLowerCase());
  const installerUrl = installerAsset?.browser_download_url ||
    (tag && installerName ? `${UPDATE_DOWNLOAD_PREFIX}${encodeURIComponent(tag)}/${encodeURIComponent(installerName)}` : '');

  return {
    currentVersion,
    latestVersion,
    upToDate: compareVersions(currentVersion, latestVersion) >= 0,
    notes,
    downloadUrl: release.html_url || RELEASE_PAGE,
    installerUrl,
    installerName,
    sha512,
    size,
    checkedAt: new Date().toISOString(),
    offline: false,
    source: 'github'
  };
}

/**
 * Downloads the installer into the app's userData folder and verifies the
 * sha512 published in latest.yml before it can be installed.
 */
export async function downloadUpdate(
  info: UpdateInfo,
  onProgress?: (progress: UpdateProgress) => void,
  fetchImpl: FetchLike = fetch,
  targetDir?: string
): Promise<string> {
  if (!info.installerUrl || !info.installerUrl.startsWith(UPDATE_DOWNLOAD_PREFIX)) {
    throw new Error('The update installer must come from the official release page.');
  }
  const name = path.basename(info.installerName || decodeURIComponent(new URL(info.installerUrl).pathname));
  if (!/\.exe$/i.test(name)) throw new Error('That update file is not a Windows installer.');

  const directory = targetDir || path.join(app.getPath('userData'), 'updates');
  await mkdir(directory, { recursive: true });
  const finalPath = path.join(directory, name);
  const partPath = `${finalPath}.part`;
  await rm(partPath, { force: true });

  const response = await fetchImpl(info.installerUrl, { headers: { 'User-Agent': USER_AGENT } });
  if (!response.ok) throw new Error(`Update download failed (${response.status}).`);
  if (!response.body) throw new Error('The update download returned no data.');

  const handle = await open(partPath, 'w');
  let received = 0;
  let lastPercent = -1;
  try {
    for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
      const buffer = Buffer.from(chunk);
      if (!buffer.length) continue;
      await handle.write(buffer);
      received += buffer.length;
      if (info.size > 0) {
        const percent = Math.min(99, Math.floor((received / info.size) * 100));
        if (percent !== lastPercent) {
          lastPercent = percent;
          onProgress?.({
            stage: 'downloading',
            percent,
            detail: `${formatBytes(received)} / ${formatBytes(info.size)}`
          });
        }
      }
    }
  } finally {
    await handle.close();
  }

  if (info.size > 0 && received !== info.size) {
    await rm(partPath, { force: true });
    throw new Error(`The download was incomplete (${formatBytes(received)} of ${formatBytes(info.size)}).`);
  }

  onProgress?.({ stage: 'verifying', percent: 99, detail: 'Checking the published checksum…' });
  if (info.sha512) {
    const hash = createHash('sha512');
    for await (const chunk of createReadStream(partPath)) hash.update(chunk);
    const expected = info.sha512.replace(/\s/g, '');
    if (hash.digest('base64') !== expected) {
      await rm(partPath, { force: true });
      throw new Error('The update failed its checksum check. Nothing was installed.');
    }
  }

  await rename(partPath, finalPath);
  pendingInstaller = finalPath;
  onProgress?.({ stage: 'ready', percent: 100, detail: 'Update is ready to install.' });
  return finalPath;
}

/**
 * Starts the NSIS installer silently after the app exits. An in-place update
 * keeps installed media engines, projects, settings and saved API keys.
 */
export function installUpdate(): boolean {
  if (!pendingInstaller || !existsSync(pendingInstaller)) {
    throw new Error('Download the update before installing it.');
  }
  const installer = pendingInstaller;
  const launch = () => {
    try {
      const child = spawn(installer, ['/S'], { detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
      pendingInstaller = '';
      pendingQuitListener = null;
    } catch (error) {
      console.error('Could not start the installer:', error);
    }
  };

  const electronApp = typeof app === 'object' && app ? app : undefined;
  if (!electronApp) {
    launch();
    return true;
  }
  // If a save prompt cancels the quit, clicking Install again replaces the
  // pending listener instead of spawning two installers.
  if (pendingQuitListener) electronApp.removeListener('will-quit', pendingQuitListener);
  pendingQuitListener = launch;
  electronApp.once('will-quit', launch);
  setImmediate(() => electronApp.quit());
  return true;
}
