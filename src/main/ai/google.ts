import type {
  AssistantModelOutput,
  AssistantRequest,
  SubtitleCue
} from '../../shared/types';
import { buildAssistantPrompts, validateAssistantOutput } from './assistant';
import { stripThinking } from './llm-runtime';

export interface GoogleGenerateOptions {
  apiKey: string;
  /** Free-tier, low-latency model. Overridable for future model changes. */
  model?: string;
  request: AssistantRequest;
  cues: SubtitleCue[];
  duration: number;
  signal?: AbortSignal;
  onProgress?: (stage: string, percent: number) => void;
  /** Injectable for offline tests; never used by the app itself. */
  fetchImpl?: typeof fetch;
}

/** Free-tier Gemini model that replaced 2.5 Flash in December 2026. */
export const GOOGLE_MODEL = 'gemini-3.5-flash-lite';

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';

function extractText(payload: any): string {
  const parts = payload?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts
    .map((part: any) => {
      // Gemini 3 models may include internal thought parts; they are not output.
      if (part?.thought) return '';
      return typeof part?.text === 'string' ? part.text : '';
    })
    .join('');
}

async function errorDetail(response: Response): Promise<string> {
  try {
    const err = await response.json();
    return err?.error?.message || JSON.stringify(err).slice(0, 240);
  } catch {
    return (await response.text().catch(() => '')).slice(0, 240);
  }
}

export async function generateAssistantWithGoogle(
  options: GoogleGenerateOptions
): Promise<AssistantModelOutput & { raw: string }> {
  const apiKey = String(options.apiKey || '').trim();
  if (!apiKey) throw new Error('Add a Google AI API key in the AI panel first.');

  const prompts = buildAssistantPrompts(options.cues, options.duration, options.request);
  const model = options.model || GOOGLE_MODEL;
  const url = `${ENDPOINT}/${encodeURIComponent(model)}:generateContent`;
  const fetcher = options.fetchImpl ?? fetch;
  const headers = {
    'Content-Type': 'application/json',
    'x-goog-api-key': apiKey
  };

  const requestBody = (repair?: { raw: string; error: string }) => JSON.stringify({
    systemInstruction: { parts: [{ text: prompts.system }] },
    contents: repair
      ? [
          { role: 'user', parts: [{ text: prompts.user }] },
          { role: 'model', parts: [{ text: repair.raw || '{}' }] },
          {
            role: 'user',
            parts: [{ text: `That response failed validation: ${repair.error}. Return ONLY the corrected JSON object.` }]
          }
        ]
      : [{ role: 'user', parts: [{ text: prompts.user }] }],
    generationConfig: {
      temperature: repair ? 0.2 : 0.7,
      topP: 0.9,
      // Thinking tokens count toward this limit on Gemini 3.
      maxOutputTokens: 4096,
      responseMimeType: 'application/json'
    }
  });

  options.onProgress?.('Contacting Google AI…', 10);
  const response = await fetcher(url, {
    method: 'POST',
    headers,
    body: requestBody(),
    signal: options.signal
  });

  if (!response.ok) {
    const detail = await errorDetail(response);
    if ([400, 401, 403, 404].includes(response.status)) {
      throw new Error(`Google AI rejected the request: ${detail || response.statusText}. Check your API key and model access.`);
    }
    throw new Error(`Google AI request failed (${response.status}): ${detail || response.statusText}`);
  }

  options.onProgress?.('Checking the response…', 75);
  const raw = extractText(await response.json());
  const outcome = validateAssistantOutput(stripThinking(raw), options.request.titleCount, prompts.chapters.length);
  if (outcome.output) return { ...outcome.output, raw };

  // One repair attempt with the same API; optional phrases never block rendering.
  options.onProgress?.('Repairing the response…', 82);
  const repair = await fetcher(url, {
    method: 'POST',
    headers,
    body: requestBody({ raw, error: outcome.error || 'invalid JSON' }),
    signal: options.signal
  });
  if (!repair.ok) {
    throw new Error(`Google AI did not return usable packaging: ${outcome.error}`);
  }
  const repairedRaw = extractText(await repair.json());
  const repaired = validateAssistantOutput(
    stripThinking(repairedRaw),
    options.request.titleCount,
    prompts.chapters.length
  );
  if (!repaired.output) {
    throw new Error(`Google AI did not return usable packaging: ${repaired.error}`);
  }
  return { ...repaired.output, raw: repairedRaw };
}
