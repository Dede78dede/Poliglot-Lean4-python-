/**
 * Admin-Gated Real-Time Debug Mode Drawer
 *
 * Streams redacted structured backend logs via authenticated SSE (`fetch` +
 * `ReadableStream` with in-memory Bearer header — never query-string tokens),
 * supports level/service/text filtering, pause/resume buffering, buffer clear,
 * expandable detail inspection, and safe JSON/NDJSON/TXT download.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, Pause, Play, RefreshCw, Trash2, X } from 'lucide-react';
import type { LogEntry, LogLevel } from '../../../shared/logging/logger';
import { API_ENDPOINTS } from '../../../shared/config/api-endpoints';
import {
  DEBUG_LOG_FORMATS,
  DEBUG_STREAM_EVENTS,
  HTTP_HEADERS,
  type DebugLogFormat,
} from '../../../shared/constants/domain';
import { authorizedFetch, getSessionBearerToken } from '../../services/auth/api-client';
import { safeParseJson } from '../../../shared/utils/json';

export interface DebugModeDrawerProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
}

type StreamState = 'connecting' | 'live' | 'paused' | 'error';
type LevelFilter = 'all' | LogLevel;

const LEVEL_OPTIONS: ReadonlyArray<LevelFilter> = ['all', 'debug', 'info', 'warn', 'error'];

const LEVEL_RANK: Readonly<Record<LogLevel, number>> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const LEVEL_TEXT_CLASS: Readonly<Record<LogLevel, string>> = {
  debug: 'text-slate-400',
  info: 'text-sky-300',
  warn: 'text-amber-300',
  error: 'text-rose-300',
};

const MAX_CLIENT_ENTRIES = 500;

/** Serializes filtered log entries into downloadable JSON, NDJSON, or plain text. */
export function formatClientDebugExport(
  entries: readonly LogEntry[],
  format: DebugLogFormat,
): { readonly content: string; readonly mimeType: string } {
  if (format === DEBUG_LOG_FORMATS.NDJSON) {
    return {
      content: entries.map((e) => JSON.stringify(e)).join('\n'),
      mimeType: 'application/x-ndjson;charset=utf-8',
    };
  }
  if (format === DEBUG_LOG_FORMATS.TXT) {
    const content = entries
      .map((e) => {
        const dur = e.durationMs !== undefined ? ` (${e.durationMs}ms)` : '';
        const details = e.details ? ` ${JSON.stringify(e.details)}` : '';
        return `${e.timestamp} [${e.level.toUpperCase()}] [${e.service}] [${e.correlationId}] ${e.message}${dur}${details}`;
      })
      .join('\n');
    return { content, mimeType: 'text/plain;charset=utf-8' };
  }
  return {
    content: JSON.stringify(entries, null, 2),
    mimeType: 'application/json;charset=utf-8',
  };
}

function parseSseChunk(
  chunk: string,
  onEvent: (eventName: string, data: string) => void,
): string {
  const blocks = chunk.split('\n\n');
  const remainder = blocks.pop() ?? '';
  for (const block of blocks) {
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (dataLines.length > 0) {
      onEvent(eventName, dataLines.join('\n'));
    }
  }
  return remainder;
}

/** Accessible slide-over drawer displaying live redacted backend logs for administrators. */
export function DebugModeDrawer({ isOpen, onClose }: DebugModeDrawerProps): React.JSX.Element | null {
  const [entries, setEntries] = useState<readonly LogEntry[]>([]);
  const [streamState, setStreamState] = useState<StreamState>('connecting');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [levelFilter, setLevelFilter] = useState<LevelFilter>('all');
  const [serviceFilter, setServiceFilter] = useState('');
  const [query, setQuery] = useState('');
  const [isPaused, setIsPaused] = useState(false);
  const [pendingWhilePaused, setPendingWhilePaused] = useState(0);
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);
  const [connectAttempt, setConnectAttempt] = useState(0);

  const isPausedRef = useRef(isPaused);
  const bufferedWhilePausedRef = useRef<LogEntry[]>([]);
  useEffect(() => {
    isPausedRef.current = isPaused;
  }, [isPaused]);

  const appendEntry = useCallback((entry: LogEntry) => {
    if (isPausedRef.current) {
      bufferedWhilePausedRef.current.push(entry);
      if (bufferedWhilePausedRef.current.length > MAX_CLIENT_ENTRIES) {
        bufferedWhilePausedRef.current.shift();
      }
      setPendingWhilePaused(bufferedWhilePausedRef.current.length);
      return;
    }
    setEntries((prev) => {
      const next = [...prev, entry];
      return next.length > MAX_CLIENT_ENTRIES ? next.slice(-MAX_CLIENT_ENTRIES) : next;
    });
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen) return;

    const controller = new AbortController();
    let cancelled = false;

    const connect = async (): Promise<void> => {
      setStreamState('connecting');
      setErrorMessage(null);

      try {
        const headers: Record<string, string> = { Accept: 'text/event-stream' };
        const token = getSessionBearerToken();
        if (token) {
          headers[HTTP_HEADERS.AUTHORIZATION] = `Bearer ${token}`;
        }

        const response = await fetch(API_ENDPOINTS.debug.stream, {
          headers,
          signal: controller.signal,
        });

        if (cancelled) return;
        if (!response.ok) {
          setStreamState('error');
          setErrorMessage(
            response.status === 401 || response.status === 403
              ? 'Accesso negato: privilegi amministratore richiesti.'
              : `Connessione stream fallita (HTTP ${response.status}).`,
          );
          return;
        }

        setStreamState(isPausedRef.current ? 'paused' : 'live');

        if (!response.body || typeof response.body.getReader !== 'function') {
          const snapshotRes = await authorizedFetch(API_ENDPOINTS.debug.logs);
          if (snapshotRes.ok) {
            const payload = (await snapshotRes.json()) as { entries?: LogEntry[] };
            if (!cancelled && Array.isArray(payload.entries)) {
              setEntries(payload.entries.slice(-MAX_CLIENT_ENTRIES));
            }
          }
          return;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (!cancelled) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          buffer = parseSseChunk(buffer, (eventName, rawData) => {
            const parsed = safeParseJson(rawData);
            if (!parsed.ok) return;

            if (eventName === DEBUG_STREAM_EVENTS.CONNECTED) {
              const data = parsed.value as { backlog?: LogEntry[] };
              if (Array.isArray(data.backlog)) {
                setEntries(data.backlog.slice(-MAX_CLIENT_ENTRIES));
              }
            } else if (eventName === DEBUG_STREAM_EVENTS.LOG) {
              appendEntry(parsed.value as LogEntry);
            } else if (eventName === DEBUG_STREAM_EVENTS.CLEARED) {
              bufferedWhilePausedRef.current = [];
              setPendingWhilePaused(0);
              setEntries([]);
            }
          });
        }
      } catch (err: unknown) {
        if (cancelled || controller.signal.aborted) return;
        setStreamState('error');
        setErrorMessage(
          err instanceof Error ? err.message : 'Connessione al flusso di log interrotta.',
        );
      }
    };

    void connect();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [isOpen, connectAttempt, appendEntry]);

  const togglePause = (): void => {
    setIsPaused((currentlyPaused) => {
      const nextPaused = !currentlyPaused;
      isPausedRef.current = nextPaused;
      if (!nextPaused) {
        const queued = bufferedWhilePausedRef.current;
        bufferedWhilePausedRef.current = [];
        setPendingWhilePaused(0);
        if (queued.length > 0) {
          setEntries((prev) => [...prev, ...queued].slice(-MAX_CLIENT_ENTRIES));
        }
        setStreamState((cur) => (cur === 'error' ? 'error' : 'live'));
      } else {
        setStreamState((cur) => (cur === 'error' ? 'error' : 'paused'));
      }
      return nextPaused;
    });
  };

  const handleClear = async (): Promise<void> => {
    setEntries([]);
    bufferedWhilePausedRef.current = [];
    setPendingWhilePaused(0);
    setExpandedIndex(null);
    try {
      await authorizedFetch(API_ENDPOINTS.debug.clear, { method: 'DELETE' });
    } catch {
      // Local clear still succeeds even if server is momentarily unreachable
    }
  };

  const filteredEntries = useMemo(() => {
    const minRank = levelFilter === 'all' ? 0 : LEVEL_RANK[levelFilter];
    const svc = serviceFilter.trim().toLowerCase();
    const q = query.trim().toLowerCase();

    return entries.filter((entry) => {
      if (LEVEL_RANK[entry.level] < minRank) return false;
      if (svc && !entry.service.toLowerCase().includes(svc)) return false;
      if (q) {
        const haystack = `${entry.message} ${entry.service} ${entry.correlationId} ${entry.details ? JSON.stringify(entry.details) : ''}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [entries, levelFilter, serviceFilter, query]);

  const handleDownload = (format: DebugLogFormat): void => {
    const source = filteredEntries.length > 0 ? filteredEntries : entries;
    const { content, mimeType } = formatClientDebugExport(source, format);
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `polyglot-debug-logs-${new Date().toISOString().replace(/[:.]/g, '-')}.${format}`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const resetFilters = (): void => {
    setLevelFilter('all');
    setServiceFilter('');
    setQuery('');
  };

  if (!isOpen) return null;

  const statusLabel: Record<StreamState, string> = {
    connecting: 'Connessione',
    live: 'Live',
    paused: pendingWhilePaused > 0 ? `In pausa (${pendingWhilePaused} nuovi)` : 'In pausa',
    error: 'Disconnesso',
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/60"
      role="dialog"
      aria-modal="true"
      aria-label="Debug Mode Log Console"
    >
      <div className="flex h-full w-full max-w-4xl flex-col border-l border-slate-800 bg-slate-950 text-slate-100">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-5 py-3.5">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-100">Debug Mode Console</h2>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <span>{statusLabel[streamState]}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {filteredEntries.length} / {entries.length} eventi
              </span>
              <span aria-hidden="true">·</span>
              <span>Log redatti lato server</span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={togglePause}
              className="flex items-center gap-1.5 whitespace-nowrap shrink-0 border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 transition-colors"
            >
              {isPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
              <span>{isPaused ? 'Riprendi' : 'Pausa'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleClear()}
              className="flex items-center gap-1.5 whitespace-nowrap shrink-0 border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 transition-colors"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Pulisci</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Chiudi console Debug Mode"
              className="flex items-center justify-center border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Filter & Export Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-900/50 px-5 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 border border-slate-800 bg-slate-950 p-0.5" role="group" aria-label="Filtro livello log">
              {LEVEL_OPTIONS.map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => setLevelFilter(lvl)}
                  aria-pressed={levelFilter === lvl}
                  className={`whitespace-nowrap px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                    levelFilter === lvl
                      ? 'bg-slate-800 text-slate-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {lvl}
                </button>
              ))}
            </div>

            <input
              type="text"
              value={serviceFilter}
              onChange={(e) => setServiceFilter(e.target.value)}
              placeholder="Servizio"
              aria-label="Filtra per servizio"
              className="w-32 border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
            />

            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Cerca messaggio o trace"
              aria-label="Cerca nei log"
              className="w-48 border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {([DEBUG_LOG_FORMATS.JSON, DEBUG_LOG_FORMATS.NDJSON, DEBUG_LOG_FORMATS.TXT] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                onClick={() => handleDownload(fmt)}
                className="flex items-center gap-1 whitespace-nowrap shrink-0 border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 transition-colors"
              >
                <Download className="h-3 w-3" />
                <span>{fmt.toUpperCase()}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Error Banner */}
        {errorMessage && (
          <div className="flex items-center justify-between gap-3 border-b border-rose-900 bg-rose-950/60 px-5 py-2 text-xs text-rose-200" role="alert">
            <span>{errorMessage}</span>
            <button
              type="button"
              onClick={() => setConnectAttempt((n) => n + 1)}
              className="flex items-center gap-1 whitespace-nowrap shrink-0 border border-rose-700 px-2.5 py-1 text-xs font-medium text-rose-100 hover:bg-rose-900/60"
            >
              <RefreshCw className="h-3 w-3" />
              <span>Riconnetti</span>
            </button>
          </div>
        )}

        {/* Log Entries */}
        <div className="flex-1 overflow-y-auto px-5 py-2">
          {filteredEntries.length === 0 ? (
            <div className="flex h-48 flex-col items-center justify-center gap-3 text-center">
              <p className="text-sm text-slate-400">
                {streamState === 'connecting'
                  ? 'Connessione al flusso dei log in corso...'
                  : 'Nessun evento corrisponde ai filtri attuali.'}
              </p>
              {(levelFilter !== 'all' || serviceFilter || query) && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
                >
                  Azzera filtri
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-slate-800/80">
              {filteredEntries.map((entry, idx) => {
                const isExpanded = expandedIndex === idx;
                return (
                  <div key={`${entry.timestamp}-${entry.correlationId}-${idx}`} className="py-2">
                    <button
                      type="button"
                      onClick={() => setExpandedIndex(isExpanded ? null : idx)}
                      aria-expanded={isExpanded}
                      className="flex w-full flex-wrap items-baseline justify-between gap-2 text-left text-xs hover:bg-slate-900/60 px-2 py-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
                    >
                      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-2">
                        <span className="font-mono tabular-nums text-slate-500 shrink-0">
                          {entry.timestamp.slice(11, 23)}
                        </span>
                        <span className={`font-mono font-semibold uppercase shrink-0 ${LEVEL_TEXT_CLASS[entry.level]}`}>
                          {entry.level}
                        </span>
                        <span className="text-slate-400 shrink-0">{entry.service}</span>
                        <span className="min-w-0 break-words text-slate-100">{entry.message}</span>
                      </div>
                      {entry.durationMs !== undefined && (
                        <span className="font-mono tabular-nums text-slate-500 shrink-0">
                          {entry.durationMs}ms
                        </span>
                      )}
                    </button>
                    {isExpanded && (
                      <div className="mt-1.5 border border-slate-800 bg-slate-900/50 px-3 py-2 text-xs font-mono text-slate-300 space-y-1">
                        <div>
                          <span className="text-slate-500">correlationId:</span> {entry.correlationId}
                          {entry.traceId ? ` · traceId: ${entry.traceId}` : ''}
                        </div>
                        {entry.details && (
                          <pre className="overflow-x-auto whitespace-pre-wrap break-all text-[11px] text-slate-300">
                            {JSON.stringify(entry.details, null, 2)}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
