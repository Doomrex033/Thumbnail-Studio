import Store from 'electron-store';
import { app, safeStorage } from 'electron';
import type { ApiAuthHeader, AppSettings, SettingsPatch } from '../../shared/types';

/**
 * electron-store writes plain JSON. API keys are encrypted with Windows DPAPI
 * through Electron's safeStorage when available, so they are never readable as
 * plain text on disk. The renderer only ever gets a `has...ApiKey` flag back.
 */
type SecretField = 'googleApiKey' | 'customApiKey';
type EncryptedFlag = 'googleApiKeyEncrypted' | 'customApiKeyEncrypted';

interface StoredSettings extends Omit<AppSettings, 'hasGoogleApiKey' | 'hasCustomApiKey'> {
  googleApiKey?: string;
  googleApiKeyEncrypted?: boolean;
  customApiKey?: string;
  customApiKeyEncrypted?: boolean;
}

let store: Store<StoredSettings> | null = null;

const PUBLIC_FIELDS: Array<keyof AppSettings> = [
  'outputDir',
  'silenceThresholdDb',
  'minSilenceSeconds',
  'paddingMs',
  'repeatSensitivity',
  'aiEnabled',
  'aiProvider',
  'customApiName',
  'customApiEndpoint',
  'customApiModel',
  'customApiAuthHeader'
];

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
        customApiName: 'Other API',
        customApiEndpoint: 'https://api.openai.com/v1/chat/completions',
        customApiModel: 'gpt-4o-mini',
        customApiAuthHeader: 'bearer',
        googleApiKey: '',
        googleApiKeyEncrypted: false,
        customApiKey: '',
        customApiKeyEncrypted: false
      }
    });
  }
  return store;
}

function flagFor(field: SecretField): EncryptedFlag {
  return field === 'googleApiKey' ? 'googleApiKeyEncrypted' : 'customApiKeyEncrypted';
}

function decodeSecret(stored: StoredSettings, field: SecretField): string {
  const flag = flagFor(field);
  const raw = String(stored[field] || '');
  if (!raw) return '';

  if (stored[flag]) {
    try {
      if (!safeStorage.isEncryptionAvailable()) return '';
      return safeStorage.decryptString(Buffer.from(raw, 'base64'));
    } catch {
      // A DPAPI key tied to a different Windows user cannot be decrypted.
      return '';
    }
  }

  // Migrate a legacy plaintext key into encrypted storage. If encryption is not
  // available, remove the readable value instead of leaving it exposed on disk.
  if (safeStorage.isEncryptionAvailable()) {
    const encrypted = safeStorage.encryptString(raw).toString('base64');
    getStore().set({ [field]: encrypted, [flag]: true } as Partial<StoredSettings>);
    return raw;
  }
  getStore().set({ [field]: '', [flag]: false } as Partial<StoredSettings>);
  return '';
}

function encodeSecret(field: SecretField, key: string): Partial<StoredSettings> {
  const flag = flagFor(field);
  const plain = String(key || '').trim();
  if (!plain) return { [field]: '', [flag]: false } as Partial<StoredSettings>;
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Secure storage is unavailable on this PC, so the API key cannot be saved.');
  }
  return {
    [field]: safeStorage.encryptString(plain).toString('base64'),
    [flag]: true
  } as Partial<StoredSettings>;
}

/** Main-process only. These values are never included in `getSettings()`. */
export function getApiSecrets(): { googleApiKey: string; customApiKey: string } {
  const stored = getStore().store;
  return {
    googleApiKey: decodeSecret(stored, 'googleApiKey'),
    customApiKey: decodeSecret(stored, 'customApiKey')
  };
}

export function getSettings(): AppSettings {
  const stored = getStore().store;
  const {
    googleApiKey: _google,
    googleApiKeyEncrypted: _googleFlag,
    customApiKey: _custom,
    customApiKeyEncrypted: _customFlag,
    ...rest
  } = stored;
  return {
    ...rest,
    hasGoogleApiKey: Boolean(decodeSecret(stored, 'googleApiKey')),
    hasCustomApiKey: Boolean(decodeSecret(stored, 'customApiKey'))
  } as AppSettings;
}

export function setSettings(next: SettingsPatch): AppSettings {
  const patch: Partial<StoredSettings> = {};
  for (const field of PUBLIC_FIELDS) {
    if (next[field] === undefined) continue;
    if (field === 'aiProvider' && !['local', 'google', 'custom'].includes(String(next[field]))) {
      throw new Error('Unknown AI provider.');
    }
    if (field === 'customApiAuthHeader' && !['bearer', 'x-api-key'].includes(String(next[field]))) {
      throw new Error('Unknown API authentication style.');
    }
    if (typeof next[field] === 'string') {
      const max = field === 'customApiEndpoint' ? 500 : field === 'customApiModel' ? 140 : 80;
      (patch as Record<string, unknown>)[field] = String(next[field]).trim().slice(0, max);
    } else {
      (patch as Record<string, unknown>)[field] = next[field];
    }
  }
  if (next.googleApiKey !== undefined) Object.assign(patch, encodeSecret('googleApiKey', next.googleApiKey));
  if (next.customApiKey !== undefined) Object.assign(patch, encodeSecret('customApiKey', next.customApiKey));
  getStore().set(patch);
  return getSettings();
}

export function apiAuthHeader(value: string | undefined): ApiAuthHeader {
  return value === 'x-api-key' ? 'x-api-key' : 'bearer';
}
