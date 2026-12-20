import React from 'react';
import { Lock } from 'lucide-react';
import { DeviceFlowPanel } from './DeviceFlowPanel';
import { UnlockVaultForm, PatVaultForm } from './VaultAuthForms';
import type { GitHubDeviceCodeResponse } from '../../../types/storage';
import type { GitHubUserProfile } from '../../../services/storage/github-provider';

export interface GitHubVaultTabProps {
  readonly githubUser: GitHubUserProfile | null;
  readonly activeDeviceCode: GitHubDeviceCodeResponse | null;
  readonly isDeviceFlowPolling: boolean;
  readonly isVaultUnlocked: boolean;
  readonly hasStoredVault: boolean;
  readonly onUnlockVault: (passphrase: string) => Promise<boolean>;
  readonly onLockVault: () => void;
  readonly onSaveTokenToVault: (token: string, passphrase: string) => Promise<void>;
  readonly onClearVault: () => void;
  readonly onStartDeviceFlow: (clientId?: string) => void;
  readonly onCancelDeviceFlow: () => void;
}

export function GitHubVaultTab({
  githubUser,
  activeDeviceCode,
  isDeviceFlowPolling,
  isVaultUnlocked,
  hasStoredVault,
  onUnlockVault,
  onLockVault,
  onSaveTokenToVault,
  onClearVault,
  onStartDeviceFlow,
  onCancelDeviceFlow,
}: GitHubVaultTabProps): React.JSX.Element {
  if (githubUser) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between p-4 rounded-xl bg-neutral-900/80 border border-emerald-800/60">
          <div className="flex items-center gap-3">
            <img
              src={githubUser.avatarUrl}
              alt={githubUser.login}
              className="w-10 h-10 rounded-full border border-neutral-700"
            />
            <div>
              <div className="font-semibold text-white">{githubUser.name || githubUser.login}</div>
              <div className="text-xs text-emerald-400 font-mono">@{githubUser.login} (Authenticated)</div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onLockVault}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs bg-neutral-800 hover:bg-neutral-700 text-neutral-300"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Lock</span>
            </button>
            <button
              type="button"
              onClick={onClearVault}
              className="px-3 py-1.5 rounded-lg text-xs bg-red-950/60 border border-red-800 text-red-300 hover:bg-red-900"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (hasStoredVault && !isVaultUnlocked) {
    return (
      <div className="space-y-6">
        <UnlockVaultForm onUnlockVault={onUnlockVault} onClearVault={onClearVault} />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <DeviceFlowPanel
        activeDeviceCode={activeDeviceCode}
        isDeviceFlowPolling={isDeviceFlowPolling}
        onStartDeviceFlow={onStartDeviceFlow}
        onCancelDeviceFlow={onCancelDeviceFlow}
      />
      <PatVaultForm onSaveTokenToVault={onSaveTokenToVault} />
    </div>
  );
}
