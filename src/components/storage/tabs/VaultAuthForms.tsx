import React, { useState } from 'react';
import { Lock, Unlock, AlertCircle, Shield } from 'lucide-react';

export interface UnlockVaultFormProps {
  readonly onUnlockVault: (passphrase: string) => Promise<boolean>;
  readonly onClearVault: () => void;
}

export function UnlockVaultForm({
  onUnlockVault,
  onClearVault,
}: UnlockVaultFormProps): React.JSX.Element {
  const [passphraseInput, setPassphraseInput] = useState('');
  const [vaultError, setVaultError] = useState<string | null>(null);

  const handleUnlockVault = async (e: React.FormEvent) => {
    e.preventDefault();
    setVaultError(null);
    const ok = await onUnlockVault(passphraseInput);
    if (!ok) {
      setVaultError('Incorrect passphrase or unable to decrypt');
    } else {
      setPassphraseInput('');
    }
  };

  return (
    <form
      onSubmit={(e) => void handleUnlockVault(e)}
      className="p-5 rounded-xl bg-neutral-900/70 border border-neutral-800 space-y-4"
    >
      <div className="flex items-center gap-2.5 text-white font-medium">
        <Shield className="w-5 h-5 text-blue-400" />
        <span>Unlock Token Vault</span>
      </div>
      <p className="text-xs text-neutral-400">
        Your GitHub credentials are stored encrypted with PBKDF2 (100,000 iterations) + AES-GCM-256.
        Enter your master passphrase to unlock:
      </p>
      <input
        type="password"
        placeholder="Master Passphrase"
        value={passphraseInput}
        onChange={(e) => setPassphraseInput(e.target.value)}
        className="w-full px-3 py-2 rounded-lg bg-neutral-950 border border-neutral-700 text-white text-xs placeholder:text-neutral-600 focus:outline-none focus:border-blue-500 font-mono"
      />
      {vaultError && (
        <div className="text-xs text-red-400 flex items-center gap-1.5">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{vaultError}</span>
        </div>
      )}
      <div className="flex items-center justify-between pt-2">
        <button
          type="button"
          onClick={onClearVault}
          className="text-xs text-neutral-500 hover:text-red-400 transition-colors"
        >
          Reset / Clear Stored Vault
        </button>
        <button
          type="submit"
          className="flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white transition-colors"
        >
          <Unlock className="w-4 h-4" />
          <span>Unlock Vault</span>
        </button>
      </div>
    </form>
  );
}

export interface PatVaultFormProps {
  readonly onSaveTokenToVault: (token: string, passphrase: string) => Promise<void>;
}

export function PatVaultForm({ onSaveTokenToVault }: PatVaultFormProps): React.JSX.Element {
  const [patInput, setPatInput] = useState('');
  const [passphraseInput, setPassphraseInput] = useState('');
  const [vaultError, setVaultError] = useState<string | null>(null);

  const handleSavePat = async (e: React.FormEvent) => {
    e.preventDefault();
    setVaultError(null);
    if (!patInput.trim()) {
      setVaultError('Personal Access Token cannot be empty');
      return;
    }
    if (passphraseInput.length < 4) {
      setVaultError('Master passphrase must have at least 4 characters');
      return;
    }
    try {
      await onSaveTokenToVault(patInput.trim(), passphraseInput);
      setPatInput('');
      setPassphraseInput('');
    } catch (err: unknown) {
      setVaultError(err instanceof Error ? err.message : 'Encryption failed');
    }
  };

  return (
    <div className="p-5 rounded-xl bg-neutral-900/50 border border-neutral-800 space-y-3">
      <div className="flex items-center gap-2 text-neutral-300 font-semibold text-xs">
        <Lock className="w-4 h-4 text-neutral-400" />
        <span>Secondary Fallback: Personal Access Token (PAT)</span>
      </div>
      <p className="text-xs text-neutral-400">
        If you already have a GitHub Fine-grained PAT (with <code className="text-neutral-200">contents:write</code>), you can store it encrypted in the Web Crypto vault.
      </p>
      <form onSubmit={(e) => void handleSavePat(e)} className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <input
            type="password"
            placeholder="GitHub Token (ghp_...)"
            value={patInput}
            onChange={(e) => setPatInput(e.target.value)}
            className="px-3 py-1.5 rounded-lg bg-neutral-950 border border-neutral-700 text-white text-xs placeholder:text-neutral-600 font-mono"
          />
          <input
            type="password"
            placeholder="Choose Master Passphrase"
            value={passphraseInput}
            onChange={(e) => setPassphraseInput(e.target.value)}
            className="px-3 py-1.5 rounded-lg bg-neutral-950 border border-neutral-700 text-white text-xs placeholder:text-neutral-600 font-mono"
          />
        </div>
        {vaultError && (
          <div className="text-xs text-red-400 flex items-center gap-1.5">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{vaultError}</span>
          </div>
        )}
        <div className="flex justify-end">
          <button
            type="submit"
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-neutral-800 hover:bg-neutral-700 text-white"
          >
            <Shield className="w-3.5 h-3.5 text-blue-400" />
            <span>Encrypt & Save into Vault</span>
          </button>
        </div>
      </form>
    </div>
  );
}
