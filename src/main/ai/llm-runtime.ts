import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { assetRoot } from '../util/assets';
import { logsRoot } from '../util/paths';
import { findModelPack } from './models';
import { killProcessTree } from '../video/ffmpeg-util';
import type { LlmStatus } from '../../shared/types';

/**
 * Local llama.cpp server lifecycle. The server binds 127.0.0.1 on a random
 * port with a per-launch bearer token, is unloaded after two idle minutes, and
 * is killed with its whole process tree on quit. Nothing here touches the
 * internet and the renderer never learns the port or the key.
 */

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  messages: ChatMessage[];
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  /** Ask llama-server for a JSON object response. */
  json?: boolean;
  /** Override the idle unload for this request. */
  signal?: AbortSignal;
}

export interface ChatResult {
  content: string;
  modelId: string;
  finishReason: string;
}

export interface LlmRuntimeOptions {
  /** Milliseconds without a request before the server is stopped. */
  idleMs?: number;
  /** Health-check timeout while loading. */
  loadTimeoutMs?: number;
  /** Injection point for tests: start a scripted server instead of llama.cpp. */
  serverBinary?: string;
  /** Extra argv placed before llama.cpp's own flags (used by the fake test server). */
  serverArgsPrefix?: string[];
  modelPath?: string;
}

const DEFAULT_IDLE_MS = 120_000;
const LOAD_TIMEOUT_MS = 60_000;
const MAX_LOG_BYTES = 2 * 1024 * 1024;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error('Could not reserve a local port.'))));
    });
  });
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** Remove model "thinking" blocks (e.g. Qwen/DeepSeek-style tags) and stray control tokens. */
export function stripThinking(text: string): string {
  return text
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
    .replace(/<\|thinking\|>[\s\S]*?<\|\/thinking\|>/gi, '')
    .replace(/^\s*\/no_think\s*/i, '')
    .trim();
}

/** Pull the first JSON object out of a model reply, tolerating stray prose. */
export function extractJsonObject(text: string): string | null {
  const cleaned = stripThinking(text).replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const start = cleaned.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < cleaned.length; index += 1) {
    const char = cleaned[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return cleaned.slice(start, index + 1);
    }
  }
  return null;
}

function llamaBinary(): string {
  const override = process.env.THUMBNAIL_STUDIO_LLAMA;
  if (override && existsSync(override)) return override;
  const root = path.join(assetRoot(), 'llama');
  const candidates = process.platform === 'win32'
    ? ['llama-server.exe', 'llama-server']
    : ['llama-server', 'llama-server.exe'];
  for (const name of candidates) {
    const candidate = path.join(root, name);
    if (existsSync(candidate)) return candidate;
  }
  return path.join(root, candidates[0]);
}

function openLog(): { write: (line: string) => void; close: () => void } {
  try {
    const dir = logsRoot();
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'llm.log');
    try {
      if (statSync(file).size > MAX_LOG_BYTES) {
        renameSync(file, `${file}.1`);
      }
    } catch {
      // No log yet.
    }
    const stream = createWriteStream(file, { flags: 'a' });
    return {
      write(line: string) {
        stream.write(`${new Date().toISOString()} ${line}\n`);
      },
      close() {
        stream.end();
      }
    };
  } catch {
    return { write: () => undefined, close: () => undefined };
  }
}

export class LlmRuntime {
  private options: Required<Pick<LlmRuntimeOptions, 'idleMs' | 'loadTimeoutMs'>> & LlmRuntimeOptions;
  private child: ChildProcessWithoutNullStreams | null = null;
  private port = 0;
  private apiKey = '';
  private currentModelId: string | null = null;
  private state: LlmStatus['state'] = 'stopped';
  private lastError: string | undefined;
  private idleTimer: NodeJS.Timeout | null = null;
  private startPromise: Promise<void> | null = null;
  private log = openLog();
  private stderrTail = '';

  constructor(options: LlmRuntimeOptions = {}) {
    this.options = {
      idleMs: options.idleMs ?? DEFAULT_IDLE_MS,
      loadTimeoutMs: options.loadTimeoutMs ?? LOAD_TIMEOUT_MS,
      ...options
    };
  }

  status(): LlmStatus {
    return {
      state: this.state,
      modelId: this.currentModelId,
      ...(this.lastError ? { error: this.lastError } : {})
    };
  }

  async start(modelId: string): Promise<void> {
    if (this.state === 'ready' && this.currentModelId === modelId) {
      this.touch();
      return;
    }
    if (this.startPromise) {
      await this.startPromise;
      if (this.state === 'ready' && this.currentModelId === modelId) return;
    }
    this.startPromise = this.launch(modelId).finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  async stop(): Promise<void> {
    this.clearIdle();
    const child = this.child;
    this.child = null;
    this.state = 'stopped';
    this.currentModelId = null;
    this.port = 0;
    this.apiKey = '';
    if (child) {
      killProcessTree(child.pid);
      await new Promise<void>(resolve => {
        if (child.exitCode !== null || child.killed) return resolve();
        const timer = setTimeout(resolve, 2500);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  /** Release the log file at app shutdown. */
  dispose(): void {
    this.log.close();
  }

  /** Run one non-streaming chat completion. Starts the server on demand. */
  async chat(modelId: string, request: ChatRequest): Promise<ChatResult> {
    await this.start(modelId);
    this.touch();
    const response = await this.post(request, false, request.signal);
    const body = await response.json() as any;
    const choice = body?.choices?.[0];
    const content = stripThinking(String(choice?.message?.content ?? ''));
    if (!content) {
      throw new Error('The local model returned an empty response.');
    }
    return {
      content,
      modelId: modelId,
      finishReason: String(choice?.finish_reason ?? 'stop')
    };
  }

  /** Run a streaming chat completion, yielding content deltas. */
  async *stream(modelId: string, request: ChatRequest): AsyncGenerator<string> {
    await this.start(modelId);
    this.touch();
    const response = await this.post(request, true, request.signal);
    if (!response.body) throw new Error('The local model did not return a stream.');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let received = false;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const raw of lines) {
          const line = raw.trim();
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          try {
            const parsed = JSON.parse(data);
            const delta = parsed?.choices?.[0]?.delta?.content;
            if (typeof delta === 'string' && delta.length) {
              received = true;
              yield delta;
            }
          } catch {
            // A partial SSE frame; the next read completes it.
          }
        }
      }
    } finally {
      reader.releaseLock();
      this.touch();
    }
    if (!received) this.touch();
  }

  private async launch(modelId: string): Promise<void> {
    await this.stop();
    this.lastError = undefined;
    this.state = 'loading';
    this.currentModelId = modelId;
    try {
      const modelPath = this.options.modelPath ?? await this.resolveModelPath(modelId);
      const binary = this.options.serverBinary ?? llamaBinary();
      if (!this.options.serverBinary && !existsSync(binary)) {
        throw new Error(
          'The local AI runtime is missing. Install the app with the llama.cpp support files (assets/llama/llama-server.exe).'
        );
      }

      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          await this.spawnServer(binary, modelPath, modelId);
          break;
        } catch (cause: any) {
          if (attempt === 1 || !/EADDRINUSE/i.test(String(cause?.message || cause))) throw cause;
        }
      }
      await this.waitForHealth();
      this.state = 'ready';
      this.touch();
    } catch (cause: any) {
      this.lastError = cause?.message || String(cause);
      this.state = 'error';
      await this.stop();
      this.state = 'error';
      this.lastError = cause?.message || String(cause);
      throw new Error(this.lastError);
    }
  }

  private async resolveModelPath(modelId: string): Promise<string> {
    const pack = await findModelPack(modelId);
    if (!pack) throw new Error(`The local model "${modelId}" is not installed. Import a GGUF model from the AI Panel.`);
    // pack.path is the model file (current format) or a legacy model directory.
    if (existsSync(pack.path)) {
      try {
        if (statSync(pack.path).isDirectory()) return path.join(pack.path, 'model.gguf');
      } catch { /* treat as file path */ }
      return pack.path;
    }
    return path.join(pack.path, 'model.gguf');
  }

  private async spawnServer(binary: string, modelPath: string, modelId: string): Promise<void> {
    const port = await freePort();
    const apiKey = randomBytes(32).toString('hex');
    const threads = Math.max(1, (os_threads() ?? 4) - 1);
    const args = [
      '-m', modelPath,
      '--host', '127.0.0.1',
      '--port', String(port),
      '--api-key', apiKey,
      '-c', '8192',
      '-t', String(threads),
      '-ngl', '0',
      '--no-webui',
      '--offline',
      '--log-verbosity', '1',
      '--parallel', '1',
      '--cont-batching'
    ];
    this.log.write(`starting ${binary} model=${modelId} port=${port}`);
    const debug = process.env.THUMBNAIL_STUDIO_DEBUG_LLM === '1';
    const child = spawn(binary, [...(this.options.serverArgsPrefix ?? []), ...args], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    }) as unknown as ChildProcessWithoutNullStreams;
    child.stdout.on('data', chunk => {
      if (debug) this.log.write(`[out] ${String(chunk).trimEnd()}`);
    });
    child.stderr.on('data', chunk => {
      const text = String(chunk);
      this.stderrTail = `${this.stderrTail}${text}`.slice(-4000);
      // Keep prompt/transcript text out of the on-disk log unless the user
      // explicitly enables local troubleshooting with THUMBNAIL_STUDIO_DEBUG_LLM=1.
      if (debug) this.log.write(`[err] ${text.trimEnd()}`);
    });
    child.on('exit', (code, signal) => {
      this.log.write(`server exited code=${code} signal=${signal}`);
      if (this.child === child) {
        this.child = null;
        if (this.state !== 'stopped') {
          this.state = 'error';
          this.lastError = `The local model stopped unexpectedly (code ${code ?? 'unknown'}).`;
        }
      }
    });
    child.on('error', cause => {
      this.stderrTail = `${this.stderrTail}${cause.message}`.slice(-4000);
    });
    this.child = child;
    this.port = port;
    this.apiKey = apiKey;
    this.currentModelId = modelId;
  }

  private async waitForHealth(): Promise<void> {
    const deadline = Date.now() + this.options.loadTimeoutMs;
    while (Date.now() < deadline) {
      if (!this.child) {
        throw new Error(this.lastError || this.stderrTail.slice(-500) || 'The local model failed to start.');
      }
      try {
        const response = await fetch(`http://127.0.0.1:${this.port}/health`, {
          headers: { Authorization: `Bearer ${this.apiKey}` }
        });
        if (response.ok) {
          const body = await response.json().catch(() => ({})) as any;
          if (body?.status === 'ok' || body?.status === 'ready' || body?.status === undefined) return;
        }
      } catch {
        // Still loading.
      }
      await delay(250);
    }
    const tail = this.stderrTail.trim().split('\n').slice(-3).join(' ');
    throw new Error(`The local model did not become ready in ${Math.round(this.options.loadTimeoutMs / 1000)}s.${tail ? ` ${tail}` : ''}`);
  }

  private async post(request: ChatRequest, stream: boolean, signal?: AbortSignal): Promise<Response> {
    if (!this.port || !this.child) throw new Error('The local model is not running.');
    const payload: Record<string, unknown> = {
      model: 'local',
      messages: request.messages,
      temperature: request.temperature ?? 0.7,
      top_p: request.topP ?? 0.9,
      max_tokens: request.maxTokens ?? 1200,
      stream,
      // Harmless for models that don't support it; improves Qwen-style models.
      chat_template_kwargs: { enable_thinking: false }
    };
    if (request.json) payload.response_format = { type: 'json_object' };

    const send = async (body: Record<string, unknown>) => {
      try {
        return await fetch(`http://127.0.0.1:${this.port}/v1/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.apiKey}`
          },
          body: JSON.stringify(body),
          signal
        });
      } catch (cause: any) {
        if (cause?.name === 'AbortError') throw cause;
        throw new Error(`Could not talk to the local model: ${cause?.message || cause}`);
      }
    };

    let response = await send(payload);
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      // Some GGUF models/templates reject json mode or template kwargs; retry plainly.
      const canRetry = (response.status === 400 || response.status === 422 || response.status === 500)
        && (payload.response_format !== undefined || payload.chat_template_kwargs !== undefined);
      if (canRetry) {
        const fallback = { ...payload };
        delete fallback.response_format;
        delete fallback.chat_template_kwargs;
        response = await send(fallback);
        if (response.ok) return response;
        const fallbackText = await response.text().catch(() => '');
        throw new Error(`The local model returned HTTP ${response.status}${fallbackText ? `: ${fallbackText.slice(0, 300)}` : text ? `: ${text.slice(0, 300)}` : ''}`);
      }
      throw new Error(`The local model returned HTTP ${response.status}${text ? `: ${text.slice(0, 300)}` : ''}`);
    }
    return response;
  }

  private touch(): void {
    this.clearIdle();
    if (this.options.idleMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      void this.stop();
    }, this.options.idleMs);
    this.idleTimer.unref?.();
  }

  private clearIdle(): void {
    if (!this.idleTimer) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }
}

function os_threads(): number | undefined {
  try {
    return os.cpus().length;
  } catch {
    return undefined;
  }
}

let shared: LlmRuntime | null = null;

/** App-wide runtime so the scheduler can unload it before ffmpeg work. */
export function llmRuntime(): LlmRuntime {
  shared ??= new LlmRuntime();
  return shared;
}
