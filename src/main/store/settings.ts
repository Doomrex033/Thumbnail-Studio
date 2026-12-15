import Store from 'electron-store';
import { app, safeStorage } from 'electron';
import type { AppSettings } from '../../shared/types';

/**
 * electron-store writes plain JSON. The Google key is encrypted with Windows
 * Credential Guard/DPAPI through Electron's safeStorage when available, so the
 * key is never readable as plain text on disk. Older/plain values still load.
 */
interface StoredSettings extends Omit<AppSettings, 'googleApiKey'> {
  googleApiKey?: string;
  googleApiKeyEncrypted?: boolean;
}

let store: Store<StoredSettings> | null = null;

function getStore(): Store<StoredSettings> {
  if (!store) {
    store = new Store<StoredSettings>({
      defaults: {
        outputDir: app.getPath('videos'),
        silenceThresholdDb: -35,
        minSilenceSeconds: 0.5,
        paddingMs: 150,
        repeatSensitivity: 6,
        aiEnabled: false,
        aiProvider: 'google',
        googleApiKey: '',
        googleApiKeyEncrypted: false
      }
    });
  }
  return store;
}

function decodeKey(stored: StoredSettings): string {
  const raw = String(stored.googleApiKey || '');
  if (!raw) return '';
  if (!stored.googleApiKeyEncrypted) return raw;
  try {
    if (!safeStorage.isEncryptionAvailable()) return '';
    return safeStorage.decryptString(Buffer.from(raw, 'base64'));
  } catch {
    // A DPAPI key tied to a different Windows user cannot be decrypted.
    return '';
  }
}

function encodeKey(key: string): Pick<StoredSettings, 'googleApiKey' | 'googleApiKeyEncrypted'> {
  const plain = String(key || '').trim();
  if (!plain) return { googleApiKey: '', googleApiKeyEncrypted: false };
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return {
        googleApiKey: safeStorage.encryptString(plain).toString('base64'),
        googleApiKeyEncrypted: true
      };
    }
  } catch {
    // Fall through to local plain-text storage.
  }
  return { googleApiKey: plain, googleApiKeyEncrypted: false };
}

export function getSettings(): AppSettings {
  const stored = getStore().store;
  const { googleApiKeyEncrypted: _encrypted, ...rest } = stored;
  return { ...rest, googleApiKey: decodeKey(stored) } as AppSettings;
}

export function setSettings(next: Partial<AppSettings>): AppSettings {
  const patch: Partial<StoredSettings> = { ...next };
  delete patch.googleApiKey;
  if (next.googleApiKey !== undefined) Object.assign(patch, encodeKey(next.googleApiKey));
  getStore().set(patch);
  return getSettings();
}
