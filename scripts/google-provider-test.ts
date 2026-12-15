import assert from 'node:assert/strict';
import type { AssistantRequest, SubtitleCue } from '../src/shared/types';
import { generateAssistantWithGoogle, GOOGLE_MODEL } from '../src/main/ai/google';

/** Offline checks for the Google path: no real key, no network, no video. */
const cues: SubtitleCue[] = [
  {
    id: 'c1',
    start: 0,
    end: 6,
    text: 'Welcome to this quick tutorial on cutting dead air and making vertical shorts from a long video.'
  },
  {
    id: 'c2',
    start: 6,
    end: 12,
    text: 'The tool finds the strongest moments, writes a title and description, then picks a clean thumbnail frame.'
  }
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
    'Start with a rough cut, let the tools do the tedious work, then review the results before exporting.'
  ].join('\n'),
  tags: ['video editing', 'shorts', 'captions', 'thumbnail', 'creator tools', 'auto trim', 'workflow'],
  hashtags: ['#shorts', '#videoediting', '#creatortools'],
  hook: 'Turn one long recording into polished shorts, a thumbnail and ready-to-post packaging.',
  chapters: []
});

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(payload: unknown, calls: Call[]): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => payload
    } as Response;
  }) as typeof fetch;
}

async function main() {
  const calls: Call[] = [];
  const result = await generateAssistantWithGoogle({
    apiKey: 'test-key',
    request,
    cues,
    duration: 12,
    fetchImpl: fakeFetch(
      {
        candidates: [
          {
            content: {
              parts: [
                { text: 'internal reasoning', thought: true },
                { text: '```json\n' + valid + '\n```' }
              ]
            }
          }
        ]
      },
      calls
    )
  });

  assert.equal(result.titles.length, 5);
  assert.ok(result.description.length > 200);
  assert.ok(result.tags.length >= 5);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith(
    `https://generativelanguage.googleapis.com/v1beta/models/${GOOGLE_MODEL}:generateContent`
  ));
  assert.equal(calls[0].url.includes('test-key'), false);
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(headers['x-goog-api-key'], 'test-key');
  const body = JSON.parse(String(calls[0].init.body));
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.ok(body.systemInstruction.parts[0].text.includes('YouTube packaging assistant'));

  await assert.rejects(
    generateAssistantWithGoogle({
      apiKey: '',
      request,
      cues,
      duration: 12,
      fetchImpl: fakeFetch({}, calls)
    }),
    /Add a Google AI API key/
  );

  let rejected: Error | null = null;
  try {
    await generateAssistantWithGoogle({
      apiKey: 'bad-key',
      request,
      cues,
      duration: 12,
      fetchImpl: (async () => ({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        json: async () => ({ error: { message: 'API key not valid' } })
      }) as Response) as typeof fetch
    });
  } catch (cause: any) {
    rejected = cause as Error;
  }
  assert.ok(rejected);
  assert.match(rejected!.message, /Check your API key/);

  console.log('GOOGLE PROVIDER TEST PASSED');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
