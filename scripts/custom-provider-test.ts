import assert from 'node:assert/strict';
import type { AssistantRequest, SubtitleCue } from '../src/shared/types';
import { generateAssistantWithCustom, normalizeChatEndpoint } from '../src/main/ai/custom';

/** Offline checks for any OpenAI-compatible provider: fake key, fake fetch. */
const cues: SubtitleCue[] = [
  { id: 'c1', start: 0, end: 8, text: 'This local editor removes dead air and builds vertical shorts from a longer recording.' },
  { id: 'c2', start: 8, end: 16, text: 'It writes a title, description and tags, then composes a clean 1280 by 720 thumbnail frame.' }
];

const request: AssistantRequest = {
  videoPath: '',
  cues,
  outputLanguage: 'English',
  titleCount: 5,
  includeChapters: false,
  tone: 'clear'
};

const valid = JSON.stringify({
  titles: [
    'Cut Dead Air and Make Vertical Shorts Fast',
    'Turn a Long Video into Five Ready Clips',
    'A Simple Shorts Workflow for Creators',
    'Find the Best Moments in Your Recording',
    'From One Video to a Full Publishing Package'
  ],
  description: [
    'This walkthrough shows how to remove dead air, find the strongest moments in a long recording and turn them into vertical shorts that are ready to publish.',
    '',
    '- Detect silence and repeated sections automatically',
    '- Score self-contained moments for short-form video',
    '- Write a title, description and tags from the transcript',
    '- Pick a clean thumbnail frame with a short overlay phrase',
    '',
    'Review the results before exporting.'
  ].join('\n'),
  tags: ['video editing', 'shorts', 'captions', 'thumbnail', 'creator tools', 'auto trim', 'workflow'],
  hashtags: ['#shorts', '#videoediting', '#creatortools'],
  hook: 'Turn one long recording into polished shorts, a thumbnail and ready-to-post packaging.',
  chapters: []
});

interface Call { url: string; init: RequestInit }

function fakeResponse(payload: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Bad Request',
    json: async () => payload,
    text: async () => JSON.stringify(payload)
  } as Response;
}

async function main() {
  assert.equal(
    normalizeChatEndpoint('https://api.example.com/v1'),
    'https://api.example.com/v1/chat/completions'
  );
  assert.equal(
    normalizeChatEndpoint('https://api.example.com/v1/chat/completions'),
    'https://api.example.com/v1/chat/completions'
  );
  await assert.rejects(async () => normalizeChatEndpoint('http://api.example.com/v1/chat/completions'), /HTTPS/);

  const calls: Call[] = [];
  const result = await generateAssistantWithCustom({
    apiKey: 'custom-test-key',
    endpoint: 'https://api.example.com/v1',
    model: 'test-model',
    name: 'Test Provider',
    authHeader: 'bearer',
    request,
    cues,
    duration: 16,
    fetchImpl: (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return fakeResponse({ choices: [{ message: { content: '```json\n' + valid + '\n```' } }] });
    }) as typeof fetch
  });

  assert.equal(result.titles.length, 5);
  assert.ok(result.description.length > 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.example.com/v1/chat/completions');
  assert.equal(calls[0].url.includes('custom-test-key'), false);
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(headers.Authorization, 'Bearer custom-test-key');
  assert.equal(headers['x-api-key'], undefined);
  const body = JSON.parse(String(calls[0].init.body));
  assert.equal(body.model, 'test-model');
  assert.equal(body.messages[0].role, 'system');
  assert.equal(body.messages[1].role, 'user');
  assert.equal(body.response_format.type, 'json_object');

  // x-api-key providers use the same prompt and validation path.
  let xApiKey = '';
  await generateAssistantWithCustom({
    apiKey: 'other-key',
    endpoint: 'https://api.example.org/v1/chat/completions',
    model: 'other-model',
    authHeader: 'x-api-key',
    request,
    cues,
    duration: 16,
    fetchImpl: (async (_url: string, init: RequestInit) => {
      xApiKey = (init.headers as Record<string, string>)['x-api-key'];
      return fakeResponse({ choices: [{ message: { content: valid } }] });
    }) as typeof fetch
  });
  assert.equal(xApiKey, 'other-key');

  // A provider that rejects response_format is retried without it.
  let secondBody = '';
  let retryCalls = 0;
  await generateAssistantWithCustom({
    apiKey: 'retry-key',
    endpoint: 'https://api.example.net/v1/chat/completions',
    model: 'retry-model',
    request,
    cues,
    duration: 16,
    fetchImpl: (async (_url: string, init: RequestInit) => {
      retryCalls += 1;
      if (retryCalls === 1) {
        return fakeResponse({ error: { message: 'response_format is not supported' } }, 400);
      }
      secondBody = String(init.body);
      return fakeResponse({ choices: [{ message: { content: valid } }] });
    }) as typeof fetch
  });
  assert.ok(secondBody);
  assert.equal(JSON.parse(secondBody).response_format, undefined);

  let rejected: Error | null = null;
  try {
    await generateAssistantWithCustom({
      apiKey: 'bad-key',
      endpoint: 'https://api.example.com/v1/chat/completions',
      model: 'bad-model',
      request,
      cues,
      duration: 16,
      fetchImpl: (async () => fakeResponse({ error: { message: 'bad-key was rejected' } }, 401)) as typeof fetch
    });
  } catch (cause: any) {
    rejected = cause as Error;
  }
  assert.ok(rejected);
  assert.match(rejected!.message, /Check your endpoint, model and API key/);
  assert.doesNotMatch(rejected!.message, /bad-key/);

  await assert.rejects(
    generateAssistantWithCustom({ apiKey: '', endpoint: 'https://api.example.com', model: 'm', request, cues, duration: 16 }),
    /Add an API key/
  );

  console.log('CUSTOM PROVIDER TEST PASSED');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
