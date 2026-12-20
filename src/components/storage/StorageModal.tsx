import React, { useState } from 'react';
import {
  X,
  HardDrive,
  GitBranch,
  Folder,
  Shield,
} from 'lucide-react';
import { useStorageProvider } from '../../context/StorageContext';
import { useProjectContext } from '../../context/ProjectContext';
import { LocalFileSystemProvider } from '../../services/storage/local-fs-provider';
import { LocalStorageTab } from './tabs/LocalStorageTab';
import { GitHubVaultTab } from './tabs/GitHubVaultTab';
import { GitHubCommitTab } from './tabs/GitHubCommitTab';

type Tab = 'local' | 'github' | 'commit';

export function StorageModal(): React.JSX.Element | null {
  const {
    target,
    syncStatus,
    isSyncing,
    syncMessage,
    lastSyncedAt,
    isModalOpen,
    closeStorageModal,
    selectLocalFolder,
    disconnectLocalFolder,
    githubUser,
    githubRepos,
    activeDeviceCode,
    isDeviceFlowPolling,
    isVaultUnlocked,
    hasStoredVault,
    unlockVault,
    lockVault,
    saveTokenToVault,
    clearVault,
    startDeviceFlow,
    cancelDeviceFlow,
    setGitHubRepoTarget,
    pushToGitHub,
    pullFromGitHub,
    syncCurrentProject,
  } = useStorageProvider();

  const { currentProject } = useProjectContext();

  const [activeTab, setActiveTab] = useState<Tab>(
    target.type === 'github' ? 'commit' : 'local',
  );

  if (!isModalOpen) return null;

  const hasFSSupport = LocalFileSystemProvider.isSupported();

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-in fade-in duration-150">
      <div className="relative w-full max-w-2xl rounded-2xl bg-[#0c1017] border border-neutral-800 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-neutral-800 bg-[#111620]">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-400">
              <HardDrive className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white">Project Persistence & Version Control</h2>
              <p className="text-xs text-neutral-400">
                Synchronize files directly to local disk or push atomic Git commits to GitHub.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={closeStorageModal}
            className="p-1.5 rounded-lg text-neutral-400 hover:text-white hover:bg-neutral-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex border-b border-neutral-800 bg-[#090d14] px-6 gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('local')}
            className={`flex items-center gap-2 py-3 px-3 text-xs font-medium border-b-2 transition-all ${
              activeTab === 'local'
                ? 'border-blue-500 text-blue-400 font-semibold'
                : 'border-transparent text-neutral-400 hover:text-neutral-200'
            }`}
          >
            <Folder className="w-4 h-4" />
            <span>Local Filesystem</span>
            {target.type === 'local' && (
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('github')}
            className={`flex items-center gap-2 py-3 px-3 text-xs font-medium border-b-2 transition-all ${
              activeTab === 'github'
                ? 'border-blue-500 text-blue-400 font-semibold'
                : 'border-transparent text-neutral-400 hover:text-neutral-200'
            }`}
          >
            <Shield className="w-4 h-4" />
            <span>GitHub Auth & Vault</span>
            {githubUser && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-950 border border-emerald-700/60 text-emerald-300 font-mono">
                @{githubUser.login}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('commit')}
            className={`flex items-center gap-2 py-3 px-3 text-xs font-medium border-b-2 transition-all ${
              activeTab === 'commit'
                ? 'border-blue-500 text-blue-400 font-semibold'
                : 'border-transparent text-neutral-400 hover:text-neutral-200'
            }`}
          >
            <GitBranch className="w-4 h-4" />
            <span>GitHub Sync & Commit</span>
            {target.type === 'github' && (
              <span className="w-2 h-2 rounded-full bg-purple-400 animate-pulse" />
            )}
          </button>
        </div>

        {/* Content body */}
        <div className="p-6 overflow-y-auto space-y-6 flex-1 text-sm">
          {activeTab === 'local' && (
            <LocalStorageTab
              target={target}
              syncStatus={syncStatus}
              isSyncing={isSyncing}
              lastSyncedAt={lastSyncedAt}
              hasFSSupport={hasFSSupport}
              onSelectLocalFolder={selectLocalFolder}
              onDisconnectLocalFolder={disconnectLocalFolder}
              onSyncCurrentProject={syncCurrentProject}
            />
          )}

          {activeTab === 'github' && (
            <GitHubVaultTab
              githubUser={githubUser}
              activeDeviceCode={activeDeviceCode}
              isDeviceFlowPolling={isDeviceFlowPolling}
              isVaultUnlocked={isVaultUnlocked}
              hasStoredVault={hasStoredVault}
              onUnlockVault={unlockVault}
              onLockVault={lockVault}
              onSaveTokenToVault={saveTokenToVault}
              onClearVault={clearVault}
              onStartDeviceFlow={(clientId) => startDeviceFlow(clientId)}
              onCancelDeviceFlow={cancelDeviceFlow}
            />
          )}

          {activeTab === 'commit' && (
            <GitHubCommitTab
              target={target}
              githubUser={githubUser}
              githubRepos={githubRepos}
              currentProject={currentProject}
              isSyncing={isSyncing}
              syncMessage={syncMessage}
              onGoToAuth={() => setActiveTab('github')}
              onSetGitHubRepoTarget={setGitHubRepoTarget}
              onPushToGitHub={pushToGitHub}
              onPullFromGitHub={pullFromGitHub}
            />
          )}
        </div>

        {/* Footer info bar */}
        <div className="px-6 py-3 border-t border-neutral-800 bg-[#090d14] flex items-center justify-between text-[11px] text-neutral-400">
          <div className="flex items-center gap-2">
            <span>Active Destination:</span>
            <span className="font-mono text-white">
              {target.type === 'local'
                ? `Local Folder (${target.folderName})`
                : target.type === 'github'
                  ? `GitHub (${target.owner}/${target.repo}@${target.branch})`
                  : 'Browser Storage'}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <span
              className={`w-2 h-2 rounded-full ${
                syncStatus === 'synced'
                  ? 'bg-emerald-400'
                  : syncStatus === 'uncommitted'
                    ? 'bg-amber-400'
                    : syncStatus === 'syncing'
                      ? 'bg-blue-400 animate-spin'
                      : 'bg-neutral-500'
              }`}
            />
            <span className="capitalize">{syncStatus}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
