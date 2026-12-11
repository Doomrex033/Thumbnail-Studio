import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { modelsRoot } from '../util/paths';
import { extractJsonObject, stripThinking, type LlmRuntime } from './llm-runtime';

/**
 * One batched LLM call turns transcript snippets into short thumbnail phrases.
 * Results are cached by content hash so regenerating the same grid is instant.
 * The caller treats any failure as "no phrases" and keeps manual overlay text.
 */

export interface ThumbnailPhraseRequest {
  runtime: LlmRuntime;
  modelId: string;
  snippets: string[];
  duration: number;
}

const MAX_PHRASE = 34;

function cachePath(): string {
  return path.join(modelsRoot(), 'cache', 'thumbnail-phrases.json');
}

async function readCache(): Promise<Record<string, string>> {
  try {
    const raw = JSON.parse(await readFile(cachePath(), 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

async function writeCache(cache: Record<string, string>): Promise<void> {
  try {
    const file = cachePath();
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(cache, null, 2), 'utf8');
  } catch {
    // A cache miss is harmless.
  }
}

function keyFor(text: string, duration: number): string {
  return createHash('sha256').update(`${text}|${duration.toFixed(2)}`).digest('hex').slice(0, 24);
}

function normalizePhrase(text: string): string {
  return text
    .replace(/^#+/, '')
    .replace(/["'`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_PHRASE);
}

export async function generateThumbnailPhrases(request: ThumbnailPhraseRequest): Promise<string[]> {
  const snippets = request.snippets.map(text => String(text ?? '').replace(/\s+/g, ' ').trim());
  if (!snippets.length) return [];

  const cache = await readCache();
  const keys = snippets.map(text => keyFor(text, request.duration));
  const missing = snippets
    .map((text, index) => ({ text, index }))
    .filter(item => !cache[keys[item.index]]);

  if (missing.length) {
    const numbered = missing.map(item => `index ${item.index}: ${item.text.slice(0, 400)}`).join('\n');
    const result = await request.runtime.chat(request.modelId, {
      messages: [
        {
          role: 'system',
          content: [
            'You write thumbnail captions for a video.',
            'For each transcript snippet, write a 3-6 word phrase that creates curiosity without lying.',
            'Each phrase must be at most 34 characters. No hashtags, no quotes, no emojis.',
            'Reuse the supplied index exactly. Return one JSON object only:',
            '{"phrases":[{"index":0,"text":"..."}]}'
          ].join('\n')
        },
        {
          role: 'user',
          content: `Video duration: ${Math.round(request.duration)}s\n\n${numbered}`
        }
      ],
      temperature: 0.6,
      topP: 0.9,
      maxTokens: 600,
      json: true
    });

    const json = extractJsonObject(stripThinking(result.content));
    if (json) {
      try {
        const parsed = JSON.parse(json);
        for (const entry of Array.isArray(parsed?.phrases) ? parsed.phrases : []) {
          const index = Number(entry?.index);
          if (!Number.isInteger(index) || index < 0 || index >= snippets.length) continue;
          const text = normalizePhrase(String(entry?.text ?? ''));
          if (!text) continue;
          cache[keys[index]] = text;
        }
      } catch {
        // Ignore a malformed batch; the renderer falls back to manual text.
      }
    }
    await writeCache(cache);
  }

  return keys.map(key => cache[key] ?? '');
}
