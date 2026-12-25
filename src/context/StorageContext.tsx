import React, {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useRef,
} from 'react';
import type {
  StorageTarget,
  SyncStatus,
  FileDiffSummary,
  GitHubDeviceCodeResponse,
  GitHubCommitResult,
} from '../types/storage';
import { localFsProvider } from '../services/storage/local-fs-provider';
import {
  githubProvider,
  type GitHubUserProfile,
  type GitHubRepoSummary,
} from '../services/storage/github-provider';
import { tokenVault } from '../services/storage/webcrypto-keystore';
import { useProjectContext } from './ProjectContext';
import {
  buildGitHubStorageTarget,
  fetchGitHubProfileAndRepos,
  pollGitHubDeviceTokenOnce,
  resolveProjectSyncStatus,
} from './storage-context-helpers';

export interface StorageContextValue {
  readonly target: StorageTarget;
  readonly syncStatus: SyncStatus;
  readonly isSyncing: boolean;
  readonly syncMessage: string | null;
  readonly fileDiffs: readonly FileDiffSummary[];
  readonly lastSyncedAt: string | null;
  readonly isModalOpen: boolean;
  readonly githubUser: GitHubUserProfile | null;
  readonly githubRepos: readonly GitHubRepoSummary[];
  readonly activeDeviceCode: GitHubDeviceCodeResponse | null;
  readonly isDeviceFlowPolling: boolean;
  readonly isVaultUnlocked: boolean;
  readonly hasStoredVault: boolean;
  readonly openStorageModal: () => void;
  readonly closeStorageModal: () => void;
  readonly selectLocalFolder: () => Promise<boolean>;
  readonly disconnectLocalFolder: () => void;
  readonly unlockVault: (passphrase: string) => Promise<boolean>;
  readonly lockVault: () => void;
  readonly saveTokenToVault: (token: string, passphrase: string) => Promise<void>;
  readonly clearVault: () => void;
  readonly startDeviceFlow: (clientId?: string) => Promise<GitHubDeviceCodeResponse | null>;
  readonly cancelDeviceFlow: () => void;
  readonly setGitHubRepoTarget: (owner: string, repo: string, branch: string) => Promise<void>;
  readonly pushToGitHub: (commitMessage: string) => Promise<GitHubCommitResult | null>;
  readonly pullFromGitHub: (owner: string, repo: string, branch: string) => Promise<boolean>;
  readonly syncCurrentProject: () => Promise<boolean>;
  readonly refreshSyncStatus: () => Promise<void>;
}

const StorageContext = createContext<StorageContextValue | null>(null);

function useStorageVaultActions(
  targetType: StorageTarget['type'],
  setTarget: (t: StorageTarget) => void,
  setGithubUser: (u: GitHubUserProfile | null) => void,
  refreshGitHubProfile: (token: string) => Promise<void>
) {
  const [isVaultUnlocked, setIsVaultUnlocked] = useState<boolean>(
    tokenVault.getActiveToken() !== null
  );
  const [hasStoredVault, setHasStoredVault] = useState<boolean>(tokenVault.hasStoredVault());

  const unlockVault = useCallback(
    async (passphrase: string): Promise<boolean> => {
      const stored = tokenVault.getStoredPayload();
      if (!stored) return false;
      try {
        const token = await tokenVault.decrypt(stored, passphrase);
        setIsVaultUnlocked(true);
        await refreshGitHubProfile(token);
        return true;
      } catch {
        return false;
      }
    },
    [refreshGitHubProfile]
  );

  const lockVault = useCallback(() => {
    tokenVault.lock();
    setIsVaultUnlocked(false);
    setGithubUser(null);
  }, [setGithubUser]);

  const saveTokenToVault = useCallback(
    async (token: string, passphrase: string) => {
      const payload = await tokenVault.encrypt(token, passphrase);
      tokenVault.saveEncryptedPayload(payload);
      setHasStoredVault(true);
      setIsVaultUnlocked(true);
      await refreshGitHubProfile(token);
    },
    [refreshGitHubProfile]
  );

  const clearVault = useCallback(() => {
    tokenVault.clear();
    setHasStoredVault(false);
    setIsVaultUnlocked(false);
    setGithubUser(null);
    if (targetType === 'github') {
      setTarget({ type: 'indexeddb' });
    }
  }, [setGithubUser, setTarget, targetType]);

  return { isVaultUnlocked, setIsVaultUnlocked, hasStoredVault, unlockVault, lockVault, saveTokenToVault, clearVault };
}

function useGitHubDeviceFlow(
  setIsVaultUnlocked: (v: boolean) => void,
  setSyncMessage: (msg: string | null) => void,
  refreshGitHubProfile: (token: string) => Promise<void>
) {
  const [activeDeviceCode, setActiveDeviceCode] = useState<GitHubDeviceCodeResponse | null>(null);
  const [isDeviceFlowPolling, setIsDeviceFlowPolling] = useState<boolean>(false);
  const pollingTimerRef = useRef<NodeJS.Timeout | null>(null);

  const cancelDeviceFlow = useCallback(() => {
    if (pollingTimerRef.current) {
      clearInterval(pollingTimerRef.current);
      pollingTimerRef.current = null;
    }
    setIsDeviceFlowPolling(false);
    setActiveDeviceCode(null);
  }, []);

  const startDeviceFlow = useCallback(
    async (clientId?: string): Promise<GitHubDeviceCodeResponse | null> => {
      cancelDeviceFlow();
      const res = await githubProvider.initiateDeviceFlow(clientId);
      if (!res.success) {
        setSyncMessage(res.error.message);
        return null;
      }

      const deviceData = res.data;
      setActiveDeviceCode(deviceData);
      setIsDeviceFlowPolling(true);
      const intervalSeconds = Math.max(deviceData.interval || 5, 5);
      const expiresAt = Date.now() + (deviceData.expires_in || 900) * 1000;

      pollingTimerRef.current = setInterval(async () => {
        const outcome = await pollGitHubDeviceTokenOnce(deviceData, expiresAt, clientId);
        if (outcome.kind === 'pending') return;
        cancelDeviceFlow();
        if (outcome.kind === 'expired') {
          setSyncMessage('GitHub Device Flow expired. Please try again.');
        } else if (outcome.kind === 'error') {
          setSyncMessage(outcome.message);
        } else {
          tokenVault.setActiveToken(outcome.token);
          setIsVaultUnlocked(true);
          await refreshGitHubProfile(outcome.token);
          setSyncMessage('Successfully authenticated with GitHub');
        }
      }, intervalSeconds * 1000);

      return deviceData;
    },
    [cancelDeviceFlow, refreshGitHubProfile, setIsVaultUnlocked, setSyncMessage]
  );

  return { activeDeviceCode, isDeviceFlowPolling, startDeviceFlow, cancelDeviceFlow };
}

export function StorageProvider({
  children,
}: {
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const { currentProject, loadProject } = useProjectContext();

  const [target, setTarget] = useState<StorageTarget>({ type: 'indexeddb' });
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('synced');
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [fileDiffs, setFileDiffs] = useState<readonly FileDiffSummary[]>([]);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [githubUser, setGithubUser] = useState<GitHubUserProfile | null>(null);
  const [githubRepos, setGithubRepos] = useState<readonly GitHubRepoSummary[]>([]);

  const refreshGitHubProfile = useCallback(async (token: string) => {
    const profile = await fetchGitHubProfileAndRepos(token);
    setGithubUser(profile.user);
    if (profile.repos) setGithubRepos(profile.repos);
  }, []);

  const refreshSyncStatus = useCallback(async () => {
    const resolution = await resolveProjectSyncStatus(currentProject, target);
    setSyncStatus(resolution.status);
    if (resolution.diffs !== undefined) setFileDiffs(resolution.diffs);
    if (currentProject) setSyncMessage(resolution.message);
  }, [currentProject, target]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => (active ? refreshSyncStatus() : undefined));
    return () => {
      active = false;
    };
  }, [refreshSyncStatus]);

  const vault = useStorageVaultActions(target.type, setTarget, setGithubUser, refreshGitHubProfile);
  const deviceFlow = useGitHubDeviceFlow(vault.setIsVaultUnlocked, setSyncMessage, refreshGitHubProfile);

  const selectLocalFolder = useCallback(async (): Promise<boolean> => {
    setIsSyncing(true);
    const result = await localFsProvider.promptSelectDirectory();
    if (!result.success) {
      setIsSyncing(false);
      setSyncMessage(result.error.message);
      return false;
    }
    const readResult = await localFsProvider.readProjectFromDirectory();
    if (readResult.success && readResult.data.files.length > 0) {
      await loadProject(readResult.data);
    } else if (currentProject) {
      await localFsProvider.saveProject(currentProject);
    }
    setTarget({ type: 'local', folderName: result.data.folderName, hasWritePermission: true });
    setSyncStatus('synced');
    setLastSyncedAt(new Date().toLocaleTimeString());
    setIsSyncing(false);
    return true;
  }, [currentProject, loadProject]);

  const disconnectLocalFolder = useCallback(() => {
    localFsProvider.disconnect();
    setTarget({ type: 'indexeddb' });
    setSyncStatus('synced');
    setFileDiffs([]);
    setSyncMessage('Disconnected local folder');
  }, []);

  const setGitHubRepoTarget = useCallback(async (owner: string, repo: string, branch: string) => {
    setTarget(buildGitHubStorageTarget(owner, repo, branch));
    setSyncMessage(`Connected to GitHub: ${owner}/${repo}@${branch}`);
  }, []);

  const pushToGitHub = useCallback(
    async (commitMessage: string): Promise<GitHubCommitResult | null> => {
      if (target.type !== 'github' || !currentProject) return null;
      const token = tokenVault.getActiveToken();
      if (!token) {
        setSyncMessage('No GitHub token unlocked');
        return null;
      }
      setIsSyncing(true);
      const commitRes = await githubProvider.commitAndPush(
        target.owner,
        target.repo,
        target.branch,
        { message: commitMessage, files: currentProject.files, branch: target.branch },
        token
      );
      setIsSyncing(false);
      if (!commitRes.success) {
        setSyncStatus('error');
        setSyncMessage(commitRes.error.message);
        return null;
      }
      setSyncStatus('synced');
      setLastSyncedAt(new Date().toLocaleTimeString());
      setSyncMessage(`Committed ${commitRes.data.filesCommitted} files to ${target.branch} (${commitRes.data.commitSha.slice(0, 7)})`);
      void refreshSyncStatus();
      return commitRes.data;
    },
    [target, currentProject, refreshSyncStatus]
  );

  const pullFromGitHub = useCallback(
    async (owner: string, repo: string, branch: string): Promise<boolean> => {
      const token = tokenVault.getActiveToken();
      if (!token) {
        setSyncMessage('GitHub token not available');
        return false;
      }
      setIsSyncing(true);
      const res = await githubProvider.pullProject(owner, repo, branch, token);
      setIsSyncing(false);
      if (!res.success) {
        setSyncMessage(res.error.message);
        return false;
      }
      await loadProject(res.data);
      setTarget(buildGitHubStorageTarget(owner, repo, branch));
      setSyncStatus('synced');
      setLastSyncedAt(new Date().toLocaleTimeString());
      setSyncMessage(`Loaded project from GitHub ${owner}/${repo}@${branch}`);
      return true;
    },
    [loadProject]
  );

  const syncCurrentProject = useCallback(async (): Promise<boolean> => {
    if (!currentProject) return false;
    setIsSyncing(true);
    if (target.type === 'local') {
      const saveRes = await localFsProvider.saveProject(currentProject);
      setIsSyncing(false);
      if (!saveRes.success) {
        setSyncStatus('error');
        setSyncMessage(saveRes.error.message);
        return false;
      }
      setSyncStatus('synced');
      setLastSyncedAt(new Date().toLocaleTimeString());
      setSyncMessage(`Saved to local folder ${target.folderName}`);
      void refreshSyncStatus();
      return true;
    }
    if (target.type === 'github') {
      return (await pushToGitHub('Sync changes from Polyglot Code Studio')) !== null;
    }
    setIsSyncing(false);
    setSyncStatus('synced');
    setLastSyncedAt(new Date().toLocaleTimeString());
    return true;
  }, [currentProject, target, pushToGitHub, refreshSyncStatus]);

  return (
    <StorageContext
      value={{
        target,
        syncStatus,
        isSyncing,
        syncMessage,
        fileDiffs,
        lastSyncedAt,
        isModalOpen,
        githubUser,
        githubRepos,
        activeDeviceCode: deviceFlow.activeDeviceCode,
        isDeviceFlowPolling: deviceFlow.isDeviceFlowPolling,
        isVaultUnlocked: vault.isVaultUnlocked,
        hasStoredVault: vault.hasStoredVault,
        openStorageModal: () => setIsModalOpen(true),
        closeStorageModal: () => setIsModalOpen(false),
        selectLocalFolder,
        disconnectLocalFolder,
        unlockVault: vault.unlockVault,
        lockVault: vault.lockVault,
        saveTokenToVault: vault.saveTokenToVault,
        clearVault: vault.clearVault,
        startDeviceFlow: deviceFlow.startDeviceFlow,
        cancelDeviceFlow: deviceFlow.cancelDeviceFlow,
        setGitHubRepoTarget,
        pushToGitHub,
        pullFromGitHub,
        syncCurrentProject,
        refreshSyncStatus,
      }}
    >
      {children}
    </StorageContext>
  );
}

export function useStorageProvider(): StorageContextValue {
  const ctx = useContext(StorageContext);
  if (!ctx) {
    throw new Error('useStorageProvider must be used within a StorageProvider');
  }
  return ctx;
}
