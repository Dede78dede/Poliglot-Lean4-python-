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
import { RotateCcw } from 'lucide-react';
import { settingsStore } from '../../services/settings/settings-store';
import type { PolyglotSettings } from '../../services/settings/settings-types';
import { useOptionalAuthContext } from '../../context/AuthContext';
import { saveServerSettings } from '../../services/auth/api-client';
import { APP_ROLES } from '../../../shared/auth/roles';
import { SettingsNavSidebar } from './sections/SettingsNavSidebar';
import {
  SETTINGS_CATEGORIES,
  SettingsModalHeader,
  SettingsReadOnlyBanner,
  SettingsSectionContent,
  SettingsUndoToast,
  downloadSettingsExport,
} from './SettingsModalParts';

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
      .then(() => setServerSyncMessage('Sincronizzato sul server'))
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

  return (
    <div
      role="dialog"
      aria-label="Polyglot Studio Settings"
      aria-modal="true"
      className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4 backdrop-blur-xs select-none"
    >
      <div className="bg-[#090d15] border border-neutral-800 rounded-xl w-full max-w-5xl h-[85vh] flex flex-col overflow-hidden shadow-2xl">
        <SettingsModalHeader
          auth={auth}
          searchQuery={searchQuery}
          onSearchChange={(val) => settingsStore.setSearchQuery(val)}
          onClose={() => settingsStore.closeModal()}
        />

        {auth && !canPersistServer && <SettingsReadOnlyBanner auth={auth} />}

        {serverSyncMessage && (
          <div className="px-6 py-1.5 bg-slate-900 border-b border-slate-800 text-[11px] font-mono text-emerald-300 shrink-0">
            {serverSyncMessage}
          </div>
        )}

        <div className="flex-1 flex min-h-0 overflow-hidden">
          <SettingsNavSidebar
            categories={SETTINGS_CATEGORIES}
            activeCategory={activeCategory}
            importSuccess={importSuccess}
            importError={importError}
            onSelectCategory={(id) => settingsStore.setCategory(id)}
            onExport={downloadSettingsExport}
            onImportFile={handleImportFile}
          />

          <main className="flex-1 flex flex-col min-w-0 bg-[#090d15] overflow-hidden">
            <div className="flex items-center justify-between px-6 py-2.5 bg-[#080c13] border-b border-neutral-800 shrink-0">
              <span className="text-xs font-semibold text-slate-200 uppercase tracking-wider font-mono">
                {SETTINGS_CATEGORIES.find((c) => c.id === activeCategory)?.label ?? activeCategory} Settings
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

            <SettingsSectionContent
              activeCategory={activeCategory}
              settings={settings}
              normalizedQuery={normalizedQuery}
              revealedKeys={revealedKeys}
              isAdmin={isAdmin}
              applySettingPatch={applySettingPatch}
              onToggleReveal={(providerId) =>
                setRevealedKeys((k) => ({ ...k, [providerId]: !k[providerId] }))
              }
              onPersistServer={() => persistToServer()}
            />
          </main>
        </div>

        {undoAvailable && (
          <SettingsUndoToast
            message={undoMessage}
            onUndo={() => settingsStore.undoLastChange()}
          />
        )}
      </div>
    </div>
  );
}
