import React, { useState } from 'react';
import { tokenVault, type SecretMetadata } from '../../services/storage/webcrypto-keystore';
import { configRepository } from '../../services/config/config-repository';
import { TokenBudgetDashboard } from '../ai/TokenBudgetDashboard';
import { AiProfileSelector } from '../ai/AiProfileSelector';
import { SetupHelperPanel } from './SetupHelperPanel';
import type { AiProfile } from '../../types/ai-profile';
import {
  AddSecretForm,
  ConfiguredSecretsList,
  SecretsFooter,
  SecretsHeader,
  SecretsTabBar,
  VaultLockedView,
  type SecretsTab,
} from './SecretsManagerParts';

export interface SecretsManagerProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
}

export function SecretsManager({ isOpen, onClose }: SecretsManagerProps): React.JSX.Element | null {
  const [activeTab, setActiveTab] = useState<SecretsTab>('vault');
  const [passphrase, setPassphrase] = useState('');
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [secrets, setSecrets] = useState<readonly SecretMetadata[]>([]);
  const [selectedProvider, setSelectedProvider] = useState<string>('nvidia-nim');
  const [newSecretVal, setNewSecretVal] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [activeProfile, setActiveProfile] = useState<AiProfile>('standard');

  if (!isOpen) return null;

  const refreshList = () => {
    setSecrets(tokenVault.listSecrets());
  };

  const handleUnlock = () => {
    if (passphrase.length < 4) {
      setStatusMessage('Passphrase must be at least 4 characters');
      return;
    }
    setIsUnlocked(true);
    refreshList();
    setStatusMessage('Vault unlocked for active session');
  };

  const handleSaveSecret = async () => {
    if (!newSecretVal.trim()) return;
    try {
      await tokenVault.storeSecret(selectedProvider, newSecretVal.trim(), passphrase);
      setNewSecretVal('');
      refreshList();
      setStatusMessage(`Secret for ${selectedProvider} securely stored in vault`);
    } catch (err: unknown) {
      setStatusMessage(`Error storing secret: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleDeleteSecret = async (id: string) => {
    await tokenVault.deleteSecret(id);
    refreshList();
    setStatusMessage('Secret deleted');
  };

  const handleExportConfig = () => {
    const exported = configRepository.exportConfig(activeProfile);
    const blob = new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'polyglot-config.json';
    a.click();
    URL.revokeObjectURL(url);
    setStatusMessage('Config exported (secrets excluded)');
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs font-sans text-slate-200">
      <div className="w-full max-w-3xl bg-[#0c1017] border border-slate-800 shadow-2xl flex flex-col max-h-[90vh]">
        <SecretsHeader onClose={onClose} />
        <SecretsTabBar activeTab={activeTab} onSelectTab={setActiveTab} />

        <div className="p-5 overflow-y-auto space-y-4 flex-1">
          {activeTab === 'vault' && (
            !isUnlocked ? (
              <VaultLockedView
                passphrase={passphrase}
                onPassphraseChange={setPassphrase}
                onUnlock={handleUnlock}
              />
            ) : (
              <>
                <AddSecretForm
                  selectedProvider={selectedProvider}
                  newSecretVal={newSecretVal}
                  onProviderChange={setSelectedProvider}
                  onSecretValChange={setNewSecretVal}
                  onSave={handleSaveSecret}
                />
                <ConfiguredSecretsList
                  secrets={secrets}
                  onDelete={handleDeleteSecret}
                  onExportConfig={handleExportConfig}
                />
              </>
            )
          )}

          {activeTab === 'setup' && <SetupHelperPanel />}

          {activeTab === 'budgets' && (
            <TokenBudgetDashboard className="border-0 p-0 bg-transparent" />
          )}

          {activeTab === 'profiles' && (
            <AiProfileSelector
              activeProfile={activeProfile}
              onSelectProfile={setActiveProfile}
              className="border-0 p-0 bg-transparent"
            />
          )}

          {statusMessage && (
            <div className="p-2 border border-cyan-800/60 bg-cyan-950/20 text-cyan-300 text-xs font-mono">
              {statusMessage}
            </div>
          )}
        </div>

        <SecretsFooter onClose={onClose} />
      </div>
    </div>
  );
}
