import React from 'react';
import { Eye, EyeOff, ExternalLink } from 'lucide-react';
import type { AppearanceSettings, PolyglotSettings } from '../../../services/settings/settings-types';
import { settingsStore } from '../../../services/settings/settings-store';
import { AI_PROVIDERS } from '../../../services/ai/ai-provider-registry';
import { getSetupSecretByProviderId } from '../../../../shared/config/setup-secrets-catalog';

export type ApplySettingPatch = <K extends keyof PolyglotSettings>(
  category: K,
  patch: Partial<PolyglotSettings[K]>,
) => void;

export function EditorSettingsSection({
  settings,
  applySettingPatch,
}: {
  readonly settings: PolyglotSettings;
  readonly applySettingPatch: ApplySettingPatch;
}): React.JSX.Element {
  return (
    <div className="space-y-4 max-w-2xl">
      <div className="flex items-center justify-between">
        <div>
          <div className="font-semibold text-slate-200">Font Size</div>
          <div className="text-slate-500 text-[11px]">Controls the font size in pixels (8 - 36).</div>
        </div>
        <input
          type="number"
          min={8}
          max={36}
          value={settings.editor.fontSize}
          onChange={(e) => applySettingPatch('editor', { fontSize: Number(e.target.value) })}
          className="w-20 px-2 py-1 bg-neutral-900 border border-neutral-700 rounded text-slate-200 font-mono text-center"
        />
      </div>

      <div className="flex items-center justify-between">
        <div>
          <div className="font-semibold text-slate-200">Tab Size</div>
          <div className="text-slate-500 text-[11px]">The number of spaces a tab is equal to.</div>
        </div>
        <input
          type="number"
          min={1}
          max={8}
          value={settings.editor.tabSize}
          onChange={(e) => applySettingPatch('editor', { tabSize: Number(e.target.value) })}
          className="w-20 px-2 py-1 bg-neutral-900 border border-neutral-700 rounded text-slate-200 font-mono text-center"
        />
      </div>

      <div className="flex items-center justify-between">
        <div>
          <div className="font-semibold text-slate-200">Sticky Scroll</div>
          <div className="text-slate-500 text-[11px]">Pins class, def, and theorem headers while scrolling.</div>
        </div>
        <input
          type="checkbox"
          checked={settings.editor.stickyScroll}
          onChange={(e) => applySettingPatch('editor', { stickyScroll: e.target.checked })}
          className="w-4 h-4 rounded text-blue-600"
        />
      </div>

      <div className="flex items-center justify-between">
        <div>
          <div className="font-semibold text-slate-200">Bracket Pair Colorization</div>
          <div className="text-slate-500 text-[11px]">Renders matching brackets with distinct colors.</div>
        </div>
        <input
          type="checkbox"
          checked={settings.editor.bracketPairColorization}
          onChange={(e) => applySettingPatch('editor', { bracketPairColorization: e.target.checked })}
          className="w-4 h-4 rounded text-blue-600"
        />
      </div>

      <div className="flex items-center justify-between">
        <div>
          <div className="font-semibold text-slate-200">Minimap</div>
          <div className="text-slate-500 text-[11px]">Shows Monaco code minimap overview ruler.</div>
        </div>
        <input
          type="checkbox"
          checked={settings.editor.minimap}
          onChange={(e) => applySettingPatch('editor', { minimap: e.target.checked })}
          className="w-4 h-4 rounded text-blue-600"
        />
      </div>
    </div>
  );
}

export function AppearanceSettingsSection({
  settings,
  applySettingPatch,
}: {
  readonly settings: PolyglotSettings;
  readonly applySettingPatch: ApplySettingPatch;
}): React.JSX.Element {
  return (
    <div className="space-y-4 max-w-2xl">
      <div className="flex items-center justify-between">
        <div>
          <div className="font-semibold text-slate-200">Theme</div>
          <div className="text-slate-500 text-[11px]">Workbench color scheme.</div>
        </div>
        <select
          value={settings.appearance.theme}
          onChange={(e) =>
            applySettingPatch('appearance', { theme: e.target.value as AppearanceSettings['theme'] })
          }
          className="px-3 py-1 bg-neutral-900 border border-neutral-700 rounded text-slate-200"
        >
          <option value="dark">Dark Slate</option>
          <option value="light">Light</option>
          <option value="high-contrast">High Contrast (WCAG)</option>
          <option value="system">System Default</option>
        </select>
      </div>

      <div className="flex items-center justify-between">
        <div>
          <div className="font-semibold text-slate-200">Activity Bar Size</div>
          <div className="text-slate-500 text-[11px]">Default (48px) vs Compact (40px).</div>
        </div>
        <select
          value={settings.appearance.activityBarSize}
          onChange={(e) =>
            applySettingPatch('appearance', {
              activityBarSize: e.target.value as AppearanceSettings['activityBarSize'],
            })
          }
          className="px-3 py-1 bg-neutral-900 border border-neutral-700 rounded text-slate-200"
        >
          <option value="default">Default (48px)</option>
          <option value="compact">Compact (40px)</option>
        </select>
      </div>

      <div className="flex items-center justify-between">
        <div>
          <div className="font-semibold text-slate-200">Workspace Focus Mode</div>
          <div className="text-slate-500 text-[11px]">
            Core focuses on Dual Editor, Chat, Notebook, and Settings; Advanced Lab reveals FEMEV, Ledger, DAG, and Swarm tools.
          </div>
        </div>
        <select
          aria-label="Workspace Focus Mode"
          value={settings.appearance.workspaceMode ?? 'core'}
          onChange={(e) =>
            applySettingPatch('appearance', { workspaceMode: e.target.value as 'core' | 'lab' })
          }
          className="px-3 py-1 bg-neutral-900 border border-neutral-700 rounded text-slate-200"
        >
          <option value="core">Core (Focused)</option>
          <option value="lab">Laboratorio avanzato</option>
        </select>
      </div>
    </div>
  );
}

export function ProvidersSettingsSection({
  settings,
  revealedKeys,
  onToggleReveal,
}: {
  readonly settings: PolyglotSettings;
  readonly revealedKeys: Record<string, boolean>;
  readonly onToggleReveal: (providerId: string) => void;
}): React.JSX.Element {
  return (
    <div className="space-y-4">
      <p className="text-slate-400 text-xs">
        Credentials are securely persisted into Token Vault. Stored keys are never logged or exposed in plaintext.
      </p>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {AI_PROVIDERS.map((prov) => {
          const setupMeta = getSetupSecretByProviderId(prov.id);
          return (
            <div key={prov.id} className="p-3 bg-neutral-900/60 border border-neutral-800 rounded-lg space-y-2">
              <div className="flex items-center justify-between font-semibold text-slate-200">
                <span className="truncate">{prov.name}</span>
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
                    prov.capabilities.pricingUsdPerMillionInput === 0
                      ? 'bg-emerald-950 text-emerald-300'
                      : 'bg-neutral-800 text-slate-400'
                  }`}
                >
                  ${prov.capabilities.pricingUsdPerMillionInput}/1M in
                </span>
              </div>
              <p className="text-[11px] text-slate-400">{prov.description}</p>
              {prov.id === 'gemini' ? (
                <div className="px-2.5 py-1.5 bg-neutral-950/70 border border-neutral-800 rounded text-[11px] font-mono text-slate-400 flex items-center justify-between gap-2">
                  <span>Managed server-side via environment configuration</span>
                  {setupMeta?.officialUrl && (
                    <a
                      href={setupMeta.officialUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-blue-400 hover:text-blue-300 inline-flex items-center gap-1 shrink-0"
                    >
                      <span>{setupMeta.officialUrlLabel}</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              ) : (
                !prov.isLocal &&
                prov.id !== 'no-ai' && (
                  <div className="space-y-1.5">
                    <div className="relative">
                      <input
                        type={revealedKeys[prov.id] ? 'text' : 'password'}
                        placeholder="Enter API Key / Token"
                        defaultValue={settings.providers[prov.id]?.apiKey || ''}
                        onBlur={(e) => settingsStore.updateProviderCredential(prov.id, e.target.value)}
                        className="w-full pr-8 pl-2.5 py-1 bg-neutral-950 border border-neutral-700 rounded text-xs text-slate-200 font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => onToggleReveal(prov.id)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300"
                      >
                        {revealedKeys[prov.id] ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                    {setupMeta?.officialUrl && (
                      <div className="flex items-center justify-between text-[10px] text-slate-500 font-mono">
                        <span>Env: {setupMeta.envVar}</span>
                        <a
                          href={setupMeta.officialUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-blue-400 hover:text-blue-300 inline-flex items-center gap-1"
                        >
                          <span>{setupMeta.officialUrlLabel}</span>
                          <ExternalLink className="w-2.5 h-2.5" />
                        </a>
                      </div>
                    )}
                  </div>
                )
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
