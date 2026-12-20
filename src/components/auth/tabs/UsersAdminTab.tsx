import React, { useState } from 'react';
import { Trash2 } from 'lucide-react';
import {
  APP_ROLES,
  ROLE_LABELS,
  ROLE_LIST,
  type AppRole,
  type PublicUserAccount,
} from '../../../../shared/auth/roles';
import {
  createUserAccount,
  deleteUserAccount,
  fetchUsers,
  updateUserRoleRequest,
} from '../../../services/auth/api-client';

export interface UsersAdminTabProps {
  readonly users: readonly PublicUserAccount[];
  readonly onUsersChange: (users: readonly PublicUserAccount[]) => void;
  readonly onFeedback: (message: string | null) => void;
}

export function UsersAdminTab({
  users,
  onUsersChange,
  onFeedback,
}: UsersAdminTabProps): React.JSX.Element {
  const [newUserUsername, setNewUserUsername] = useState('');
  const [newUserDisplayName, setNewUserDisplayName] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserRole, setNewUserRole] = useState<AppRole>(APP_ROLES.VERIFIER);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    onFeedback(null);
    try {
      await createUserAccount({
        username: newUserUsername,
        displayName: newUserDisplayName || undefined,
        password: newUserPassword,
        role: newUserRole,
      });
      setNewUserUsername('');
      setNewUserDisplayName('');
      setNewUserPassword('');
      onUsersChange(await fetchUsers());
      onFeedback('Utente creato con successo.');
    } catch (err: unknown) {
      onFeedback(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="space-y-4">
      <form
        onSubmit={(e) => void handleCreateUser(e)}
        className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-3 rounded-lg bg-slate-950/60 border border-slate-800"
      >
        <input
          type="text"
          required
          minLength={2}
          value={newUserUsername}
          onChange={(e) => setNewUserUsername(e.target.value)}
          placeholder="Username"
          className="px-3 py-2 min-h-[44px] rounded bg-slate-900 border border-slate-700 text-slate-100"
        />
        <input
          type="text"
          value={newUserDisplayName}
          onChange={(e) => setNewUserDisplayName(e.target.value)}
          placeholder="Nome visualizzato"
          className="px-3 py-2 min-h-[44px] rounded bg-slate-900 border border-slate-700 text-slate-100"
        />
        <input
          type="password"
          required
          minLength={8}
          value={newUserPassword}
          onChange={(e) => setNewUserPassword(e.target.value)}
          placeholder="Password (min 8 char)"
          className="px-3 py-2 min-h-[44px] rounded bg-slate-900 border border-slate-700 text-slate-100"
        />
        <div className="flex gap-2">
          <select
            aria-label="Ruolo nuovo utente"
            value={newUserRole}
            onChange={(e) => setNewUserRole(e.target.value as AppRole)}
            className="flex-1 px-3 py-2 min-h-[44px] rounded bg-slate-900 border border-slate-700 text-slate-100"
          >
            {ROLE_LIST.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </select>
          <button
            type="submit"
            className="min-h-[44px] px-4 rounded bg-blue-600 hover:bg-blue-500 text-white font-semibold"
          >
            Crea
          </button>
        </div>
      </form>

      <div className="space-y-2">
        {users.map((u) => (
          <div
            key={u.id}
            className="p-3 rounded-lg bg-slate-950/60 border border-slate-800 flex items-center justify-between gap-3"
          >
            <div className="min-w-0">
              <div className="font-semibold text-white truncate">{u.displayName}</div>
              <div className="text-[11px] font-mono text-slate-400">@{u.username}</div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <select
                aria-label={`Ruolo utente ${u.username}`}
                value={u.role}
                onChange={async (e) => {
                  try {
                    await updateUserRoleRequest(u.id, e.target.value as AppRole);
                    onUsersChange(await fetchUsers());
                  } catch (err: unknown) {
                    onFeedback(err instanceof Error ? err.message : String(err));
                  }
                }}
                className="px-2 py-1.5 min-h-[40px] rounded bg-slate-900 border border-slate-700 text-slate-100"
              >
                {ROLE_LIST.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r]}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await deleteUserAccount(u.id);
                    onUsersChange(await fetchUsers());
                  } catch (err: unknown) {
                    onFeedback(err instanceof Error ? err.message : String(err));
                  }
                }}
                aria-label={`Elimina utente ${u.username}`}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded border border-rose-800 hover:bg-rose-950 text-rose-300"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
