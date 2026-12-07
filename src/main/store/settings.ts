import Store from 'electron-store';
import { app } from 'electron';
import type { AppSettings } from '../../shared/types';

let store: Store<AppSettings> | null = null;

function getStore(): Store<AppSettings> {
  if (!store) {
    store = new Store<AppSettings>({
      defaults: {
        outputDir: app.getPath('videos'),
        silenceThresholdDb: -35,
        minSilenceSeconds: 0.5,
        paddingMs: 150,
        repeatSensitivity: 6
      }
    });
  }
  return store;
}

export function getSettings(): AppSettings {
  return getStore().store;
}

export function setSettings(next: Partial<AppSettings>): AppSettings {
  getStore().set(next);
  return getSettings();
}
