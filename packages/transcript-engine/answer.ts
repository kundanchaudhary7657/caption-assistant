export type Patch = {
  response: string;
  offset: number;
  removed: number;
  addition: string;
};
export type Snapshot = {
  id: string;
  response: string;
  seq: number;
  text: string;
};
export function diff(response: string, old: string, next: string): Patch {
  if (next.startsWith(old))
    return {
      response,
      offset: old.length,
      removed: 0,
      addition: next.slice(old.length),
    };
  let start = 0,
    end = 0;
  while (start < old.length && old[start] === next[start]) start++;
  if (start > 0 && /[\uD800-\uDBFF]/.test(old[start - 1])) start--;
  while (
    end < Math.min(old.length, next.length) - start &&
    old[old.length - 1 - end] === next[next.length - 1 - end]
  )
    end++;
  if (end && /[\uDC00-\uDFFF]/.test(old[old.length - end])) end--;
  return {
    response,
    offset: start,
    removed: old.length - start - end,
    addition: next.slice(start, next.length - end),
  };
}
export class TemporaryWriteError extends Error {}
export class AnswerStream {
  lastSuccessfullyWrittenText = "";
  latest: Snapshot | undefined;
  paused = false;
  private cancelled = false;
  private retry?: ReturnType<typeof setTimeout>;
  get busy() {
    return this.running || !!this.retry;
  }
  cancel() {
    this.cancelled = true;
    clearTimeout(this.retry);
  }
  private running = false;
  private current = "";
  constructor(
    private write: (patch: Patch) => Promise<void>,
    private report: (reason: string) => void,
  ) {}
  accept(snapshot: Snapshot) {
    if (
      this.cancelled ||
      this.paused ||
      !snapshot.text ||
      (this.latest &&
        (snapshot.seq <= this.latest.seq ||
          snapshot.id !== this.latest.id ||
          snapshot.response !== this.latest.response))
    )
      return;
    this.latest = snapshot;
    clearTimeout(this.retry);
    this.retry = undefined;
    if (!this.running) void this.drain();
  }
  private async drain() {
    this.running = true;
    try {
      while (
        !this.cancelled &&
        this.latest &&
        this.latest.text !== this.lastSuccessfullyWrittenText
      ) {
        const { id, text } = this.latest;
        const patch = diff(id, this.lastSuccessfullyWrittenText, text);
        this.current =
          patch.removed ||
          patch.offset < this.lastSuccessfullyWrittenText.length
            ? "Correction pending"
            : "SwiftBridge paused";
        await this.write(patch);
        this.lastSuccessfullyWrittenText = text;
      }
    } catch (err) {
      if (this.cancelled) return;
      this.paused = !(err instanceof TemporaryWriteError);
      if (!this.paused)
        this.retry = setTimeout(() => {
          this.retry = undefined;
          if (!this.cancelled && !this.running) void this.drain();
        }, 15000);
      this.report(
        this.current +
          ": " +
          (err instanceof Error ? err.message : "Write failed"),
      );
    } finally {
      this.running = false;
    }
  }
}
