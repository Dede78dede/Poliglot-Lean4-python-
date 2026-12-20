import type { Server as HttpServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { z } from 'zod';
import type { WorkspaceStore } from './workspace-store';
import { createLogger } from '../../../../shared/logging/logger';
import { getErrorMessage } from '../../../../shared/errors/error-utils';
import { isAllowedOrigin } from '../../../../shared/security/mcp-origin';
import { parseJsonWithSchema } from '../../../../shared/utils/json';
import type { Disposable } from '../../../../shared/utils/lifecycle';
import {
  dispatchRelayMessage,
  type RelayClientConnection,
} from './blueprint-relay-handlers';

const logger = createLogger('blueprint-relay');

const MAX_RELAY_PAYLOAD_BYTES = 256 * 1024;
const HEARTBEAT_INTERVAL_MS = 30_000;
const HEARTBEAT_TIMEOUT_MS = 60_000;

const RelayMessageSchema = z.object({
  type: z.string().min(1).max(64),
  workspaceId: z.string().max(128).optional(),
  payload: z.record(z.string(), z.unknown()).default({}),
  requestId: z.string().max(128).optional(),
});

export type RelayMessage = z.infer<typeof RelayMessageSchema>;

export class BlueprintRelay implements Disposable {
  private readonly wss: WebSocketServer;
  private readonly clients = new Set<RelayClientConnection>();
  private readonly roomClients = new Map<string, Set<RelayClientConnection>>();
  private readonly store: WorkspaceStore;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  constructor(server: HttpServer, store: WorkspaceStore) {
    this.store = store;
    this.wss = new WebSocketServer({
      server,
      path: '/ws/collaboration',
      maxPayload: MAX_RELAY_PAYLOAD_BYTES,
      verifyClient: (info, callback) => {
        const origin = info.origin;
        const host = info.req.headers.host;
        if (origin !== undefined && !isAllowedOrigin(origin, host)) {
          logger.warn('Rejected cross-origin WebSocket upgrade', undefined, { origin, host });
          callback(false, 403, 'Forbidden origin');
          return;
        }
        callback(true);
      },
    });
    this.setupListeners();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const conn of this.clients) {
      try {
        conn.ws.close(1001, 'Server shutting down');
      } catch {
        conn.ws.terminate();
      }
    }
    this.clients.clear();
    this.roomClients.clear();
    this.wss.close();
  }

  public close(): void {
    this.dispose();
  }

  private setupListeners(): void {
    this.wss.on('error', (err: unknown) => {
      logger.warn('WebSocketServer error', undefined, { error: getErrorMessage(err) });
    });

    this.wss.on('connection', (ws: WebSocket) => {
      const conn: RelayClientConnection = {
        ws,
        lastHeartbeat: Date.now(),
      };
      this.clients.add(conn);

      ws.on('message', (data: Buffer | string) => {
        const raw = typeof data === 'string' ? data : data.toString('utf-8');
        const parsed = parseJsonWithSchema(raw, RelayMessageSchema);
        if (!parsed.ok) {
          logger.warn('Rejected malformed relay message', undefined, { error: parsed.error });
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'error', error: 'MALFORMED_MESSAGE' }));
          }
          return;
        }
        void dispatchRelayMessage(conn, parsed.value, {
          store: this.store,
          roomClients: this.roomClients,
          broadcastToRoom: (workspaceId, message, excludeConn) =>
            this.broadcastToRoom(workspaceId, message, excludeConn),
        }).catch((err: unknown) => {
          logger.error('Async message handler failure', undefined, { error: getErrorMessage(err) });
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'error', error: 'INTERNAL_RELAY_ERROR' }));
          }
        });
      });

      ws.on('close', () => {
        this.handleDisconnect(conn);
      });

      ws.on('error', (err: unknown) => {
        logger.error('Client socket error', undefined, { error: getErrorMessage(err) });
        this.handleDisconnect(conn);
      });
    });

    // Heartbeat check every 30s (unreffed so it never blocks graceful shutdown)
    this.heartbeatTimer = setInterval(() => {
      const now = Date.now();
      for (const conn of this.clients) {
        if (now - conn.lastHeartbeat > HEARTBEAT_TIMEOUT_MS) {
          conn.ws.terminate();
          this.handleDisconnect(conn);
        }
      }
    }, HEARTBEAT_INTERVAL_MS);
    this.heartbeatTimer.unref?.();
  }

  private handleDisconnect(conn: RelayClientConnection): void {
    this.clients.delete(conn);
    if (conn.workspaceId && conn.userId) {
      const room = this.roomClients.get(conn.workspaceId);
      if (room) {
        room.delete(conn);
        if (room.size === 0) {
          this.roomClients.delete(conn.workspaceId);
        }
      }

      this.store.removePresence(conn.workspaceId, conn.userId);
      const presences = this.store.getPresences(conn.workspaceId);

      this.broadcastToRoom(conn.workspaceId, {
        type: 'presence_left',
        workspaceId: conn.workspaceId,
        userId: conn.userId,
        presences,
      });
    }
  }

  private broadcastToRoom(
    workspaceId: string,
    message: Record<string, unknown>,
    excludeConn?: RelayClientConnection,
  ): void {
    const room = this.roomClients.get(workspaceId);
    if (!room) return;

    const payload = JSON.stringify(message);
    for (const client of room) {
      if (client !== excludeConn && client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(payload);
      }
    }
  }
}
