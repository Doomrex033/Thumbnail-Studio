/**
 * Phase 4 runtime tests against the scripted fake server (no GGUF, no model):
 * health, chat, streaming, cancellation and idle unload.
 *
 * Run: npx tsx scripts/llm-runtime-test.ts
 */
import path from 'node:path';
import { LlmRuntime } from '../src/main/ai/llm-runtime';

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const runtime = new LlmRuntime({
    serverBinary: process.execPath,
    serverArgsPrefix: [path.join(process.cwd(), 'scripts', 'fake-llama-server.cjs')],
    modelPath: path.join(process.cwd(), 'test-assets', 'faces', 'group.jpg'),
    idleMs: 1200,
    loadTimeoutMs: 15000
  });

  try {
    await runtime.start('fake-pack');
    const status = runtime.status();
    expect(status.state === 'ready', `Server should be ready, got ${status.state} ${status.error ?? ''}.`);
    expect(status.modelId === 'fake-pack', 'Status should report the active model.');

    const chat = await runtime.chat('fake-pack', {
      messages: [{ role: 'user', content: 'hello' }],
      maxTokens: 64
    });
    expect(chat.content.includes('"titles"'), 'Chat should return the scripted JSON.');
    expect(chat.finishReason === 'stop', 'Chat should report the finish reason.');

    let streamed = '';
    for await (const token of runtime.stream('fake-pack', {
      messages: [{ role: 'user', content: 'stream' }],
      maxTokens: 64
    })) {
      streamed += token;
    }
    expect(streamed.length > 0, 'Streaming should yield content.');

    const controller = new AbortController();
    let cancelled = false;
    try {
      for await (const token of runtime.stream('fake-pack', {
        messages: [{ role: 'user', content: 'cancel me' }],
        signal: controller.signal
      })) {
        if (token.length) {
          controller.abort();
        }
      }
    } catch (cause: any) {
      cancelled = cause?.name === 'AbortError';
    }
    expect(cancelled, 'Aborting a stream should surface an AbortError.');

    const afterCancel = await runtime.chat('fake-pack', {
      messages: [{ role: 'user', content: 'still alive?' }],
      maxTokens: 32
    });
    expect(afterCancel.content.length > 0, 'The server should stay healthy after a cancellation.');

    await delay(1800);
    expect(runtime.status().state === 'stopped', 'The idle timer should unload the model.');

    await runtime.start('fake-pack');
    expect(runtime.status().state === 'ready', 'The runtime should start again after an idle unload.');
    await runtime.stop();
    expect(runtime.status().state === 'stopped', 'stop() should clear the status.');

    console.log('LLM RUNTIME TEST PASSED');
  } finally {
    await runtime.stop();
    runtime.dispose();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
