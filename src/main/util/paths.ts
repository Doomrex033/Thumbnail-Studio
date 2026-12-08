import os from 'node:os';
import path from 'node:path';

/** Per-user data root. Kept out of the install directory so updates never delete models. */
export function appDataRoot(): string {
  const local = process.env.LOCALAPPDATA;
  if (local) return path.join(local, 'Thumbnail Studio');
  return path.join(os.homedir(), '.thumbnail-studio');
}

export function modelsRoot(): string {
  return path.join(appDataRoot(), 'models');
}

export function logsRoot(): string {
  return path.join(appDataRoot(), 'logs');
}
