/**
 * CollaborationPanel Presentational Subcomponents
 *
 * Extracted from CollaborationPanel.tsx to keep session lifecycle logic and
 * UI rendering cleanly separated.
 */

import React from 'react';
import Users from 'lucide-react/dist/esm/icons/users';
import Wifi from 'lucide-react/dist/esm/icons/wifi';
import WifiOff from 'lucide-react/dist/esm/icons/wifi-off';
import Save from 'lucide-react/dist/esm/icons/save';
import ShieldAlert from 'lucide-react/dist/esm/icons/shield-alert';
import FileCode from 'lucide-react/dist/esm/icons/file-code';
import { Y_MONACO_PINNED_VERSION } from '../../services/collaboration/monaco-yjs-adapter';
import type {
  CollabConnectionStatus,
  LiveCollabPeer,
} from '../../services/collaboration/yjs-runtime';

function formatStatusLabel(status: CollabConnectionStatus, peerCount: number): string {
  switch (status) {
    case 'disabled':
      return 'Disabled';
    case 'connecting':
      return 'Connecting...';
    case 'connected':
      return `Connected · ${peerCount} ${peerCount === 1 ? 'peer' : 'peers'}`;
    case 'offline_queue':
      return 'Offline Queue';
    case 'auth_error':
      return 'Auth Error';
    case 'protocol_error':
      return 'Protocol Error';
  }
}

function getStatusTextColor(status: CollabConnectionStatus, isErrorStatus: boolean): string {
  if (status === 'connected') return 'text-emerald-400';
  if (isErrorStatus) return 'text-rose-400';
  if (status === 'connecting') return 'text-amber-400';
  return 'text-slate-400';
}

export function CollaborationHeader({
  status,
  effectiveStatus,
  peerCount,
  isErrorStatus,
}: {
  readonly status: CollabConnectionStatus;
  readonly effectiveStatus: CollabConnectionStatus;
  readonly peerCount: number;
  readonly isErrorStatus: boolean;
}): React.JSX.Element {
  return (
    <div className="flex items-center justify-between gap-4 pb-3 border-b border-slate-800">
      <div className="flex items-center gap-2 min-w-0">
        <Users className="w-4 h-4 text-blue-400 shrink-0" />
        <h2 className="text-sm font-semibold text-slate-100 truncate">
          Real-Time CRDT Collaboration
        </h2>
      </div>
      <span
        className={`text-xs font-mono tabular-nums whitespace-nowrap shrink-0 ${getStatusTextColor(
          status,
          isErrorStatus
        )}`}
      >
        {formatStatusLabel(effectiveStatus, peerCount)}
      </span>
    </div>
  );
}

export function CollaborationEpistemicNotice(): React.JSX.Element {
  return (
    <div className="p-3 rounded-lg bg-slate-950/70 border border-slate-800 text-xs flex items-start gap-2.5 text-slate-300 leading-relaxed">
      <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
      <span>
        Collaborative co-editing mutates shared buffer text via Yjs CRDT. Edits remain syntactic and require formal Lean 4 kernel verification (Tier 5 seal) before certification.
      </span>
    </div>
  );
}

export function CollaborationDisabledNotice(): React.JSX.Element {
  return (
    <div className="p-4 rounded-lg bg-slate-950/40 border border-slate-800 text-center space-y-2">
      <WifiOff className="w-6 h-6 text-slate-500 mx-auto" />
      <p className="text-xs text-slate-300">
        Real-time collaboration is disabled by policy flag.
      </p>
      <p className="text-xs text-slate-500 font-mono">
        ENABLE_YJS_COLLABORATION=false
      </p>
    </div>
  );
}

export interface CollaborationSessionFormProps {
  readonly activeDocId: string;
  readonly roomId: string;
  readonly userName: string;
  readonly token: string;
  readonly isLiveSession: boolean;
  readonly isErrorStatus: boolean;
  readonly statusDetail: string | null;
  readonly onRoomIdChange: (value: string) => void;
  readonly onUserNameChange: (value: string) => void;
  readonly onTokenChange: (value: string) => void;
  readonly onConnect: () => void;
  readonly onDisconnect: () => void;
}

export function CollaborationSessionForm({
  activeDocId,
  roomId,
  userName,
  token,
  isLiveSession,
  isErrorStatus,
  statusDetail,
  onRoomIdChange,
  onUserNameChange,
  onTokenChange,
  onConnect,
  onDisconnect,
}: CollaborationSessionFormProps): React.JSX.Element {
  return (
    <div className="space-y-3 p-3 rounded-lg bg-slate-950/60 border border-slate-800">
      <div className="flex items-center justify-between text-slate-400">
        <span>Document</span>
        <span className="font-mono text-blue-300 flex items-center gap-1.5">
          <FileCode className="w-3.5 h-3.5" />
          <span>{activeDocId}</span>
        </span>
      </div>

      <div className="space-y-1">
        <label htmlFor="collab-room-input" className="block text-slate-400">
          Room Identifier
        </label>
        <input
          id="collab-room-input"
          type="text"
          value={roomId}
          onChange={(e) => onRoomIdChange(e.target.value)}
          disabled={isLiveSession}
          className="w-full min-h-[40px] px-3 py-1.5 rounded bg-slate-900 border border-slate-700 font-mono text-xs text-slate-100 focus:outline-hidden focus:border-blue-500 disabled:opacity-60"
        />
      </div>

      <div className="space-y-1">
        <label htmlFor="collab-name-input" className="block text-slate-400">
          Display Name
        </label>
        <input
          id="collab-name-input"
          type="text"
          value={userName}
          onChange={(e) => onUserNameChange(e.target.value)}
          disabled={isLiveSession}
          className="w-full min-h-[40px] px-3 py-1.5 rounded bg-slate-900 border border-slate-700 text-xs text-slate-100 focus:outline-hidden focus:border-blue-500 disabled:opacity-60"
        />
      </div>

      <div className="space-y-1">
        <label htmlFor="collab-token-input" className="block text-slate-400">
          Access Token
        </label>
        <input
          id="collab-token-input"
          type="password"
          value={token}
          onChange={(e) => onTokenChange(e.target.value)}
          disabled={isLiveSession}
          className="w-full min-h-[40px] px-3 py-1.5 rounded bg-slate-900 border border-slate-700 font-mono text-xs text-slate-100 focus:outline-hidden focus:border-blue-500 disabled:opacity-60"
        />
      </div>

      <div className="flex items-center justify-between pt-1 gap-2">
        <span className="font-mono text-slate-500 flex items-center gap-1.5 truncate">
          <Save className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">.collab/{roomId || activeDocId}.yjs</span>
        </span>
        {!isLiveSession ? (
          <button
            type="button"
            onClick={onConnect}
            className="min-h-[40px] px-4 py-2 rounded bg-blue-600 hover:bg-blue-500 text-white font-medium whitespace-nowrap shrink-0 flex items-center gap-1.5 transition-colors"
          >
            <Wifi className="w-3.5 h-3.5" />
            <span>Connect</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onDisconnect}
            className="min-h-[40px] px-4 py-2 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-medium whitespace-nowrap shrink-0 transition-colors"
          >
            Disconnect
          </button>
        )}
      </div>

      {statusDetail && (
        <p
          role={isErrorStatus ? 'alert' : 'status'}
          className={`text-xs ${isErrorStatus ? 'text-rose-400' : 'text-slate-400'}`}
        >
          {statusDetail}
        </p>
      )}
    </div>
  );
}

export function CollaborationPeersList({
  peers,
}: {
  readonly peers: readonly LiveCollabPeer[];
}): React.JSX.Element {
  return (
    <div className="p-3 rounded-lg bg-slate-950/60 border border-slate-800 space-y-2">
      <div className="flex items-center justify-between text-slate-300 font-medium">
        <span>Active Peers</span>
        <span className="font-mono tabular-nums text-slate-400">
          {peers.length} · y-monaco v{Y_MONACO_PINNED_VERSION}
        </span>
      </div>
      {peers.length === 0 ? (
        <p className="text-slate-500">No active WebSocket peers connected.</p>
      ) : (
        <ul className="divide-y divide-slate-800/80">
          {peers.map((peer) => (
            <li
              key={peer.clientId}
              className="flex items-center justify-between py-1.5 text-slate-200"
            >
              <span>{peer.userName}</span>
              <span className="font-mono tabular-nums text-slate-500">
                #{peer.clientId}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
