import { existsSync } from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

/**
 * Root folder that contains the bundled `assets` directory. In a packaged app
 * the assets live next to the asar under `resources`; during development they
 * are found relative to the app or working directory.
 */
export function assetRoot(): string {
  // `electron` is a real app object inside Electron, but resolves to a path
  // string when this module is imported by a plain Node script (the feature
  // demo generator), so resolve roots defensively.
  const electronApp = typeof app === 'object' && app ? app : undefined;
  if (electronApp?.isPackaged) return process.resourcesPath;

  const roots: string[] = [];
  try {
    const appPath = electronApp?.getAppPath?.();
    if (appPath) roots.push(appPath);
  } catch {
    // Fall through to the working-directory roots below.
  }
  roots.push(process.cwd(), path.join(__dirname, '..', '..'));
  for (const root of roots) {
    if (existsSync(path.join(root, 'assets'))) return root;
  }
  return roots[0];
}
