/**
 * Resource Lifecycle, Bounded Caching & Abort Timeout Primitives
 *
 * Provides uniform cleanup contracts (`Disposable`), memory-bounded TTL/LRU
 * maps to prevent unbounded growth, and composable `AbortSignal` timeouts.
 */

export interface Disposable {
  dispose(): void | Promise<void>;
}

export interface BoundedTtlMapOptions {
  readonly maxEntries: number;
  readonly defaultTtlMs: number;
  readonly now?: () => number;
}

interface BoundedEntry<V> {
  readonly value: V;
  readonly expiresAt: number;
}

/**
 * Insertion-order LRU + TTL bounded Map.
 * Guarantees memory never exceeds `maxEntries` and expired items are evicted lazily on read/write.
 */
export class BoundedTtlMap<K, V> {
  private readonly store = new Map<K, BoundedEntry<V>>();
  private readonly maxEntries: number;
  private readonly defaultTtlMs: number;
  private readonly now: () => number;

  constructor(options: BoundedTtlMapOptions) {
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries));
    this.defaultTtlMs = Math.max(1, Math.floor(options.defaultTtlMs));
    this.now = options.now ?? (() => Date.now());
  }

  public get size(): number {
    this.pruneExpired();
    return this.store.size;
  }

  public get(key: K): V | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh LRU order
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  public set(key: K, value: V, ttlMs = this.defaultTtlMs): void {
    const effectiveTtl = Math.max(1, Math.floor(ttlMs));
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      this.pruneExpired();
      if (this.store.size >= this.maxEntries) {
        const oldestKey = this.store.keys().next().value;
        if (oldestKey !== undefined) {
          this.store.delete(oldestKey);
        }
      }
    }
    this.store.set(key, {
      value,
      expiresAt: this.now() + effectiveTtl,
    });
  }

  public delete(key: K): boolean {
    return this.store.delete(key);
  }

  public clear(): void {
    this.store.clear();
  }

  public pruneExpired(): number {
    const current = this.now();
    let removed = 0;
    for (const [key, entry] of this.store.entries()) {
      if (entry.expiresAt <= current) {
        this.store.delete(key);
        removed++;
      }
    }
    return removed;
  }
}

/**
 * Creates a fetch `AbortController` bounded by `timeoutMs` with an explicit cleanup handle.
 */
export function createTimeoutAbort(timeoutMs: number): {
  readonly controller: AbortController;
  readonly signal: AbortSignal;
  readonly clear: () => void;
} {
  const controller = new AbortController();
  const safeTimeout = Math.max(1, Math.floor(timeoutMs));
  const timer = setTimeout(() => controller.abort(), safeTimeout);
  if (typeof (timer as { unref?: () => void }).unref === 'function') {
    (timer as { unref: () => void }).unref();
  }
  return {
    controller,
    signal: controller.signal,
    clear: () => clearTimeout(timer),
  };
}
