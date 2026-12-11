/**
 * One heavy task at a time. The app runs ffmpeg/whisper/ONNX/LLM work on a
 * single queue so two jobs never compete for the same CPU or memory.
 *
 * The scheduler is intentionally tiny: tasks are chained, and callers await
 * their turn. The LLM unloader is injected by the runtime module so this file
 * stays dependency-free (and testable) until Phase 4 wires it up.
 */
export class ComputeScheduler {
  private chain: Promise<unknown> = Promise.resolve();
  private current: string | null = null;
  private llmUnloader: (() => Promise<void>) | null = null;

  setLlmUnloader(unloader: (() => Promise<void>) | null): void {
    this.llmUnloader = unloader;
  }

  async withHeavyTask<T>(label: string, task: () => Promise<T>): Promise<T> {
    const run = this.chain.then(async () => {
      this.current = label;
      try {
        return await task();
      } finally {
        this.current = null;
      }
    });
    // Keep the queue alive after a failed job; the failure still reaches the
    // caller through `run`.
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Free the LLM before an ffmpeg/whisper-heavy job starts. */
  async unloadLlm(): Promise<void> {
    if (!this.llmUnloader) return;
    try {
      await this.llmUnloader();
    } catch {
      // Unloading is best-effort: a missing server must never block exports.
    }
  }

  activeTask(): string | null {
    return this.current;
  }
}

export const computeScheduler = new ComputeScheduler();
