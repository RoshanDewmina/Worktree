export class TaskScheduler {
  private queue: string[] = []
  private queued = new Set<string>()
  private running = false

  constructor(private readonly processor: (taskId: string) => Promise<void>) {}

  schedule(taskId: string) {
    if (this.queued.has(taskId)) {
      return
    }

    this.queued.add(taskId)
    this.queue.push(taskId)
    void this.flush()
  }

  private async flush() {
    if (this.running) {
      return
    }

    this.running = true

    while (this.queue.length > 0) {
      const taskId = this.queue.shift()
      if (!taskId) {
        continue
      }

      this.queued.delete(taskId)
      await this.processor(taskId)
    }

    this.running = false
  }
}
