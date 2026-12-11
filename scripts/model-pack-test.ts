/**
 * Offline model-pack import tests. Uses tiny fake GGUF files.
 *
 * Run: npx tsx scripts/model-pack-test.ts
 */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  chooseModelForMemory,
  findModelPack,
  importModelPackFromPath,
  listModelPacks,
  removeModelPack,
  sanitizeModelId
} from '../src/main/ai/models';

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

function fakeGguf(payload = 'not-a-real-model'): Buffer {
  return Buffer.concat([Buffer.from([0x47, 0x47, 0x55, 0x46]), Buffer.from(payload)]);
}

async function main(): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'thumbstudio-models-'));
  const work = await mkdtemp(path.join(os.tmpdir(), 'thumbstudio-pack-'));
  try {
    const modelBytes = fakeGguf('tiny-qwen-pack');
    const sha256 = createHash('sha256').update(modelBytes).digest('hex');
    const packDir = path.join(work, 'pack');
    await mkdir(packDir, { recursive: true });
    await writeFile(path.join(packDir, 'model.gguf'), modelBytes);
    await writeFile(path.join(packDir, 'manifest.json'), JSON.stringify({
      id: 'test-pack',
      name: 'Test Pack',
      version: '1.0.0',
      quantization: 'Q4_K_M',
      context: 8192,
      license: 'MIT',
      files: [{ name: 'model.gguf', bytes: modelBytes.length, sha256 }]
    }));

    const imported = await importModelPackFromPath(packDir, { root });
    expect(imported.id === 'test-pack', 'Manifest id should be used.');
    expect(imported.sha256 === sha256, 'Installed hash should match the source.');
    expect(exists(path.join(root, 'test-pack', 'model.gguf')), 'Model file should be installed.');
    expect((await readFile(path.join(root, 'test-pack', 'manifest.json'), 'utf8')).includes('Test Pack'),
      'Installed manifest should be rewritten with verified data.');

    const listed = await listModelPacks(root);
    expect(listed.length === 1 && listed[0].id === 'test-pack', 'Installed pack should be listed.');
    expect((await findModelPack('test-pack', root))?.context === 8192, 'Find should return manifest metadata.');

    // Wrong SHA is rejected and leaves nothing behind.
    const badShaDir = path.join(work, 'bad-sha');
    await mkdir(badShaDir, { recursive: true });
    await writeFile(path.join(badShaDir, 'model.gguf'), modelBytes);
    await writeFile(path.join(badShaDir, 'manifest.json'), JSON.stringify({
      id: 'bad-sha',
      name: 'Bad SHA',
      files: [{ name: 'model.gguf', bytes: modelBytes.length, sha256: '0'.repeat(64) }]
    }));
    let failed = false;
    try {
      await importModelPackFromPath(badShaDir, { root });
    } catch {
      failed = true;
    }
    expect(failed, 'A wrong SHA-256 must be rejected.');
    expect(!(await exists(path.join(root, 'bad-sha'))), 'A rejected pack must not leave a folder.');

    // Wrong magic is rejected.
    const badMagicDir = path.join(work, 'bad-magic');
    await mkdir(badMagicDir, { recursive: true });
    await writeFile(path.join(badMagicDir, 'model.gguf'), Buffer.from('NOPE-not-gguf'));
    failed = false;
    try {
      await importModelPackFromPath(path.join(badMagicDir, 'model.gguf'), { root });
    } catch {
      failed = true;
    }
    expect(failed, 'A non-GGUF file must be rejected.');

    // Declared size mismatch is rejected.
    const badSizeDir = path.join(work, 'bad-size');
    await mkdir(badSizeDir, { recursive: true });
    await writeFile(path.join(badSizeDir, 'model.gguf'), modelBytes);
    await writeFile(path.join(badSizeDir, 'manifest.json'), JSON.stringify({
      id: 'bad-size',
      name: 'Bad size',
      files: [{ name: 'model.gguf', bytes: modelBytes.length + 1, sha256 }]
    }));
    failed = false;
    try {
      await importModelPackFromPath(badSizeDir, { root });
    } catch {
      failed = true;
    }
    expect(failed, 'A declared-size mismatch must be rejected.');

    // A bare .gguf file synthesizes a manifest.
    const bareFile = path.join(work, 'Qwen3-1.7B-Q4_K_M.gguf');
    await writeFile(bareFile, modelBytes);
    const bare = await importModelPackFromPath(bareFile, { root });
    expect(bare.id.includes('qwen3'), `Bare GGUF id should come from the filename, got ${bare.id}.`);
    expect((await listModelPacks(root)).length === 2, 'Both packs should be listed.');

    // Removal deletes the folder.
    expect(await removeModelPack('test-pack', root), 'Removal should report success.');
    expect(!(await exists(path.join(root, 'test-pack'))), 'Removed pack directory should be gone.');
    expect((await listModelPacks(root)).length === 1, 'Only the bare pack should remain.');

    // Id sanitization is stable and safe.
    expect(sanitizeModelId('../../Qwen 3!') === 'qwen-3', 'Model ids should be sanitized.');

    // Low-RAM machines downgrade a 4B-class pack to the smallest pack that fits.
    const fakePacks = [
      { id: 'qwen3-1.7b', name: 'Qwen3 1.7B', path: '', sizeBytes: 1_100_000_000, context: 8192, license: 'Apache-2.0', sha256: '', installedAt: '' },
      { id: 'qwen3-4b', name: 'Qwen3 4B', path: '', sizeBytes: 2_500_000_000, context: 8192, license: 'Apache-2.0', sha256: '', installedAt: '' }
    ];
    const lowRam = chooseModelForMemory(fakePacks, 'qwen3-4b', 8 * 1024 ** 3);
    expect(lowRam?.pack.id === 'qwen3-1.7b' && lowRam.downgradedFrom?.id === 'qwen3-4b',
      'A 4B pack must downgrade to the smallest pack under 12 GB of RAM.');
    const highRam = chooseModelForMemory(fakePacks, 'qwen3-4b', 32 * 1024 ** 3);
    expect(highRam?.pack.id === 'qwen3-4b' && highRam.downgradedFrom === null,
      'A 4B pack must load normally with enough RAM.');
    const smallOnLowRam = chooseModelForMemory(fakePacks, 'qwen3-1.7b', 8 * 1024 ** 3);
    expect(smallOnLowRam?.pack.id === 'qwen3-1.7b' && smallOnLowRam.downgradedFrom === null,
      'A small pack must never be downgraded.');
    const onlyLarge = chooseModelForMemory([fakePacks[1]], 'qwen3-4b', 8 * 1024 ** 3);
    expect(onlyLarge?.pack.id === 'qwen3-4b' && onlyLarge.downgradedFrom === null,
      'With no smaller pack installed, the requested pack must still be returned.');

    console.log('MODEL PACK TEST PASSED');
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
