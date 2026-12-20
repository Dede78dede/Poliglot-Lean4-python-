/**
 * Collaborative Blueprint Workspace Client (`src/services/collaboration/blueprint-workspace-client.ts`)
 *
 * Provides typed HTTP API methods and WebSocket real-time event listeners
 * for multi-user blueprint workspaces, node claims, verification, and ledger updates.
 */

import type {
  ArchonWorkspace,
  BlueprintNode,
  WorkspaceSummary,
  KernelVerificationCertificate,
} from '../../../shared/types/blueprint';
import { API_ENDPOINTS } from '../../../shared/config/api-endpoints';
import { createLogger } from '../../../shared/logging/logger';
import { getErrorMessage } from '../../../shared/errors/error-utils';
import { authorizedFetch } from '../auth/api-client';
import { randomId, randomPick } from '../../../shared/utils/csprng';

const logger = createLogger('blueprint-workspace-client');

export type WorkspaceClientListener = (event: {
  type: string;
  payload: Record<string, unknown>;
}) => void;

export class BlueprintWorkspaceClient {
  private ws: WebSocket | null = null;
  private currentWorkspaceId: string | null = null;
  private userId: string;
  private userName: string;
  private userColor: string;
  private listeners = new Set<WorkspaceClientListener>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private isConnected = false;
  private lastSeenSeq = 0;

  constructor() {
    // Generate or restore anonymous session identity
    const savedUserId = typeof localStorage !== 'undefined' ? localStorage.getItem('polyglot_user_id') : null;
    const savedUserName = typeof localStorage !== 'undefined' ? localStorage.getItem('polyglot_user_name') : null;
    const savedColor = typeof localStorage !== 'undefined' ? localStorage.getItem('polyglot_user_color') : null;

    this.userId = savedUserId || randomId('user', 5);
    this.userName = savedUserName || 'Mathematician';
    const colors = ['#3b82f6', '#10b981', '#8b5cf6', '#f59e0b', '#ec4899', '#06b6d4'] as const;
    this.userColor = savedColor || randomPick(colors) || '#3b82f6';

    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('polyglot_user_id', this.userId);
      localStorage.setItem('polyglot_user_name', this.userName);
      localStorage.setItem('polyglot_user_color', this.userColor);
    }
  }

  public getIdentity(): { userId: string; userName: string; userColor: string } {
    return { userId: this.userId, userName: this.userName, userColor: this.userColor };
  }

  public setIdentity(name: string, color?: string): void {
    this.userName = name;
    if (color) this.userColor = color;
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('polyglot_user_name', this.userName);
      if (color) localStorage.setItem('polyglot_user_color', this.userColor);
    }
  }

  public subscribe(listener: WorkspaceClientListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(type: string, payload: Record<string, unknown>): void {
    for (const listener of this.listeners) {
      listener({ type, payload });
    }
  }

  public connect(workspaceId: string): void {
    this.currentWorkspaceId = workspaceId;
    if (typeof window === 'undefined') return;

    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      if (this.isConnected) {
        this.send({
          type: 'join_workspace',
          workspaceId,
          payload: {
            userId: this.userId,
            userName: this.userName,
            userColor: this.userColor,
            sinceSeq: this.lastSeenSeq,
          },
        });
      }
      return;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = window.location.host;
    const wsUrl = `${protocol}//${host}/ws/collaboration`;

    try {
      this.ws = new WebSocket(wsUrl);

      this.ws.onopen = () => {
        this.isConnected = true;
        this.notify('connection_status', { status: 'connected' });

        if (this.currentWorkspaceId) {
          this.send({
            type: 'join_workspace',
            workspaceId: this.currentWorkspaceId,
            payload: {
              userId: this.userId,
              userName: this.userName,
              userColor: this.userColor,
              sinceSeq: this.lastSeenSeq,
            },
          });
        }
      };

      this.ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.type === 'workspace_snapshot') {
            const ws = data.workspace as ArchonWorkspace;
            if (ws && ws.ledger && ws.ledger.length > 0) {
              const lastEntry = ws.ledger[ws.ledger.length - 1];
              if (lastEntry) {
                this.lastSeenSeq = lastEntry.seq;
              }
            }
          }
          this.notify(data.type, data);
        } catch (err: unknown) {
          logger.error('Parse error', undefined, { error: getErrorMessage(err) });
        }
      };

      this.ws.onclose = () => {
        this.isConnected = false;
        this.notify('connection_status', { status: 'disconnected' });
        this.scheduleReconnect();
      };

      this.ws.onerror = (err: unknown) => {
        logger.warn('Socket error', undefined, { error: getErrorMessage(err, 'WebSocket error') });
        this.isConnected = false;
      };
    } catch (err: unknown) {
      logger.warn('WebSocket initialization error', undefined, { error: getErrorMessage(err) });
      this.isConnected = false;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      if (this.currentWorkspaceId) {
        this.connect(this.currentWorkspaceId);
      }
    }, 3000);
  }

  public send(msg: { type: string; workspaceId: string; payload: Record<string, unknown> }): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  public disconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.isConnected = false;
  }

  // REST API Helpers with Dual Transport Fallback
  public async fetchWorkspaces(): Promise<WorkspaceSummary[]> {
    try {
      const res = await authorizedFetch(API_ENDPOINTS.workspaces.list);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      return data.workspaces || [];
    } catch {
      return [];
    }
  }

  public async fetchWorkspace(id: string): Promise<ArchonWorkspace | null> {
    try {
      const res = await authorizedFetch(API_ENDPOINTS.workspaces.byId(id));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      return data.workspace || null;
    } catch {
      return null;
    }
  }

  public async claimNode(
    workspaceId: string,
    nodeId: string,
    agentType: 'human' | 'claude' | 'leanstral' | 'axle' | 'heuristic' = 'human',
    notes?: string
  ): Promise<{ success: boolean; node?: BlueprintNode; message?: string }> {
    // Send over WebSocket for lowest latency
    if (this.isConnected) {
      this.send({
        type: 'claim_node',
        workspaceId,
        payload: { nodeId, agentType, notes },
      });
    }

    // Also execute via REST for reliable confirmation
    try {
      const res = await authorizedFetch(API_ENDPOINTS.workspaces.claim(workspaceId), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nodeId,
          userId: this.userId,
          userName: this.userName,
          userColor: this.userColor,
          agentType,
          notes,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        node?: BlueprintNode;
        message?: string;
        detail?: string;
      };
      if (!res.ok) {
        return { success: false, message: data.detail || data.message || `HTTP ${res.status}` };
      }
      return { success: data.success ?? true, node: data.node, message: data.message };
    } catch (err) {
      return { success: false, message: String(err) };
    }
  }

  public async releaseNode(
    workspaceId: string,
    nodeId: string
  ): Promise<{ success: boolean; node?: BlueprintNode; message?: string }> {
    if (this.isConnected) {
      this.send({
        type: 'release_node',
        workspaceId,
        payload: { nodeId },
      });
    }

    try {
      const res = await authorizedFetch(API_ENDPOINTS.workspaces.release(workspaceId), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nodeId,
          userId: this.userId,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        node?: BlueprintNode;
        message?: string;
        detail?: string;
      };
      if (!res.ok) {
        return { success: false, message: data.detail || data.message || `HTTP ${res.status}` };
      }
      return { success: data.success ?? true, node: data.node, message: data.message };
    } catch (err) {
      return { success: false, message: String(err) };
    }
  }

  public async verifyNode(
    workspaceId: string,
    nodeId: string,
    proofCode?: string
  ): Promise<{ success: boolean; certificate?: KernelVerificationCertificate; node?: BlueprintNode; message?: string }> {
    if (this.isConnected) {
      this.send({
        type: 'verify_node',
        workspaceId,
        payload: { nodeId, proofCode },
      });
    }

    try {
      const res = await authorizedFetch(API_ENDPOINTS.workspaces.verify(workspaceId), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nodeId,
          proofCode,
          userId: this.userId,
          userName: this.userName,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        certificate?: KernelVerificationCertificate;
        node?: BlueprintNode;
        message?: string;
        detail?: string;
      };
      if (!res.ok) {
        return { success: false, message: data.detail || data.message || `HTTP ${res.status}` };
      }
      return {
        success: data.success ?? true,
        certificate: data.certificate,
        node: data.node,
        message: data.message,
      };
    } catch (err) {
      return { success: false, message: String(err) };
    }
  }

  public updateCursor(workspaceId: string, activeNodeId?: string): void {
    if (this.isConnected) {
      this.send({
        type: 'cursor_move',
        workspaceId,
        payload: { activeNodeId },
      });
    }
  }

  public sendChatMessage(workspaceId: string, text: string, nodeId?: string): void {
    if (this.isConnected) {
      this.send({
        type: 'chat_message',
        workspaceId,
        payload: { text, nodeId },
      });
    }
  }
}

export const sharedWorkspaceClient = new BlueprintWorkspaceClient();
