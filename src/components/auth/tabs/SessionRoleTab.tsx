import React from 'react';
import { Check, LogOut } from 'lucide-react';
import {
  APP_ROLES,
  ROLE_LABELS,
  ROLE_LIST,
  type AppRole,
  type PublicUserAccount,
} from '../../../../shared/auth/roles';

const ROLE_RANK: Readonly<Record<AppRole, number>> = {
  viewer: 0,
  collaborator: 1,
  verifier: 2,
  admin: 3,
};

export interface SessionRoleTabProps {
  readonly user: PublicUserAccount | null;
  readonly tokenId: string | null;
  readonly activeRole: AppRole | null;
  readonly baseRole: AppRole | null;
  readonly permissions: readonly string[];
  readonly onSwitchRole: (role: AppRole) => Promise<boolean>;
  readonly onLogout: () => Promise<void>;
}

export function SessionRoleTab({
  user,
  tokenId,
  activeRole,
  baseRole,
  permissions,
  onSwitchRole,
  onLogout,
}: SessionRoleTabProps): React.JSX.Element {
  return (
    <div className="space-y-4">
      <div className="p-4 rounded-xl bg-slate-950/60 border border-slate-800 space-y-2">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-sm font-semibold text-white">{user?.displayName}</div>
            <div className="text-xs font-mono text-slate-400">
              @{user?.username} · Token {tokenId ?? 'session'}
            </div>
          </div>
          <div className="text-right font-mono">
            <div className="text-xs text-blue-400 font-semibold uppercase">{activeRole}</div>
            <div className="text-[11px] text-slate-500">Base: {baseRole}</div>
          </div>
        </div>
      </div>

      <div className="space-y-2">
        <h3 className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
          Cambia Ruolo Operativo Sessione
        </h3>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {ROLE_LIST.map((r) => {
            const baseRank = ROLE_RANK[baseRole ?? APP_ROLES.VIEWER];
            const disabled = baseRole !== APP_ROLES.ADMIN && ROLE_RANK[r] > baseRank;
            const active = activeRole === r;
            return (
              <button
                key={r}
                type="button"
                disabled={disabled}
                onClick={() => void onSwitchRole(r)}
                className={`min-h-[44px] px-3 py-2 rounded-lg border text-left transition-colors ${
                  active
                    ? 'border-blue-500 bg-blue-600/20 text-white font-semibold'
                    : disabled
                    ? 'border-slate-800 bg-slate-950/30 text-slate-600 cursor-not-allowed'
                    : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-600'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span>{ROLE_LABELS[r]}</span>
                  {active && <Check className="w-3.5 h-3.5 text-blue-400" />}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
          Permessi Attivi ({permissions.length})
        </div>
        <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
          {permissions.map((perm) => (
            <span
              key={perm}
              className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-300"
            >
              {perm}
            </span>
          ))}
        </div>
      </div>

      <div className="pt-2 border-t border-slate-800 flex justify-end">
        <button
          type="button"
          onClick={() => void onLogout()}
          className="min-h-[44px] px-4 py-2 rounded-lg bg-rose-950/60 hover:bg-rose-900 border border-rose-800 text-rose-200 font-medium flex items-center gap-2"
        >
          <LogOut className="w-4 h-4" />
          <span>Disconnetti e Revoca Sessione</span>
        </button>
      </div>
    </div>
  );
}
