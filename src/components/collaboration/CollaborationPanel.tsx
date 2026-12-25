/**
 * Collaboration Panel (Phase 11.2 & Phase 15 Wave 4)
 *
 * Real-time Yjs CRDT synchronization drawer for the Polyglot Code Studio editor:
 * - Room ID & token inputs (fail-closed server WebSocket handshake at /collab)
 * - Connect / Disconnect lifecycle wired directly to MonacoYjsAdapter.connectSession
 * - Explicit status state: Disabled / Connecting / Connected · N peers / Offline Queue / Auth Error
 * - Epistemic barrier reminder: collaborative buffer edits never certify proofs.
 */

import React, { useState, useEffect, useRef } from 'react';
import { featureFlagRegistry } from '../../../shared/flags/feature-flag-registry';
import { useStoreSelector } from '../../services/stores/use-store-selector';
import { MonacoYjsAdapter } from '../../services/collaboration/monaco-yjs-adapter';
import type {
  CollabConnectionStatus,
  LiveCollabPeer,
  LiveCollabSession,
} from '../../services/collaboration/yjs-runtime';
import {
  CollaborationDisabledNotice,
  CollaborationEpistemicNotice,
  CollaborationHeader,
  CollaborationPeersList,
  CollaborationSessionForm,
} from './CollaborationPanelParts';

export interface CollaborationPanelProps {
  readonly activeDocId?: string;
  readonly bufferContent?: string;
  readonly monacoEditor?: { getModel?: () => unknown } | null;
  readonly onRemoteBufferChange?: (nextContent: string) => void;
}

function buildCollabWsBaseUrl(): string {
  const protocol =
    typeof window !== 'undefined' && window.location.protocol === 'https:'
      ? 'wss:'
      : 'ws:';
  const host =
    typeof window !== 'undefined' ? window.location.host : 'localhost:3000';
  return `${protocol}//${host}/collab`;
}

function resolveEffectiveStatus(
  isEnabled: boolean,
  status: CollabConnectionStatus
): CollabConnectionStatus {
  if (!isEnabled) return 'disabled';
  return status === 'disabled' ? 'offline_queue' : status;
}

export function CollaborationPanel({
  activeDocId = 'Main.lean',
  bufferContent = '',
  monacoEditor,
  onRemoteBufferChange,
}: CollaborationPanelProps): React.JSX.Element {
  const isEnabled = useStoreSelector(
    featureFlagRegistry,
    (flags) => Boolean(flags.ENABLE_YJS_COLLABORATION)
  );

  const [prevDocId, setPrevDocId] = useState(activeDocId);
  const [roomId, setRoomId] = useState(activeDocId);
  const [token, setToken] = useState('');
  const [userName, setUserName] = useState('Researcher');
  const [status, setStatus] = useState<CollabConnectionStatus>(
    isEnabled ? 'offline_queue' : 'disabled'
  );
  const [statusDetail, setStatusDetail] = useState<string | null>(null);
  const [peers, setPeers] = useState<readonly LiveCollabPeer[]>([]);
  const [hasActiveSession, setHasActiveSession] = useState(false);
  const sessionRef = useRef<LiveCollabSession | null>(null);

  if (activeDocId !== prevDocId) {
    setPrevDocId(activeDocId);
    setRoomId(activeDocId);
  }

  // Propagate local editor buffer mutations into connected Y.Doc session
  useEffect(() => {
    if (sessionRef.current) {
      sessionRef.current.applyLocalText(bufferContent);
    }
  }, [bufferContent]);

  useEffect(() => {
    if (!isEnabled && sessionRef.current) {
      sessionRef.current.destroy();
      sessionRef.current = null;
      let active = true;
      void Promise.resolve().then(() => {
        if (!active) return;
        setHasActiveSession(false);
        setPeers([]);
        setStatusDetail(null);
      });
      return () => {
        active = false;
      };
    }
  }, [isEnabled]);

  useEffect(() => {
    return () => {
      sessionRef.current?.destroy();
      sessionRef.current = null;
    };
  }, []);

  const handleConnect = async () => {
    if (!isEnabled) return;
    sessionRef.current?.destroy();
    setStatus('connecting');
    setStatusDetail(null);

    try {
      const session = await MonacoYjsAdapter.connectSession({
        wsBaseUrl: buildCollabWsBaseUrl(),
        roomId: roomId.trim() || activeDocId,
        token: token.trim(),
        userName: userName.trim() || 'Researcher',
        initialText: bufferContent,
        monacoEditor: monacoEditor ?? undefined,
        onRemoteText: (nextText) => onRemoteBufferChange?.(nextText),
        onStatusChange: (next, detail) => {
          setStatus(next);
          setStatusDetail(detail ?? null);
        },
        onPeersChange: (nextPeers) => setPeers(nextPeers),
      });
      sessionRef.current = session;
      setHasActiveSession(true);
    } catch (err) {
      setHasActiveSession(false);
      setStatus('auth_error');
      setStatusDetail(
        err instanceof Error ? err.message : 'Unable to start collaboration session'
      );
    }
  };

  const handleDisconnect = () => {
    sessionRef.current?.destroy();
    sessionRef.current = null;
    setHasActiveSession(false);
    setPeers([]);
    setStatus(isEnabled ? 'offline_queue' : 'disabled');
    setStatusDetail('Disconnected from collaboration server.');
  };

  const effectiveStatus = resolveEffectiveStatus(isEnabled, status);
  const effectivePeers = isEnabled ? peers : [];
  const isLiveSession =
    isEnabled &&
    hasActiveSession &&
    (effectiveStatus === 'connected' || effectiveStatus === 'connecting');
  const isErrorStatus =
    effectiveStatus === 'auth_error' || effectiveStatus === 'protocol_error';

  return (
    <div className="flex flex-col h-full p-4 bg-slate-900 text-slate-100 overflow-y-auto space-y-4">
      <CollaborationHeader
        status={status}
        effectiveStatus={effectiveStatus}
        peerCount={effectivePeers.length}
        isErrorStatus={isErrorStatus}
      />
      <CollaborationEpistemicNotice />

      {!isEnabled ? (
        <CollaborationDisabledNotice />
      ) : (
        <div className="flex flex-col space-y-4 text-xs">
          <CollaborationSessionForm
            activeDocId={activeDocId}
            roomId={roomId}
            userName={userName}
            token={token}
            isLiveSession={isLiveSession}
            isErrorStatus={isErrorStatus}
            statusDetail={statusDetail}
            onRoomIdChange={setRoomId}
            onUserNameChange={setUserName}
            onTokenChange={setToken}
            onConnect={handleConnect}
            onDisconnect={handleDisconnect}
          />
          <CollaborationPeersList peers={peers} />
        </div>
      )}
    </div>
  );
}

export default CollaborationPanel;
