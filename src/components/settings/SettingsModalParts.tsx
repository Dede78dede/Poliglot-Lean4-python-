/**
 * SettingsModal Presentational Subcomponents & Helpers
 *
 * Extracted from SettingsModal.tsx to keep modal state/sync logic and
 * section rendering cleanly separated.
 */

import React from 'react';
import {
  X,
  Search,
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
import type { PolyglotSettings, SettingsCategory } from '../../services/settings/settings-types';
import type { SettingsCategoryItem } from './sections/SettingsNavSidebar';
import {
  EditorSettingsSection,
  AppearanceSettingsSection,
  ProvidersSettingsSection,
} from './sections/SettingsSectionsPrimary';
import { FlagsSettingsSection, SecondarySettingsSection } from './sections/SettingsSectionsSecondary';

export const SETTINGS_CATEGORIES: readonly SettingsCategoryItem[] = [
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

export function isSecondarySettingsCategory(
  category: SettingsCategory
): category is 'toolchain' | 'chat' | 'privacy' | 'advanced' {
  return (
    category === 'toolchain' ||
    category === 'chat' ||
    category === 'privacy' ||
    category === 'advanced'
  );
}

export function downloadSettingsExport(): void {
  const json = settingsStore.exportJson();
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `polyglot-settings-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

export interface SettingsAuthSummary {
  readonly authenticated: boolean;
  readonly activeRole?: string | null | undefined;
  readonly user?: { readonly username?: string } | null | undefined;
  readonly openAuthModal: () => void;
}

export function SettingsModalHeader({
  auth,
  searchQuery,
  onSearchChange,
  onClose,
}: {
  readonly auth: SettingsAuthSummary | null;
  readonly searchQuery: string;
  readonly onSearchChange: (value: string) => void;
  readonly onClose: () => void;
}): React.JSX.Element {
  return (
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
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search all settings..."
            className="w-full pl-8 pr-3 py-1 bg-neutral-900 border border-neutral-700 rounded-md text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-blue-500"
          />
        </div>

        <button
          type="button"
          onClick={onClose}
          title="Close Settings (Esc)"
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded text-slate-400 hover:text-white hover:bg-neutral-800 transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
}

export function SettingsReadOnlyBanner({
  auth,
}: {
  readonly auth: SettingsAuthSummary;
}): React.JSX.Element {
  return (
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
  );
}

export function SettingsSectionContent({
  activeCategory,
  settings,
  normalizedQuery,
  revealedKeys,
  isAdmin,
  applySettingPatch,
  onToggleReveal,
  onPersistServer,
}: {
  readonly activeCategory: SettingsCategory;
  readonly settings: PolyglotSettings;
  readonly normalizedQuery: string;
  readonly revealedKeys: Record<string, boolean>;
  readonly isAdmin: boolean;
  readonly applySettingPatch: <K extends keyof PolyglotSettings>(
    category: K,
    patch: Partial<PolyglotSettings[K]>,
  ) => void;
  readonly onToggleReveal: (providerId: string) => void;
  readonly onPersistServer: () => void;
}): React.JSX.Element {
  return (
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
          onToggleReveal={onToggleReveal}
        />
      )}
      {activeCategory === 'flags' && (
        <FlagsSettingsSection
          settings={settings}
          normalizedQuery={normalizedQuery}
          applySettingPatch={applySettingPatch}
        />
      )}
      {isSecondarySettingsCategory(activeCategory) && (
        <SecondarySettingsSection
          category={activeCategory}
          settings={settings}
          isAdmin={isAdmin}
          applySettingPatch={applySettingPatch}
          onPersistServer={onPersistServer}
        />
      )}
    </div>
  );
}

export function SettingsUndoToast({
  message,
  onUndo,
}: {
  readonly message: string | null;
  readonly onUndo: () => void;
}): React.JSX.Element {
  return (
    <div className="flex items-center justify-between px-4 py-2 bg-blue-950 border-t border-blue-800 text-blue-200 text-xs shrink-0 animate-in fade-in">
      <span>{message ?? 'Setting modified'}</span>
      <button
        type="button"
        onClick={onUndo}
        className="flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white font-medium transition-colors"
      >
        <Undo2 className="w-3.5 h-3.5" />
        <span>Undo</span>
      </button>
    </div>
  );
}
