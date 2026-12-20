import React, { useState } from 'react';
import { UserPlus } from 'lucide-react';

export interface AuthBootstrapFormProps {
  readonly onBootstrapAdmin: (input: {
    username: string;
    displayName?: string;
    password: string;
  }) => Promise<boolean>;
  readonly onSuccess: () => void;
}

export function AuthBootstrapForm({
  onBootstrapAdmin,
  onSuccess,
}: AuthBootstrapFormProps): React.JSX.Element {
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    const ok = await onBootstrapAdmin({
      username,
      displayName: displayName || undefined,
      password,
    });
    setSubmitting(false);
    if (ok) {
      setPassword('');
      onSuccess();
    }
  };

  return (
    <form onSubmit={(e) => void handleBootstrap(e)} className="space-y-4">
      <div className="p-3 rounded-lg bg-slate-950/60 border border-slate-800 text-slate-300 leading-relaxed">
        Nessun account amministratore registrato nel vault locale. Crea il primo account Admin per proteggere le rotte <code className="font-mono text-blue-300">/api/v1/*</code>.
      </div>
      <div className="space-y-3">
        <div>
          <label htmlFor="bootstrap-username" className="block text-slate-300 mb-1 font-medium">
            Username Admin
          </label>
          <input
            id="bootstrap-username"
            type="text"
            required
            minLength={2}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="admin"
            className="w-full px-3 py-2 min-h-[44px] rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-hidden focus:border-blue-500"
          />
        </div>
        <div>
          <label htmlFor="bootstrap-display" className="block text-slate-300 mb-1 font-medium">
            Nome visualizzato
          </label>
          <input
            id="bootstrap-display"
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Workspace Administrator"
            className="w-full px-3 py-2 min-h-[44px] rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-hidden focus:border-blue-500"
          />
        </div>
        <div>
          <label htmlFor="bootstrap-password" className="block text-slate-300 mb-1 font-medium">
            Password (min 8 caratteri)
          </label>
          <input
            id="bootstrap-password"
            type="password"
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full px-3 py-2 min-h-[44px] rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-hidden focus:border-blue-500"
          />
        </div>
      </div>
      <button
        type="submit"
        disabled={submitting}
        className="w-full min-h-[44px] px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-semibold flex items-center justify-center gap-2"
      >
        <UserPlus className="w-4 h-4" />
        <span>{submitting ? 'Creazione...' : 'Crea Amministratore ed Entra'}</span>
      </button>
    </form>
  );
}

export interface AuthLoginFormProps {
  readonly envPasscodeConfigured: boolean;
  readonly onLogin: (input: {
    username?: string;
    password?: string;
    passcode?: string;
  }) => Promise<boolean>;
  readonly onLoginWithToken: (token: string) => Promise<boolean>;
  readonly onSuccess: () => void;
}

export function AuthLoginForm({
  envPasscodeConfigured,
  onLogin,
  onLoginWithToken,
  onSuccess,
}: AuthLoginFormProps): React.JSX.Element {
  const [loginMode, setLoginMode] = useState<'credentials' | 'token' | 'passcode'>('credentials');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [passcode, setPasscode] = useState('');
  const [rawTokenInput, setRawTokenInput] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    let ok: boolean;
    if (loginMode === 'token') {
      ok = await onLoginWithToken(rawTokenInput);
      setRawTokenInput('');
    } else if (loginMode === 'passcode') {
      ok = await onLogin({ passcode });
      setPasscode('');
    } else {
      ok = await onLogin({ username, password });
      setPassword('');
    }
    setSubmitting(false);
    if (ok) {
      onSuccess();
    }
  };

  return (
    <form onSubmit={(e) => void handleLogin(e)} className="space-y-4">
      <div className="flex gap-2 border-b border-slate-800 pb-3">
        <button
          type="button"
          onClick={() => setLoginMode('credentials')}
          className={`min-h-[40px] px-3 rounded-lg font-medium ${
            loginMode === 'credentials' ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-300'
          }`}
        >
          Utente e Password
        </button>
        <button
          type="button"
          onClick={() => setLoginMode('token')}
          className={`min-h-[40px] px-3 rounded-lg font-medium ${
            loginMode === 'token' ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-300'
          }`}
        >
          Token Vault Bearer
        </button>
        {envPasscodeConfigured && (
          <button
            type="button"
            onClick={() => setLoginMode('passcode')}
            className={`min-h-[40px] px-3 rounded-lg font-medium ${
              loginMode === 'passcode' ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-300'
            }`}
          >
            Passcode Admin
          </button>
        )}
      </div>

      {loginMode === 'credentials' && (
        <div className="space-y-3">
          <div>
            <label htmlFor="login-username" className="block text-slate-300 mb-1 font-medium">
              Username
            </label>
            <input
              id="login-username"
              type="text"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full px-3 py-2 min-h-[44px] rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-hidden focus:border-blue-500"
            />
          </div>
          <div>
            <label htmlFor="login-password" className="block text-slate-300 mb-1 font-medium">
              Password
            </label>
            <input
              id="login-password"
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-3 py-2 min-h-[44px] rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-hidden focus:border-blue-500"
            />
          </div>
        </div>
      )}

      {loginMode === 'token' && (
        <div>
          <label htmlFor="login-token" className="block text-slate-300 mb-1 font-medium">
            Bearer Token dal Vault
          </label>
          <input
            id="login-token"
            type="password"
            required
            value={rawTokenInput}
            onChange={(e) => setRawTokenInput(e.target.value)}
            placeholder="Incolla token Bearer..."
            className="w-full px-3 py-2 min-h-[44px] rounded-lg bg-slate-950 border border-slate-700 text-slate-100 font-mono focus:outline-hidden focus:border-blue-500"
          />
        </div>
      )}

      {loginMode === 'passcode' && (
        <div>
          <label htmlFor="login-passcode" className="block text-slate-300 mb-1 font-medium">
            Passcode Amministratore Ambiente
          </label>
          <input
            id="login-passcode"
            type="password"
            required
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
            className="w-full px-3 py-2 min-h-[44px] rounded-lg bg-slate-950 border border-slate-700 text-slate-100 focus:outline-hidden focus:border-blue-500"
          />
        </div>
      )}

      <button
        type="submit"
        disabled={submitting}
        className="w-full min-h-[44px] px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-semibold"
      >
        {submitting ? 'Verifica...' : 'Accedi al Workspace'}
      </button>
    </form>
  );
}
