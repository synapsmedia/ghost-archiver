/** Limits how many async tasks run at once. */
export class Semaphore {
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly limit: number) {}

  async use<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }
}

/**
 * A queue that keeps growing while it runs: workers push newly discovered
 * items, and `run()` resolves once the queue is empty and no item is still
 * being processed. Workers must handle their own errors.
 */
export class WorkQueue<T> {
  private readonly items: T[] = [];
  private active = 0;
  private idle: (() => void)[] = [];

  constructor(
    private readonly concurrency: number,
    private readonly worker: (item: T) => Promise<void>,
  ) {}

  push(item: T): void {
    this.items.push(item);
    this.wake();
  }

  get pending(): number {
    return this.items.length + this.active;
  }

  async run(): Promise<void> {
    await Promise.all(Array.from({ length: this.concurrency }, () => this.loop()));
  }

  private wake(): void {
    const waiting = this.idle;
    this.idle = [];
    for (const resolve of waiting) resolve();
  }

  private async loop(): Promise<void> {
    for (;;) {
      const item = this.items.shift();
      if (item === undefined) {
        if (this.active === 0) {
          this.wake();
          return;
        }
        await new Promise<void>((resolve) => this.idle.push(resolve));
        continue;
      }
      this.active++;
      try {
        await this.worker(item);
      } finally {
        this.active--;
        this.wake();
      }
    }
  }
}
