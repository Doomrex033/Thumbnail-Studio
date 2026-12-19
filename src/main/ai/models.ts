import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { modelsRoot } from '../util/paths';
import type { ModelPackInfo } from '../../shared/types';

/**
 * Offline local model packs. A pack is a folder under `%LOCALAPPDATA%\Thumbnail Studio\
 * models\<id>` containing `manifest.json` and a `.gguf` model file. Import copies the
 * file atomically, verifies size + SHA-256 + GGUF magic, and never touches the
 * network. Any GGUF that the bundled llama.cpp runtime can run is accepted.
 */

const GGUF_MAGIC = Buffer.from([0x47, 0x47, 0x55, 0x46]); // "GGUF"

interface ManifestFile {
  name: string;
  bytes?: number;
  sha256?: string;
}

interface Manifest {
  id?: string;
  name?: string;
  version?: string;
  quantization?: string;
  context?: number;
  license?: string;
  minAppVersion?: string;
  files?: ManifestFile[];
}

export class ModelPackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelPackError';
  }
}

export function sanitizeModelId(value: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 80);
  if (!cleaned) throw new ModelPackError('The model name does not contain a usable id.');
  return cleaned;
}

function modelNameFromFile(fileName: string): string {
  return path
    .parse(fileName)
    .name
    .replace(/[-_]+/g, ' ')
    .replace(/\b(gguf|q\d[_a-z0-9]*|iq\d[_a-z0-9]*|instruct|chat|hf)\b/gi, match => match.toUpperCase())
    .replace(/\s+/g, ' ')
    .trim() || 'Local model';
}

async function hashFile(filePath: string, onChunk?: (bytes: number) => void): Promise<{ sha256: string; bytes: number }> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    let bytes = 0;
    const stream = createReadStream(filePath);
    stream.on('data', chunk => {
      hash.update(chunk);
      bytes += chunk.length;
      onChunk?.(chunk.length);
    });
    stream.on('error', reject);
    stream.on('end', () => resolve({ sha256: hash.digest('hex'), bytes }));
  });
}

async function assertGguf(filePath: string): Promise<void> {
  const handle = await open(filePath, 'r');
  try {
    const head = Buffer.alloc(4);
    const { bytesRead } = await handle.read(head, 0, 4, 0);
    if (bytesRead < 4 || !head.equals(GGUF_MAGIC)) {
      throw new ModelPackError('This file is not a GGUF model. Download a .gguf model pack and try again.');
    }
  } finally {
    await handle.close();
  }
}

function normalizeManifest(raw: string): Manifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ModelPackError('The model pack manifest.json is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new ModelPackError('The model pack manifest.json is empty.');
  }
  return parsed as Manifest;
}

async function copyAndHash(source: string, destination: string): Promise<{ sha256: string; bytes: number }> {
  await mkdir(path.dirname(destination), { recursive: true });
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    let bytes = 0;
    const input = createReadStream(source);
    const output = createWriteStream(destination);
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      input.destroy();
      output.destroy();
      reject(error);
    };
    input.on('error', fail);
    output.on('error', fail);
    input.on('data', chunk => {
      hash.update(chunk);
      bytes += chunk.length;
    });
    input.pipe(output);
    output.on('finish', () => {
      if (settled) return;
      settled = true;
      resolve({ sha256: hash.digest('hex'), bytes });
    });
  });
}

export interface ImportOptions {
  /** Root that contains one folder per model pack. */
  root?: string;
  onProgress?: (stage: string, percent: number) => void;
}

/** Import a single `.gguf` file or a folder that contains a GGUF model. */
export async function importModelPackFromPath(
  sourcePath: string,
  options: ImportOptions = {}
): Promise<ModelPackInfo> {
  const root = options.root ?? modelsRoot();
  const info = await stat(sourcePath).catch(() => null);
  if (!info) throw new ModelPackError('The selected model pack could not be found.');

  let ggufSource = sourcePath;
  let manifest: Manifest = {};

  if (info.isDirectory()) {
    const entries = await readdir(sourcePath);
    const modelEntry = entries.find(entry => entry.toLowerCase().endsWith('.gguf'));
    if (!modelEntry) throw new ModelPackError('The folder does not contain a .gguf model file.');
    ggufSource = path.join(sourcePath, modelEntry);
    if (entries.includes('manifest.json')) {
      manifest = normalizeManifest(await readFile(path.join(sourcePath, 'manifest.json'), 'utf8'));
    }
  } else if (!sourcePath.toLowerCase().endsWith('.gguf')) {
    throw new ModelPackError('Choose a .gguf model file or a folder containing manifest.json and model.gguf.');
  }

  const sourceName = path.basename(ggufSource);
  const id = sanitizeModelId(manifest.id ?? path.parse(sourceName).name);
  const modelName = (manifest.name || modelNameFromFile(sourceName)).trim();
  const files = manifest.files ?? [];
  const declared = files.find(file => file.name.toLowerCase().endsWith('.gguf')) ?? files[0];
  const context = Number.isFinite(Number(manifest.context)) && Number(manifest.context) > 0
    ? Math.trunc(Number(manifest.context))
    : 8192;

  options.onProgress?.('Checking model file…', 5);
  await assertGguf(ggufSource);

  const targetDir = path.join(root, id);
  const tempFile = path.join(root, `.${id}-${process.pid}-${Date.now()}.tmp`);
  await mkdir(root, { recursive: true });

  try {
    options.onProgress?.('Copying model…', 12);
    const copied = await copyAndHash(ggufSource, tempFile);

    if (declared?.sha256 && declared.sha256.toLowerCase() !== copied.sha256) {
      throw new ModelPackError('The model checksum does not match its manifest. The download may be incomplete.');
    }
    if (declared?.bytes && Number(declared.bytes) !== copied.bytes) {
      throw new ModelPackError('The model size does not match its manifest. The download may be incomplete.');
    }

    options.onProgress?.('Installing model pack…', 92);
    await rm(targetDir, { recursive: true, force: true });
    await mkdir(targetDir, { recursive: true });
    const modelPath = path.join(targetDir, 'model.gguf');
    await rename(tempFile, modelPath);

    const installedManifest = {
      id,
      name: modelName,
      version: manifest.version ?? '1.0.0',
      quantization: manifest.quantization ?? 'unknown',
      context,
      license: manifest.license ?? 'See pack license',
      minAppVersion: manifest.minAppVersion ?? '0.4.0',
      files: [{ name: 'model.gguf', bytes: copied.bytes, sha256: copied.sha256 }]
    };
    await writeFile(path.join(targetDir, 'manifest.json'), JSON.stringify(installedManifest, null, 2), 'utf8');

    options.onProgress?.('Model installed.', 100);
    return {
      id,
      name: modelName,
      path: modelPath,
      sizeBytes: copied.bytes,
      context,
      license: installedManifest.license,
      sha256: copied.sha256,
      installedAt: new Date().toISOString()
    };
  } catch (error) {
    await rm(tempFile, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function readPack(dir: string): Promise<ModelPackInfo | null> {
  try {
    const entries = await readdir(dir);
    const modelName = entries.find(entry => entry.toLowerCase().endsWith('.gguf'));
    if (!modelName) return null;
    const modelPath = path.join(dir, modelName);
    const info = await stat(modelPath);
    const manifestPath = path.join(dir, 'manifest.json');
    const manifest = await readFile(manifestPath, 'utf8')
      .then(normalizeManifest)
      .catch(() => ({} as Manifest));
    const declared = (manifest.files ?? []).find(file => file.name.toLowerCase().endsWith('.gguf'));
    return {
      id: path.basename(dir),
      name: (manifest.name || modelNameFromFile(modelName)).trim(),
      path: modelPath,
      sizeBytes: info.size,
      context: Number(manifest.context) > 0 ? Math.trunc(Number(manifest.context)) : 8192,
      license: manifest.license ?? 'See pack license',
      sha256: declared?.sha256 ?? '',
      installedAt: info.mtime.toISOString()
    };
  } catch {
    return null;
  }
}

export async function listModelPacks(root = modelsRoot()): Promise<ModelPackInfo[]> {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    const packs = await Promise.all(
      entries
        .filter(entry => entry.isDirectory())
        .map(entry => readPack(path.join(root, entry.name)))
    );
    return packs
      .filter((pack): pack is ModelPackInfo => Boolean(pack))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

export async function removeModelPack(id: string, root = modelsRoot()): Promise<boolean> {
  const safe = sanitizeModelId(id);
  const target = path.join(root, safe);
  // Never allow a path traversal even if sanitizeModelId changes later.
  if (path.resolve(path.dirname(target)) !== path.resolve(root)) {
    throw new ModelPackError('Invalid model id.');
  }
  try {
    await rm(target, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

export async function findModelPack(id: string, root = modelsRoot()): Promise<ModelPackInfo | null> {
  const packs = await listModelPacks(root);
  return packs.find(pack => pack.id === id) ?? null;
}

/** Heuristic: models above this size are treated as "large" for low-RAM safety. */
export const HIGH_MEMORY_MODEL_BYTES = 2_000_000_000;
/** Below this much RAM, prefer a smaller installed model over a large one. */
export const MIN_HIGH_MEMORY_RAM = 12 * 1024 ** 3;

export interface ModelMemoryChoice {
  pack: ModelPackInfo;
  /** Set when a large pack was requested on a low-memory machine. */
  downgradedFrom: ModelPackInfo | null;
}

/**
 * Pick the pack to load. On low-RAM machines, a large model is downgraded to
 * the smallest installed model, so the assistant still works instead of
 * swapping the whole PC to death.
 */
export function chooseModelForMemory(
  packs: ModelPackInfo[],
  requestedId: string | undefined,
  totalMemoryBytes: number
): ModelMemoryChoice | null {
  if (!packs.length) return null;
  const requested = packs.find(pack => pack.id === requestedId) ?? packs[0];
  if (totalMemoryBytes >= MIN_HIGH_MEMORY_RAM || requested.sizeBytes < HIGH_MEMORY_MODEL_BYTES) {
    return { pack: requested, downgradedFrom: null };
  }
  const fallback = packs
    .filter(pack => pack.id !== requested.id && pack.sizeBytes < HIGH_MEMORY_MODEL_BYTES)
    .sort((a, b) => a.sizeBytes - b.sizeBytes)[0];
  return fallback
    ? { pack: fallback, downgradedFrom: requested }
    : { pack: requested, downgradedFrom: null };
}
