/** Conservative UTF-16 accounting bounds retained preview strings across long gallery sessions. */
export class CommunityPreviewCache<T> {
  private entries = new Map<string, { value: T; bytes: number }>();
  private retainedBytes = 0;

  constructor(
    private readonly byteBudget: number,
    private readonly maxEntries = 24
  ) {}

  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, bytes: number): T {
    this.delete(key);
    if (bytes > this.byteBudget) return value;
    this.entries.set(key, { value, bytes });
    this.retainedBytes += bytes;
    while (this.entries.size > this.maxEntries || this.retainedBytes > this.byteBudget) {
      this.delete(this.entries.keys().next().value!);
    }
    return value;
  }

  delete(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.retainedBytes -= entry.bytes;
    this.entries.delete(key);
  }

  keys(): IterableIterator<string> {
    return this.entries.keys();
  }
}
