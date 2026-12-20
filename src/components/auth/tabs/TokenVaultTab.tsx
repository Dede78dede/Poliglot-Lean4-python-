import React, { useState } from 'react';
import { Plus, RefreshCw, Trash2 } from 'lucide-react';
import {
  APP_ROLES,
  ROLE_LABELS,
  ROLE_LIST,
  type AppRole,
} from '../../../../shared/auth/roles';
import {
  createVaultToken,
  fetchVaultTokens,
  revokeVaultToken,
  rotateVaultToken,
  type VaultTokenSummary,
} from '../../../services/auth/api-client';

export interface TokenVaultTabProps {
  readonly tokens: readonly VaultTokenSummary[];
  readonly isAdminSession: boolean;
  readonly onTokensChange: (tokens: readonly VaultTokenSummary[]) => void;
  readonly onFeedback: (message: string | null) => void;
}

export function TokenVaultTab({
  tokens,
  isAdminSession,
  onTokensChange,
  onFeedback,
}: TokenVaultTabProps): React.JSX.Element {
  const [newTokenName, setNewTokenName] = useState('');
  const [newTokenRole, setNewTokenRole] = useState<AppRole>(APP_ROLES.VERIFIER);
  const [newlyIssuedToken, setNewlyIssuedToken] = useState<string | null>(null);

  const handleIssueToken = async (e: React.FormEvent) => {
    e.preventDefault();
    onFeedback(null);
    setNewlyIssuedToken(null);
    try {
      const issued = await createVaultToken({
        name: newTokenName || 'Workspace Token',
        role: newTokenRole,
        expiresInHours: 24,
      });
      setNewlyIssuedToken(issued.rawToken);
      setNewTokenName('');
      onTokensChange(await fetchVaultTokens());
    } catch (err: unknown) {
      onFeedback(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="space-y-4">
      <form onSubmit={(e) => void handleIssueToken(e)} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <input
          type="text"
          value={newTokenName}
          onChange={(e) => setNewTokenName(e.target.value)}
          placeholder="Nome API token..."
          className="px-3 py-2 min-h-[44px] rounded-lg bg-slate-950 border border-slate-700 text-slate-100"
        />
        <select
          aria-label="Ruolo nuovo token"
          value={newTokenRole}
          onChange={(e) => setNewTokenRole(e.target.value as AppRole)}
          className="px-3 py-2 min-h-[44px] rounded-lg bg-slate-950 border border-slate-700 text-slate-100"
        >
          {ROLE_LIST.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABELS[r]}
            </option>
          ))}
        </select>
        <button
          type="submit"
          className="min-h-[44px] px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold flex items-center justify-center gap-1.5"
        >
          <Plus className="w-4 h-4" />
          <span>Genera Token</span>
        </button>
      </form>

      {newlyIssuedToken && (
        <div className="p-3 rounded-lg bg-emerald-950/40 border border-emerald-800 space-y-1">
          <div className="text-emerald-300 font-semibold">
            Nuovo token emesso (copialo ora, non verrà mostrato di nuovo):
          </div>
          <code className="block font-mono text-[11px] break-all text-white select-all">
            {newlyIssuedToken}
          </code>
        </div>
      )}

      <div className="space-y-2">
        {tokens.map((tok) => (
          <div
            key={tok.id}
            className="p-3 rounded-lg bg-slate-950/60 border border-slate-800 flex items-center justify-between gap-2"
          >
            <div className="min-w-0">
              <div className="font-semibold text-slate-100 truncate">
                {tok.name}{' '}
                <span className="font-mono text-[11px] text-blue-400">
                  [{tok.role ?? 'admin'}]
                </span>
              </div>
              <div className="text-[11px] font-mono text-slate-500 truncate">
                {tok.id}{' '}
                {tok.revokedAt ? '· REVOCATO' : tok.expiresAt ? `· Scade: ${tok.expiresAt.slice(0, 16)}` : ''}
              </div>
            </div>
            {isAdminSession && !tok.revokedAt && (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={async () => {
                    const rotated = await rotateVaultToken(tok.id);
                    setNewlyIssuedToken(rotated.newRawToken);
                    onTokensChange(await fetchVaultTokens());
                  }}
                  title="Ruota token"
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded border border-slate-700 hover:bg-slate-800 text-slate-300"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await revokeVaultToken(tok.id);
                    onTokensChange(await fetchVaultTokens());
                  }}
                  title="Revoca token"
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded border border-rose-800 hover:bg-rose-950 text-rose-300"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
