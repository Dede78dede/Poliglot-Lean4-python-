import { useState, useEffect, useMemo, useCallback } from 'react';
import type {
  ArchonWorkspace,
  BlueprintNode,
  CollaboratorPresence,
  VerificationStatus,
  WorkspaceSummary,
} from '../../shared/types/blueprint';
import { sharedWorkspaceClient } from '../services/collaboration/blueprint-workspace-client';

export type BlueprintWorkspaceTab = 'dag' | 'ledger' | 'harness';
export type AgentClaimType = 'human' | 'claude' | 'leanstral' | 'axle' | 'heuristic';

export interface BlueprintProgressMetrics {
  readonly total: number;
  readonly verified: number;
  readonly claimed: number;
  readonly percent: number;
}

export function useBlueprintWorkspace(isOpen: boolean) {
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>('ws-liquid-tensor');
  const [workspace, setWorkspace] = useState<ArchonWorkspace | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<BlueprintWorkspaceTab>('dag');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | VerificationStatus>('all');
  const [zoomLevel, setZoomLevel] = useState<number>(1);
  const [isVerifying, setIsVerifying] = useState(false);
  const [verifyMessage, setVerifyMessage] = useState<string | null>(null);
  const [presences, setPresences] = useState<readonly CollaboratorPresence[]>([]);
  const [connectionStatus, setConnectionStatus] = useState<'connected' | 'disconnected' | 'connecting'>('connecting');

  // Load available workspaces
  useEffect(() => {
    if (!isOpen) return;
    void sharedWorkspaceClient.fetchWorkspaces().then((list) => {
      setWorkspaces(list);
      const firstWs = list[0];
      if (firstWs && !list.some((w) => w.id === selectedWorkspaceId)) {
        setSelectedWorkspaceId(firstWs.id);
      }
    });
  }, [isOpen, selectedWorkspaceId]);

  // Connect to workspace and subscribe to real-time events
  useEffect(() => {
    if (!isOpen || !selectedWorkspaceId) return;

    void sharedWorkspaceClient.fetchWorkspace(selectedWorkspaceId).then((ws) => {
      if (ws) {
        setWorkspace(ws);
        setPresences(ws.collaborators || []);
        const firstNode = ws.nodes[0];
        if (firstNode && !selectedNodeId) {
          setSelectedNodeId(firstNode.id);
        }
      }
    });

    sharedWorkspaceClient.connect(selectedWorkspaceId);

    const unsubscribe = sharedWorkspaceClient.subscribe((event) => {
      if (event.type === 'connection_status') {
        const nextStatus = event.payload.status;
        if (nextStatus === 'connected' || nextStatus === 'disconnected' || nextStatus === 'connecting') {
          setConnectionStatus(nextStatus);
        }
      } else if (event.type === 'workspace_snapshot') {
        const ws = event.payload.workspace as ArchonWorkspace;
        if (ws) {
          setWorkspace(ws);
          setPresences((event.payload.presences as CollaboratorPresence[]) || ws.collaborators);
        }
      } else if (event.type === 'presence_joined' || event.type === 'presence_left') {
        if (event.payload.presences) {
          setPresences(event.payload.presences as CollaboratorPresence[]);
        }
      } else if (event.type === 'node_claimed' || event.type === 'node_released' || event.type === 'node_verified') {
        const updatedNode = event.payload.node as BlueprintNode;
        if (updatedNode) {
          setWorkspace((prev) => {
            if (!prev) return prev;
            const nodes = prev.nodes.map((n) => (n.id === updatedNode.id ? updatedNode : n));
            return { ...prev, nodes };
          });
        }
      }
    });

    return () => {
      unsubscribe();
    };
  }, [isOpen, selectedWorkspaceId, selectedNodeId]);

  const handleSelectNode = useCallback(
    (nodeId: string) => {
      setSelectedNodeId(nodeId);
      setVerifyMessage(null);
      sharedWorkspaceClient.updateCursor(selectedWorkspaceId, nodeId);
    },
    [selectedWorkspaceId],
  );

  const handleClaimNode = useCallback(
    async (agentType: AgentClaimType = 'human') => {
      if (!selectedNodeId || !workspace) return;
      const res = await sharedWorkspaceClient.claimNode(workspace.id, selectedNodeId, agentType);
      if (res.success && res.node) {
        const updated = res.node;
        setWorkspace((prev) => {
          if (!prev) return prev;
          const nodes = prev.nodes.map((n) => (n.id === updated.id ? updated : n));
          return { ...prev, nodes };
        });
      } else {
        setVerifyMessage(res.message || 'Could not claim node');
      }
    },
    [selectedNodeId, workspace],
  );

  const handleReleaseNode = useCallback(async () => {
    if (!selectedNodeId || !workspace) return;
    const res = await sharedWorkspaceClient.releaseNode(workspace.id, selectedNodeId);
    if (res.success && res.node) {
      const updated = res.node;
      setWorkspace((prev) => {
        if (!prev) return prev;
        const nodes = prev.nodes.map((n) => (n.id === updated.id ? updated : n));
        return { ...prev, nodes };
      });
    }
  }, [selectedNodeId, workspace]);

  const handleVerifyNode = useCallback(async () => {
    if (!selectedNodeId || !workspace) return;
    setIsVerifying(true);
    setVerifyMessage(null);
    try {
      const res = await sharedWorkspaceClient.verifyNode(workspace.id, selectedNodeId);
      if (res.success && res.node) {
        const updated = res.node;
        setWorkspace((prev) => {
          if (!prev) return prev;
          const nodes = prev.nodes.map((n) => (n.id === updated.id ? updated : n));
          return { ...prev, nodes };
        });
        setVerifyMessage('✓ Kernel verified: proof certified and sealed in Tier 5 storage');
      } else {
        setVerifyMessage(`✗ Verification rejected: ${res.message || 'Check failed'}`);
      }
    } finally {
      setIsVerifying(false);
    }
  }, [selectedNodeId, workspace]);

  const selectedNode = useMemo(() => {
    if (!workspace || !selectedNodeId) return null;
    return workspace.nodes.find((n) => n.id === selectedNodeId) || null;
  }, [workspace, selectedNodeId]);

  const filteredNodes = useMemo(() => {
    if (!workspace) return [];
    const normalized = searchQuery.toLowerCase();
    return workspace.nodes.filter((node) => {
      const matchesSearch =
        node.id.toLowerCase().includes(normalized) ||
        node.signature.toLowerCase().includes(normalized) ||
        (node.statement && node.statement.toLowerCase().includes(normalized));
      const matchesStatus = statusFilter === 'all' || node.status === statusFilter;
      return matchesSearch && matchesStatus;
    });
  }, [workspace, searchQuery, statusFilter]);

  const layerColumns = useMemo(() => {
    const layers = new Map<number, BlueprintNode[]>();
    for (const node of filteredNodes) {
      const list = layers.get(node.layer) || [];
      list.push(node);
      layers.set(node.layer, list);
    }
    return Array.from(layers.entries()).sort(([a], [b]) => a - b);
  }, [filteredNodes]);

  const { upstreamDeps, downstreamDeps } = useMemo(() => {
    if (!workspace || !selectedNodeId) return { upstreamDeps: [], downstreamDeps: [] };
    const upstreamIds = new Set(workspace.edges.filter((e) => e.to === selectedNodeId).map((e) => e.from));
    const downstreamIds = new Set(workspace.edges.filter((e) => e.from === selectedNodeId).map((e) => e.to));

    return {
      upstreamDeps: workspace.nodes.filter((n) => upstreamIds.has(n.id)),
      downstreamDeps: workspace.nodes.filter((n) => downstreamIds.has(n.id)),
    };
  }, [workspace, selectedNodeId]);

  const progressMetrics = useMemo<BlueprintProgressMetrics>(() => {
    if (!workspace) return { total: 0, verified: 0, claimed: 0, percent: 0 };
    const total = workspace.nodes.length || 1;
    const verified = workspace.nodes.filter(
      (n) => n.status === 'kernel_verified' || n.status === 'empirically_validated',
    ).length;
    const claimed = workspace.nodes.filter((n) => n.status === 'claimed').length;
    const percent = Math.round((verified / total) * 100);
    return { total, verified, claimed, percent };
  }, [workspace]);

  return {
    workspaces,
    selectedWorkspaceId,
    setSelectedWorkspaceId,
    workspace,
    selectedNodeId,
    activeTab,
    setActiveTab,
    searchQuery,
    setSearchQuery,
    statusFilter,
    setStatusFilter,
    zoomLevel,
    setZoomLevel,
    isVerifying,
    verifyMessage,
    presences,
    connectionStatus,
    selectedNode,
    layerColumns,
    upstreamDeps,
    downstreamDeps,
    progressMetrics,
    handleSelectNode,
    handleClaimNode,
    handleReleaseNode,
    handleVerifyNode,
  };
}
