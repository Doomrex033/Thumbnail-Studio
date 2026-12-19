import { buildChapterCandidates, mergeChapterTitles, type ChapterCandidate } from '../../shared/chapters';
import { buildDigest, type TranscriptDigest } from '../../shared/digest';
import type {
  AssistantModelOutput,
  AssistantRequest,
  AssistantResult,
  SubtitleCue
} from '../../shared/types';
import { extractJsonObject, stripThinking, type ChatMessage, type LlmRuntime } from './llm-runtime';

/**
 * Assistant pipeline: digest -> prompt -> local model (any imported GGUF) -> strict validation ->
 * normalized AssistantResult. The model never supplies timestamps; chapters are
 * merged with the caption-derived candidates in `chapters.ts`.
 */

export class AssistantError extends Error {
  constructor(message: string, readonly raw?: string) {
    super(message);
    this.name = 'AssistantError';
  }
}

export interface AssistantPrompts {
  system: string;
  user: string;
  chapters: ChapterCandidate[];
  digest: TranscriptDigest;
}

const TONE: Record<AssistantRequest['tone'], string> = {
  clear: 'Clear, direct and specific.',
  energetic: 'Energetic and curiosity-driven without hype.',
  technical: 'Precise and technical, aimed at practitioners.',
  friendly: 'Warm, conversational and approachable.'
};

function clean(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function clampText(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

export function buildAssistantPrompts(
  cues: SubtitleCue[],
  videoDuration: number,
  request: AssistantRequest
): AssistantPrompts {
  const digest = buildDigest(cues, { maxChars: 8000, hookSeconds: 60, sampleSentences: 8 });
  const chapters = request.includeChapters
    ? buildChapterCandidates(cues, videoDuration, 120, 300)
    : [];
  const titleCount = Math.min(6, Math.max(3, Math.trunc(request.titleCount || 5)));

  const chapterBlock = chapters.length
    ? chapters
        .map(candidate => `- index ${candidate.index} | ${formatTime(candidate.time)} | ${candidate.firstSentence}`)
        .join('\n')
    : 'No chapter slots (the video is short or has no captions). Return an empty chapters array.';

  const system = [
    'You are a YouTube packaging assistant. You write titles, descriptions and tags for a video using only the supplied transcript digest.',
    '',
    'Rules:',
    '- Return one JSON object matching the schema. No markdown, no commentary.',
    `- Titles: exactly ${titleCount} options, each <= 70 characters, no clickbait lies, no all-caps.`,
    '- Description: 700-1500 characters, first 150 characters must work as the hook. Include a short summary, 3-6 bullet takeaways, and a closing line.',
    '- Tags: 12-20 lower-case phrases, each <= 30 characters, no "#", no duplicates.',
    '- Hashtags: 3-5, each starts with "#".',
    '- Hook: one sentence <= 140 characters.',
    `- Chapter titles: title each supplied chapter candidate (${chapters.length} slots). Do NOT invent timestamps.`,
    '- Do not mention that you are an AI. Do not use emojis unless the transcript is playful.',
    `- Write in this language: ${request.outputLanguage || 'English'}.`,
    `- Tone: ${TONE[request.tone] ?? TONE.clear}`,
    '',
    'Schema:',
    '{"titles":["..."],"description":"...","tags":["..."],"hashtags":["#..."],"hook":"...","chapters":[{"index":0,"title":"..."}]}'
  ].join('\n');

  const user = [
    digest.text,
    '',
    `Chapter candidates (${chapters.length}):`,
    chapterBlock,
    '',
    'Write the packaging JSON now.'
  ].join('\n');

  return { system, user, chapters, digest };
}

function formatTime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = Math.floor(seconds % 60);
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}

interface ValidationOutcome {
  output?: AssistantModelOutput;
  error?: string;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/** Validate and normalize the model's JSON. Returns a human-readable error on failure. */
export function validateAssistantOutput(
  raw: string,
  requestedTitles = 5,
  chapterCount = 0
): ValidationOutcome {
  const json = extractJsonObject(raw);
  if (!json) return { error: 'The response did not contain a JSON object.' };

  let parsed: any;
  try {
    parsed = JSON.parse(json);
  } catch (cause: any) {
    return { error: `The response was not valid JSON: ${cause?.message || cause}` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { error: 'The response must be a JSON object.' };
  }

  const titles: string[] = [];
  const seenTitles = new Set<string>();
  for (const value of asStringArray(parsed.titles)) {
    const title = clean(value);
    if (!title || title.length > 70) continue;
    const key = title.toLowerCase();
    if (seenTitles.has(key)) continue;
    seenTitles.add(key);
    titles.push(title);
    if (titles.length >= Math.min(6, Math.max(3, requestedTitles))) break;
  }
  if (titles.length < 3) {
    return { error: 'Fewer than 3 usable titles (titles must be non-empty and <= 70 characters).' };
  }

  const description = clean(String(parsed.description ?? ''));
  if (description.length < 200) {
    return { error: 'The description is missing or too short.' };
  }

  const tags: string[] = [];
  const seenTags = new Set<string>();
  for (const value of asStringArray(parsed.tags)) {
    const tag = clean(value).replace(/^#+/, '').toLowerCase().slice(0, 30);
    if (!tag || tag.length > 30) continue;
    if (seenTags.has(tag)) continue;
    seenTags.add(tag);
    tags.push(tag);
    if (tags.length >= 20) break;
  }
  if (tags.length < 5) {
    return { error: 'Fewer than 5 usable tags (lower-case phrases, no "#", no duplicates).' };
  }

  const hashtags: string[] = [];
  const seenHashtags = new Set<string>();
  for (const value of asStringArray(parsed.hashtags)) {
    const rawTag = clean(value);
    if (!rawTag) continue;
    const tag = `#${rawTag.replace(/^#+/, '').replace(/\s+/g, '')}`.slice(0, 40);
    if (tag.length < 2) continue;
    const key = tag.toLowerCase();
    if (seenHashtags.has(key)) continue;
    seenHashtags.add(key);
    hashtags.push(tag);
    if (hashtags.length >= 5) break;
  }
  if (hashtags.length < 3) {
    return { error: 'Fewer than 3 hashtags (each must start with "#").' };
  }

  const hook = clampText(clean(String(parsed.hook ?? '')), 140);
  if (!hook) return { error: 'The hook is missing.' };

  const chapters: Array<{ index: number; title: string }> = [];
  const seenChapters = new Set<number>();
  for (const entry of Array.isArray(parsed.chapters) ? parsed.chapters : []) {
    if (!entry || typeof entry !== 'object') continue;
    const index = Number((entry as any).index);
    const title = clean(String((entry as any).title ?? ''));
    if (!Number.isInteger(index) || index < 0 || index >= chapterCount) continue;
    if (seenChapters.has(index)) continue;
    if (!title || title.length > 60) continue;
    seenChapters.add(index);
    chapters.push({ index, title });
  }
  if (chapterCount > 0 && chapters.length === 0) {
    return { error: 'Chapter titles were missing even though chapter slots were supplied.' };
  }

  return {
    output: {
      titles,
      description: clampText(description, 1500),
      tags,
      hashtags,
      hook,
      chapters
    }
  };
}

export interface GenerateAssistantOptions {
  runtime: LlmRuntime;
  modelId: string;
  request: AssistantRequest;
  cues: SubtitleCue[];
  duration: number;
  signal?: AbortSignal;
  onToken?: (token: string) => void;
  onProgress?: (stage: string, percent: number) => void;
}

export async function generateAssistant(options: GenerateAssistantOptions): Promise<AssistantResult> {
  const { runtime, modelId, request, cues, duration } = options;
  const prompts = buildAssistantPrompts(cues, duration, request);
  const messages: ChatMessage[] = [
    { role: 'system', content: prompts.system },
    { role: 'user', content: prompts.user }
  ];

  options.onProgress?.('Starting the local model…', 5);
  let raw = '';
  try {
    for await (const token of runtime.stream(modelId, {
      messages,
      temperature: 0.7,
      topP: 0.9,
      maxTokens: 1200,
      json: true,
      signal: options.signal
    })) {
      raw += token;
      options.onToken?.(token);
    }
  } catch (cause: any) {
    if (cause?.name === 'AbortError') throw cause;
    throw new AssistantError(`The local model failed: ${cause?.message || cause}`);
  }
  options.onProgress?.('Checking the response…', 75);

  let outcome = validateAssistantOutput(stripThinking(raw), request.titleCount, prompts.chapters.length);
  if (outcome.error) {
    options.onProgress?.('Repairing the response…', 82);
    const repair: ChatMessage[] = [
      ...messages,
      { role: 'assistant', content: stripThinking(raw) },
      {
        role: 'user',
        content: [
          `That response failed validation: ${outcome.error}`,
          'Return ONLY the corrected JSON object. Keep every rule: one object, no markdown.',
          `Use exactly ${prompts.chapters.length} chapter slots and indices 0..${Math.max(0, prompts.chapters.length - 1)}.`
        ].join('\n')
      }
    ];
    try {
      const repaired = await runtime.chat(modelId, {
        messages: repair,
        temperature: 0.2,
        topP: 0.9,
        maxTokens: 1200,
        json: true,
        signal: options.signal
      });
      raw = repaired.content;
      outcome = validateAssistantOutput(stripThinking(raw), request.titleCount, prompts.chapters.length);
    } catch (cause: any) {
      if (cause?.name === 'AbortError') throw cause;
      throw new AssistantError(`The local model failed while repairing the response: ${cause?.message || cause}`, raw);
    }
  }

  if (!outcome.output) {
    throw new AssistantError(
      `The local model did not return usable packaging: ${outcome.error}. Try again or use a larger model.`,
      raw
    );
  }

  options.onProgress?.('Building chapters…', 95);
  const output = outcome.output;
  const chapters = request.includeChapters
    ? mergeChapterTitles(prompts.chapters, output.chapters)
    : [];

  return {
    titles: output.titles,
    description: output.description,
    tags: output.tags,
    hashtags: output.hashtags,
    chapters,
    hook: output.hook,
    modelId,
    generatedAt: new Date().toISOString()
  };
}
