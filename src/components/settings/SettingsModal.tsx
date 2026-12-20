/**
 * SettingsModal Component (Sprint 11.0.2, Task ST1 & ST2)
 *
 * Fullscreen modal with:
 * - 12 categories left nav
 * - Global search filtering
 * - Immediate apply with 5-second undo toast
 * - Reset to defaults per section
 * - JSON Export/Import with strict Zod validation
 * - Token Vault credential management
 */

import React, { useSyncExternalStore, useState } from 'react';
import {
  X,
  Search,
  RotateCcw,
  Undo2,
  Sliders,
  Palette,
  Cpu,
  Brain,
  Flag,
  Network,
  Wrench,
  Keyboard,
  MessageSquare,
  Database,
  Shield,
  Cog,
  Lock,
  UserCheck,
} from 'lucide-react';
import { settingsStore } from '../../services/settings/settings-store';
import type { PolyglotSettings } from '../../services/settings/settings-types';
import { useOptionalAuthContext } from '../../context/AuthContext';
import { saveServerSettings } from '../../services/auth/api-client';
import { APP_ROLES } from '../../../shared/auth/roles';
import { SettingsNavSidebar, type SettingsCategoryItem } from './sections/SettingsNavSidebar';
import {
  EditorSettingsSection,
  AppearanceSettingsSection,
  ProvidersSettingsSection,
} from './sections/SettingsSectionsPrimary';
import { FlagsSettingsSection, SecondarySettingsSection } from './sections/SettingsSectionsSecondary';

const CATEGORIES: readonly SettingsCategoryItem[] = [
  { id: 'editor', label: 'Editor', icon: Sliders },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'runtime', label: 'Runtime', icon: Cpu },
  { id: 'providers', label: 'AI Providers', icon: Brain },
  { id: 'flags', label: 'Feature Flags', icon: Flag },
  { id: 'mcp', label: 'MCP Server', icon: Network },
  { id: 'toolchain', label: 'Toolchain', icon: Wrench },
  { id: 'keybindings', label: 'Keybindings', icon: Keyboard },
  { id: 'chat', label: 'Chat & Prover', icon: MessageSquare },
  { id: 'memory', label: '5-Tier Memory', icon: Database },
  { id: 'privacy', label: 'Privacy & Data', icon: Shield },
  { id: 'advanced', label: 'Advanced', icon: Cog },
];

export function SettingsModal(): React.JSX.Element | null {
  const snapshot = useSyncExternalStore(settingsStore.subscribe, settingsStore.getSnapshot);
  const auth = useOptionalAuthContext();
  const [importError, setImportError] = useState<string | null>(null);
  const [importSuccess, setImportSuccess] = useState<boolean>(false);
  const [serverSyncMessage, setServerSyncMessage] = useState<string | null>(null);
  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});

  if (!snapshot.isModalOpen) return null;

  const { settings, activeCategory, searchQuery, undoAvailable, undoMessage } = snapshot;
  const canPersistServer = Boolean(auth?.authenticated && auth.hasPermission('settings:write'));
  const isAdmin = Boolean(auth?.authenticated && auth.activeRole === APP_ROLES.ADMIN);
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const persistToServer = (nextSettings?: PolyglotSettings) => {
    if (!canPersistServer) return;
    const payload = nextSettings ?? settingsStore.getSnapshot().settings;
    void saveServerSettings(payload)
      .then(() => {
        setServerSyncMessage('Sincronizzato sul server');
      })
      .catch((err: unknown) => {
        setServerSyncMessage(
          `Salvataggio locale (sync server non riuscito: ${err instanceof Error ? err.message : String(err)})`,
        );
      });
  };

  const applySettingPatch = <K extends keyof PolyglotSettings>(
    category: K,
    patch: Partial<PolyglotSettings[K]>,
  ) => {
    settingsStore.updateSettings(category, patch);
    persistToServer();
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const text = String(event.target?.result || '');
      const res = settingsStore.importJson(text);
      if (res.success) {
        setImportSuccess(true);
        setImportError(null);
        persistToServer();
        setTimeout(() => setImportSuccess(false), 3000);
      } else {
        setImportError(res.error || 'Validation error');
      }
    };
    reader.readAsText(file);
  };

  const handleExport = () => {
    const json = settingsStore.exportJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `polyglot-settings-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const isSecondaryCategory =
    activeCategory === 'toolchain' ||
    activeCategory === 'chat' ||
    activeCategory === 'privacy' ||
    activeCategory === 'advanced';

  return (
    <div
      role="dialog"
      aria-label="Polyglot Studio Settings"
      aria-modal="true"
      className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4 backdrop-blur-xs select-none"
    >
      <div className="bg-[#090d15] border border-neutral-800 rounded-xl w-full max-w-5xl h-[85vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 px-6 py-3.5 bg-[#06090e] border-b border-neutral-800 shrink-0">
          <div className="flex items-center gap-3">
            <Cog className="w-5 h-5 text-blue-400" />
            <h1 className="text-base font-semibold text-slate-100">Settings</h1>
            <span className="text-[11px] font-mono text-slate-500">Ctrl+,</span>
            {auth && (
              <button
                type="button"
                onClick={() => auth.openAuthModal()}
                className="min-h-[36px] px-2.5 py-1 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 text-[11px] font-mono text-slate-200 flex items-center gap-1.5"
              >
                <UserCheck className="w-3.5 h-3.5 text-blue-400" />
                <span>
                  {auth.authenticated
                    ? `${auth.user?.username ?? 'session'} · ${(auth.activeRole ?? 'viewer').toUpperCase()}`
                    : 'Accedi / Ruolo'}
                </span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-3">
            <div className="relative w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => settingsStore.setSearchQuery(e.target.value)}
                placeholder="Search all settings..."
                className="w-full pl-8 pr-3 py-1 bg-neutral-900 border border-neutral-700 rounded-md text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-blue-500"
              />
            </div>

            <button
              type="button"
              onClick={() => settingsStore.closeModal()}
              title="Close Settings (Esc)"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded text-slate-400 hover:text-white hover:bg-neutral-800 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>

        {auth && !canPersistServer && (
          <div className="px-6 py-2 bg-amber-950/30 border-b border-amber-900/50 text-[11px] text-amber-200 flex items-center justify-between gap-2 shrink-0">
            <span className="flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-amber-400" />
              {auth.authenticated
                ? `Ruolo attivo (${auth.activeRole}): sola lettura lato server. Le modifiche restano locali nella sessione browser.`
                : 'Non autenticato: accedi come Admin per persistere la configurazione globale sul server.'}
            </span>
            <button
              type="button"
              onClick={() => auth.openAuthModal()}
              className="px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white font-medium"
            >
              Cambia Utente / Ruolo
            </button>
          </div>
        )}

        {serverSyncMessage && (
          <div className="px-6 py-1.5 bg-slate-900 border-b border-slate-800 text-[11px] font-mono text-emerald-300 shrink-0">
            {serverSyncMessage}
          </div>
        )}

        {/* Body Container: Nav on Left, Content on Right */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          <SettingsNavSidebar
            categories={CATEGORIES}
            activeCategory={activeCategory}
            importSuccess={importSuccess}
            importError={importError}
            onSelectCategory={(id) => settingsStore.setCategory(id)}
            onExport={handleExport}
            onImportFile={handleImportFile}
          />

          <main className="flex-1 flex flex-col min-w-0 bg-[#090d15] overflow-hidden">
            <div className="flex items-center justify-between px-6 py-2.5 bg-[#080c13] border-b border-neutral-800 shrink-0">
              <span className="text-xs font-semibold text-slate-200 uppercase tracking-wider font-mono">
                {CATEGORIES.find((c) => c.id === activeCategory)?.label ?? activeCategory} Settings
              </span>
              <button
                type="button"
                onClick={() => {
                  settingsStore.resetSectionToDefaults(activeCategory);
                  persistToServer();
                }}
                className="flex items-center gap-1 px-2.5 py-1 rounded bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-slate-400 hover:text-slate-200 text-xs transition-colors"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset Section</span>
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-6 text-xs">
              {activeCategory === 'editor' && (
                <EditorSettingsSection settings={settings} applySettingPatch={applySettingPatch} />
              )}

              {activeCategory === 'appearance' && (
                <AppearanceSettingsSection settings={settings} applySettingPatch={applySettingPatch} />
              )}

              {activeCategory === 'providers' && (
                <ProvidersSettingsSection
                  settings={settings}
                  revealedKeys={revealedKeys}
                  onToggleReveal={(providerId) =>
                    setRevealedKeys((k) => ({ ...k, [providerId]: !k[providerId] }))
                  }
                />
              )}

              {activeCategory === 'flags' && (
                <FlagsSettingsSection
                  settings={settings}
                  normalizedQuery={normalizedQuery}
                  applySettingPatch={applySettingPatch}
                />
              )}

              {isSecondaryCategory && (
                <SecondarySettingsSection
                  category={activeCategory}
                  settings={settings}
                  isAdmin={isAdmin}
                  applySettingPatch={applySettingPatch}
                  onPersistServer={() => persistToServer()}
                />
              )}
            </div>
          </main>
        </div>

        {/* 5-Second Undo Toast at Bottom */}
        {undoAvailable && (
          <div className="flex items-center justify-between px-4 py-2 bg-blue-950 border-t border-blue-800 text-blue-200 text-xs shrink-0 animate-in fade-in">
            <span>{undoMessage ?? 'Setting modified'}</span>
            <button
              type="button"
              onClick={() => settingsStore.undoLastChange()}
              className="flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white font-medium transition-colors"
            >
              <Undo2 className="w-3.5 h-3.5" />
              <span>Undo</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
