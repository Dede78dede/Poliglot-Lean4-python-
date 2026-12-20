/**
 * Typed Internal Observer Bus (Pub-Sub)
 *
 * Provides lightweight, strongly-typed event subscriptions with Disposable
 * unsubscribe handles, bounded listener limits, and isolated listener errors
 * so one failing observer never disrupts sibling subscribers or callers.
 */

import type { Disposable } from '../utils/lifecycle';

export type ObserverListener<Payload> = (payload: Payload) => void;

export interface ObserverSubscription extends Disposable {
  readonly unsubscribe: () => void;
}

export interface ObserverBusOptions {
  /** Maximum concurrent listeners allowed per event channel. Defaults to 100. */
  readonly maxListenersPerEvent?: number;
  /** Optional hook invoked when a listener throws synchronously. */
  readonly onListenerError?: (event: string, error: unknown) => void;
}

const DEFAULT_MAX_LISTENERS = 100;

/**
 * Strongly-typed in-process publish/subscribe bus keyed by an event map.
 */
export class ObserverBus<TEventMap extends object> {
  private readonly channels = new Map<keyof TEventMap, Set<ObserverListener<never>>>();
  private readonly maxListenersPerEvent: number;
  private readonly onListenerError: ((event: string, error: unknown) => void) | undefined;

  /** Creates an ObserverBus with optional listener caps and error callback. */
  constructor(options: ObserverBusOptions = {}) {
    this.maxListenersPerEvent = Math.max(1, options.maxListenersPerEvent ?? DEFAULT_MAX_LISTENERS);
    this.onListenerError = options.onListenerError;
  }

  /** Subscribes a listener to a typed event channel and returns a Disposable handle. */
  public subscribe<K extends keyof TEventMap>(
    event: K,
    listener: ObserverListener<TEventMap[K]>,
  ): ObserverSubscription {
    let set = this.channels.get(event);
    if (!set) {
      set = new Set();
      this.channels.set(event, set);
    }
    const typedListener = listener as ObserverListener<never>;
    if (!set.has(typedListener) && set.size >= this.maxListenersPerEvent) {
      throw new Error(
        `ObserverBus listener cap (${this.maxListenersPerEvent}) exceeded for event "${String(event)}"`,
      );
    }
    set.add(typedListener);

    let active = true;
    const unsubscribe = (): void => {
      if (!active) return;
      active = false;
      const current = this.channels.get(event);
      if (!current) return;
      current.delete(typedListener);
      if (current.size === 0) {
        this.channels.delete(event);
      }
    };

    return {
      unsubscribe,
      dispose: unsubscribe,
    };
  }

  /** Emits a payload to all listeners subscribed to the specified channel. */
  public emit<K extends keyof TEventMap>(event: K, payload: TEventMap[K]): void {
    const set = this.channels.get(event);
    if (!set || set.size === 0) return;

    const snapshot = Array.from(set);
    for (const rawListener of snapshot) {
      try {
        (rawListener as ObserverListener<TEventMap[K]>)(payload);
      } catch (error: unknown) {
        this.onListenerError?.(String(event), error);
      }
    }
  }

  /** Returns the current subscriber count for a channel or across all channels. */
  public listenerCount<K extends keyof TEventMap>(event?: K): number {
    if (event !== undefined) {
      return this.channels.get(event)?.size ?? 0;
    }
    let total = 0;
    for (const set of this.channels.values()) {
      total += set.size;
    }
    return total;
  }

  /** Removes all listeners from one channel or clears the entire bus. */
  public clear<K extends keyof TEventMap>(event?: K): void {
    if (event !== undefined) {
      this.channels.delete(event);
      return;
    }
    this.channels.clear();
  }
}

/** Shared timing/telemetry event schema emitted by typed observability wrappers. */
export interface OperationObservedEvent {
  readonly operation: string;
  readonly durationMs: number;
  readonly status: 'ok' | 'error';
  readonly timestamp: string;
  readonly errorMessage?: string;
}

export interface ObservabilityEventMap {
  readonly 'operation:completed': OperationObservedEvent;
  readonly 'operation:retried': {
    readonly operation: string;
    readonly attempt: number;
    readonly maxAttempts: number;
    readonly errorMessage: string;
  };
}

/** Shared lightweight observability event bus for internal timing and retry events. */
export const observabilityBus = new ObserverBus<ObservabilityEventMap>({
  maxListenersPerEvent: 50,
});
