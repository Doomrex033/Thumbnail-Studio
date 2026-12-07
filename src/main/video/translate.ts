import { access } from 'node:fs/promises';
import path from 'node:path';
import { assetRoot } from '../util/assets';
import { translationLanguageCode } from '../../shared/subtitles';
import type { SubtitleCue } from '../../shared/types';

const MODEL_ID = 'm2m100_418M';

/**
 * Bundled offline machine translation. The model (M2M100, MIT licensed) ships
 * under `resources/assets/translation`; nothing is downloaded or sent anywhere
 * at runtime.
 */
function translationDir(): string {
  return path.join(assetRoot(), 'assets', 'translation');
}

function modelDir(): string {
  return path.join(translationDir(), MODEL_ID);
}

async function assertModel(): Promise<void> {
  const required = [
    'config.json',
    'tokenizer.json',
    path.join('onnx', 'encoder_model_quantized.onnx'),
    path.join('onnx', 'decoder_model_merged_quantized.onnx')
  ];
  for (const file of required) {
    try {
      await access(path.join(modelDir(), file));
    } catch {
      throw new Error(
        'The bundled offline translation model is missing. Reinstall Thumbnail Studio, or import captions already written in the language you need.'
      );
    }
  }
}

type Translator = (
  text: string,
  options: { src_lang: string; tgt_lang: string; max_new_tokens?: number; num_beams?: number }
) => Promise<Array<{ translation_text: string }> | { translation_text: string }>;

let translatorPromise: Promise<Translator> | null = null;
let loadStatus = '';

function getTranslator(onProgress?: (message: string) => void): Promise<Translator> {
  if (!translatorPromise) {
    translatorPromise = (async () => {
      await assertModel();
      onProgress?.('Loading the offline translation model…');
      // Load lazily so the 600 MB model never slows down normal trimming.
      const { env, pipeline } = await import('@huggingface/transformers');
      env.allowRemoteModels = false;
      env.allowLocalModels = true;
      env.useBrowserCache = false;
      env.localModelPath = translationDir();
      env.logLevel = 40;
      return pipeline('translation', MODEL_ID, {
        dtype: 'q8',
        device: 'cpu',
        local_files_only: true,
        progress_callback: (progress: { status?: string; progress?: number; file?: string }) => {
          if (progress.status === 'progress' && typeof progress.progress === 'number') {
            const percent = Math.round(progress.progress);
            const message = `Loading the offline translation model… ${percent}%`;
            if (message !== loadStatus) {
              loadStatus = message;
              onProgress?.(message);
            }
          }
        }
      }) as unknown as Promise<Translator>;
    })().catch(error => {
      translatorPromise = null;
      throw error;
    });
  }
  return translatorPromise;
}

// The pipeline reuses one tokenizer instance, so calls must not overlap.
let queue: Promise<unknown> = Promise.resolve();
function serialize<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

const cache = new Map<string, string>();

function cleanForTranslation(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Translate every cue while keeping its id and timing. This is what makes the
 * caption track switch languages without touching the video's audio track.
 */
export async function translateCues(
  cues: SubtitleCue[],
  sourceLanguage: string,
  targetLanguage: string,
  onProgress?: (message: string) => void
): Promise<SubtitleCue[]> {
  const src = translationLanguageCode(sourceLanguage);
  const tgt = translationLanguageCode(targetLanguage);
  if (!src) throw new Error(`Machine translation does not support the source language “${sourceLanguage}”.`);
  if (!tgt) throw new Error(`Machine translation does not support the target language “${targetLanguage}”.`);

  return serialize(async () => {
    const translator = await getTranslator(onProgress);
    const translated: SubtitleCue[] = [];
    let completed = 0;

    for (const cue of cues) {
      const text = cleanForTranslation(cue.text);
      if (!text) {
        translated.push({ ...cue });
        completed += 1;
        continue;
      }

      const key = `${src}\u0000${tgt}\u0000${text}`;
      let result = cache.get(key);
      if (result == null) {
        const output = await translator(text, {
          src_lang: src,
          tgt_lang: tgt,
          max_new_tokens: 256,
          num_beams: 4
        });
        const first = Array.isArray(output) ? output[0] : output;
        result = (first?.translation_text || text).trim();
        if (cache.size < 5000) cache.set(key, result);
      }

      translated.push({ ...cue, text: result });
      completed += 1;
      if (completed === 1 || completed % 4 === 0 || completed === cues.length) {
        onProgress?.(`Translating captions… ${completed}/${cues.length}`);
      }
    }

    onProgress?.(`Translated ${cues.length} caption${cues.length === 1 ? '' : 's'}.`);
    return translated;
  });
}
