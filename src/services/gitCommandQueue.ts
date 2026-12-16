type QueueEntry = {
  run: () => void;
  reject(error: Error): void;
};

export class GitCommandQueue {
  private readonly queue: QueueEntry[] = [];
  private activeCount = 0;

  constructor(private readonly concurrency: number) {}

  run<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const runTask = () => {
        this.activeCount += 1;
        task()
          .then(resolve, reject)
          .finally(() => {
            this.activeCount -= 1;
            this.drain();
          });
      };
      this.queue.push({ run: runTask, reject });
      this.drain();
    });
  }

  clearPending(error: Error): void {
    const pending = this.queue.splice(0);
    for (const entry of pending) {
      entry.reject(error);
    }
  }

  private drain(): void {
    while (this.activeCount < this.concurrency && this.queue.length > 0) {
      const next = this.queue.shift();
      next?.run();
    }
  }
}
