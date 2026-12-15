import type {
  AssistantModelOutput,
  AssistantRequest,
  CustomProviderConfig,
  SubtitleCue
} from '../../shared/types';
import { buildAssistantPrompts, validateAssistantOutput } from './assistant';
import { stripThinking } from './llm-runtime';

export interface CustomGenerateOptions extends CustomProviderConfig {
  request: AssistantRequest;
  cues: SubtitleCue[];
  duration: number;
  signal?: AbortSignal;
  onProgress?: (stage: string, percent: number) => void;
  /** Injectable for offline tests; never used by the app itself. */
  fetchImpl?: typeof fetch;
}

export const DEFAULT_CUSTOM_ENDPOINT = 'https://api.openai.com/v1/chat/completions';
export const DEFAULT_CUSTOM_MODEL = 'gpt-4o-mini';

/** Accept either a base URL or a full chat-completions URL. */
export function normalizeChatEndpoint(input: string): string {
  const value = String(input || '').trim();
  if (!value) throw new Error('Add the API endpoint for this provider in the AI Panel first.');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('The API endpoint is not a valid URL.');
  }
  if (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new Error('Use an HTTPS API endpoint; plain HTTP is only allowed for localhost.');
  }

  const path = url.pathname.replace(/\/+$/, '');
  if (!path.endsWith('/chat/completions')) {
    const base = path.endsWith('/v1') ? path : `${path}/v1`;
    url.pathname = `${base}/chat/completions`;
  }
  return url.toString();
}

function extractText(payload: any): string {
  const choice = payload?.choices?.[0];
  const content = choice?.message?.content ?? choice?.text ?? payload?.output_text ?? payload?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part: any) => (typeof part?.text === 'string' ? part.text : ''))
      .join('');
  }
  return '';
}

async function errorDetail(response: Response): Promise<string> {
  try {
    const err = await response.json();
    return err?.error?.message || err?.message || JSON.stringify(err).slice(0, 240);
  } catch {
    return (await response.text().catch(() => '')).slice(0, 240);
  }
}

function redact(text: string, secret: string): string {
  if (!secret) return text;
  return text.split(secret).join('[hidden]');
}

export async function generateAssistantWithCustom(
  options: CustomGenerateOptions
): Promise<AssistantModelOutput & { raw: string }> {
  const apiKey = String(options.apiKey || '').trim();
  if (!apiKey) throw new Error('Add an API key for this provider in the AI Panel first.');
  const model = String(options.model || '').trim();
  if (!model) throw new Error('Add a model name for this provider in the AI Panel first.');
  const url = normalizeChatEndpoint(options.endpoint);
  if (url.includes(apiKey)) {
    throw new Error('Remove the API key from the endpoint URL; enter it in the key field instead.');
  }

  const prompts = buildAssistantPrompts(options.cues, options.duration, options.request);
  const fetcher = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.authHeader === 'x-api-key') headers['x-api-key'] = apiKey;
  else headers.Authorization = `Bearer ${apiKey}`;

  const requestBody = (jsonMode: boolean, repair?: { raw: string; error: string }) => {
    const messages: Array<{ role: string; content: string }> = [
      { role: 'system', content: prompts.system },
      { role: 'user', content: prompts.user }
    ];
    if (repair) {
      messages.push({ role: 'assistant', content: repair.raw || '{}' });
      messages.push({
        role: 'user',
        content: `That response failed validation: ${repair.error}. Return ONLY the corrected JSON object.`
      });
    }
    const body: Record<string, unknown> = {
      model,
      messages,
      temperature: repair ? 0.2 : 0.7,
      max_tokens: 4096
    };
    // Most OpenAI-compatible providers accept JSON mode; retry without it when
    // a provider reports that the field is unsupported.
    if (jsonMode) body.response_format = { type: 'json_object' };
    return JSON.stringify(body);
  };

  async function post(jsonMode: boolean, repair?: { raw: string; error: string }) {
    return fetcher(url, {
      method: 'POST',
      headers,
      body: requestBody(jsonMode, repair),
      signal: options.signal
    });
  }

  const label = String(options.name || '').trim() || 'API provider';
  options.onProgress?.(`Contacting ${label}…`, 10);
  let jsonMode = true;
  let response = await post(jsonMode);
  if (!response.ok) {
    const detail = await errorDetail(response);
    if (/response_format|json_object|json mode/i.test(detail)) {
      jsonMode = false;
      response = await post(jsonMode);
    } else {
      throw new Error(redact(
        `${label} rejected the request: ${detail || response.statusText}. Check your endpoint, model and API key.`,
        apiKey
      ));
    }
  }
  if (!response.ok) {
    const detail = await errorDetail(response);
    throw new Error(redact(
      `${label} rejected the request: ${detail || response.statusText}. Check your endpoint, model and API key.`,
      apiKey
    ));
  }

  options.onProgress?.('Checking the response…', 75);
  const raw = extractText(await response.json());
  const outcome = validateAssistantOutput(stripThinking(raw), options.request.titleCount, prompts.chapters.length);
  if (outcome.output) return { ...outcome.output, raw };

  // One repair attempt with the same provider; optional phrases never block rendering.
  options.onProgress?.('Repairing the response…', 82);
  const repair = await post(jsonMode, { raw, error: outcome.error || 'invalid JSON' });
  if (!repair.ok) {
    throw new Error(redact(`${label} did not return usable packaging: ${outcome.error}`, apiKey));
  }
  const repairedRaw = extractText(await repair.json());
  const repaired = validateAssistantOutput(
    stripThinking(repairedRaw),
    options.request.titleCount,
    prompts.chapters.length
  );
  if (!repaired.output) {
    throw new Error(redact(`${label} did not return usable packaging: ${repaired.error}`, apiKey));
  }
  return { ...repaired.output, raw: repairedRaw };
}
