import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  KeyRound,
  Users,
  X,
  AlertTriangle,
} from 'lucide-react';
import { useAuthContext } from '../../context/AuthContext';
import { APP_ROLES, type PublicUserAccount } from '../../../shared/auth/roles';
import {
  fetchUsers,
  fetchVaultTokens,
  type VaultTokenSummary,
} from '../../services/auth/api-client';
import { AuthBootstrapForm, AuthLoginForm } from './tabs/AuthUnauthForms';
import { SessionRoleTab } from './tabs/SessionRoleTab';
import { TokenVaultTab } from './tabs/TokenVaultTab';
import { UsersAdminTab } from './tabs/UsersAdminTab';

export interface AuthModalProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
}

export function AuthModal({ isOpen, onClose }: AuthModalProps): React.JSX.Element | null {
  const auth = useAuthContext();
  const [authTab, setAuthTab] = useState<'session' | 'users' | 'tokens'>('session');
  const [users, setUsers] = useState<readonly PublicUserAccount[]>([]);
  const [tokens, setTokens] = useState<readonly VaultTokenSummary[]>([]);
  const [adminFeedback, setAdminFeedback] = useState<string | null>(null);

  const isAdminSession = auth.authenticated && auth.activeRole === APP_ROLES.ADMIN;

  useEffect(() => {
    if (!isOpen || !auth.authenticated) return;
    if (authTab === 'users' && isAdminSession) {
      void fetchUsers()
        .then(setUsers)
        .catch((err) => setAdminFeedback(err instanceof Error ? err.message : String(err)));
    } else if (authTab === 'tokens') {
      void fetchVaultTokens()
        .then(setTokens)
        .catch((err) => setAdminFeedback(err instanceof Error ? err.message : String(err)));
    }
  }, [auth.authenticated, authTab, isAdminSession, isOpen]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Sessione e Gestione Accessi RBAC"
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-2xl bg-slate-900 border border-slate-800 rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh] text-slate-100">
        <header className="flex items-center justify-between px-5 py-3.5 border-b border-slate-800 bg-slate-950/70 shrink-0">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-blue-400" />
            <div>
              <h2 className="text-sm font-semibold text-white">
                {auth.requiresBootstrap && !auth.authenticated
                  ? 'Configurazione Iniziale Amministratore'
                  : auth.authenticated
                  ? 'Profilo Sessione, Ruolo & Token Vault'
                  : 'Accesso Polyglot Code Studio'}
              </h2>
              <p className="text-[11px] text-slate-400">
                Token di sessione cifrato in memoria runtime · Controllo RBAC granulare
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi finestra accesso"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        {auth.authenticated && (
          <div className="flex items-center gap-1 px-5 py-2 border-b border-slate-800 bg-slate-950/40 text-xs shrink-0">
            <button
              type="button"
              onClick={() => setAuthTab('session')}
              className={`min-h-[40px] px-3 rounded-lg font-medium transition-colors ${
                authTab === 'session' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800'
              }`}
            >
              Sessione & Ruolo
            </button>
            <button
              type="button"
              onClick={() => setAuthTab('tokens')}
              className={`min-h-[40px] px-3 rounded-lg font-medium transition-colors flex items-center gap-1.5 ${
                authTab === 'tokens' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5" />
              Token Vault
            </button>
            {isAdminSession && (
              <button
                type="button"
                onClick={() => setAuthTab('users')}
                className={`min-h-[40px] px-3 rounded-lg font-medium transition-colors flex items-center gap-1.5 ${
                  authTab === 'users' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                Utenti & Ruoli
              </button>
            )}
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {auth.error && (
            <div role="alert" className="p-3 rounded-lg bg-rose-950/50 border border-rose-800 text-rose-200 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{auth.error}</span>
            </div>
          )}

          {adminFeedback && (
            <div className="p-2.5 rounded-lg bg-blue-950/40 border border-blue-800 text-blue-200">
              {adminFeedback}
            </div>
          )}

          {!auth.authenticated && auth.requiresBootstrap && (
            <AuthBootstrapForm onBootstrapAdmin={auth.bootstrapAdmin} onSuccess={onClose} />
          )}

          {!auth.authenticated && !auth.requiresBootstrap && (
            <AuthLoginForm
              envPasscodeConfigured={auth.envPasscodeConfigured}
              onLogin={auth.login}
              onLoginWithToken={auth.loginWithToken}
              onSuccess={onClose}
            />
          )}

          {auth.authenticated && authTab === 'session' && (
            <SessionRoleTab
              user={auth.user}
              tokenId={auth.tokenId}
              activeRole={auth.activeRole}
              baseRole={auth.baseRole}
              permissions={auth.permissions}
              onSwitchRole={auth.switchRole}
              onLogout={auth.logout}
            />
          )}

          {auth.authenticated && authTab === 'tokens' && (
            <TokenVaultTab
              tokens={tokens}
              isAdminSession={isAdminSession}
              onTokensChange={setTokens}
              onFeedback={setAdminFeedback}
            />
          )}

          {auth.authenticated && authTab === 'users' && isAdminSession && (
            <UsersAdminTab
              users={users}
              onUsersChange={setUsers}
              onFeedback={setAdminFeedback}
            />
          )}
        </div>
      </div>
    </div>
  );
}
