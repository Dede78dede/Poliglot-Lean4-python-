import React from 'react';
import { Shield } from 'lucide-react';
import type { PolyglotSettings } from '../../../services/settings/settings-types';
import { settingsStore } from '../../../services/settings/settings-store';
import { FEATURE_FLAGS } from '../../../../shared/flags/feature-flag-registry';
import { AVAILABLE_LEAN_TOOLCHAINS } from '../../../../shared/config/toolchain-policy';
import { AdminDiagnosticsPanel } from '../../debug/AdminDiagnosticsPanel';
import type { ApplySettingPatch } from './SettingsSectionsPrimary';

export function FlagsSettingsSection({
  settings,
  normalizedQuery,
  applySettingPatch,
}: {
  readonly settings: PolyglotSettings;
  readonly normalizedQuery: string;
  readonly applySettingPatch: ApplySettingPatch;
}): React.JSX.Element {
  return (
    <div className="space-y-3">
      <p className="text-slate-400 text-xs">
        45 feature flags. Toggling overrides .env configuration for this browser session.
      </p>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
        {Object.entries(FEATURE_FLAGS)
          .filter(
            ([key, def]) =>
              !normalizedQuery ||
              key.toLowerCase().includes(normalizedQuery) ||
              def.description.toLowerCase().includes(normalizedQuery),
          )
          .map(([key, def]) => {
            const enabled = settings.flags[key] !== undefined ? settings.flags[key] : def.default;
            const isExp = def.category === 'experiment';
            return (
              <div
                key={key}
                className="flex items-center justify-between p-2.5 rounded bg-neutral-900/50 border border-neutral-800"
              >
                <div className="min-w-0 pr-2">
                  <div className="font-mono text-[11px] font-semibold text-slate-200 truncate flex items-center gap-1.5">
                    {key}
                    {isExp && (
                      <span className="px-1 py-0.2 rounded bg-amber-950 text-amber-400 text-[9px] font-mono border border-amber-800">
                        EXP
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] text-slate-500 font-mono">
                    Phase {def.phase} · {def.category}
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => applySettingPatch('flags', { [key]: e.target.checked })}
                  className="w-4 h-4 rounded text-blue-600 shrink-0"
                />
              </div>
            );
          })}
      </div>
    </div>
  );
}

export function SecondarySettingsSection({
  category,
  settings,
  isAdmin,
  applySettingPatch,
  onPersistServer,
}: {
  readonly category: 'toolchain' | 'chat' | 'privacy' | 'advanced';
  readonly settings: PolyglotSettings;
  readonly isAdmin: boolean;
  readonly applySettingPatch: ApplySettingPatch;
  readonly onPersistServer: () => void;
}): React.JSX.Element {
  if (category === 'toolchain') {
    return (
      <div className="space-y-3 max-w-2xl">
        <h3 className="font-semibold text-slate-200">Installed Lean 4 Toolchains</h3>
        <div className="grid grid-cols-2 gap-2 font-mono text-xs">
          {AVAILABLE_LEAN_TOOLCHAINS.map((tc) => (
            <div
              key={tc}
              className="p-2.5 bg-neutral-900 border border-neutral-800 rounded flex items-center justify-between"
            >
              <span className="text-slate-200">{tc}</span>
              <span className="text-emerald-400 text-[10px] font-bold">READY</span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (category === 'chat') {
    return (
      <div className="space-y-4 max-w-2xl">
        <div className="flex items-center justify-between">
          <div>
            <div className="font-semibold text-slate-200">Max Autonomous Tool Calls</div>
            <div className="text-slate-500 text-[11px]">Hard guardrail for autonomous mode (1 - 200).</div>
          </div>
          <input
            type="number"
            min={1}
            max={200}
            value={settings.chat.maxToolCalls}
            onChange={(e) => applySettingPatch('chat', { maxToolCalls: Number(e.target.value) })}
            className="w-20 px-2 py-1 bg-neutral-900 border border-neutral-700 rounded text-slate-200 font-mono text-center"
          />
        </div>

        <div className="flex items-center justify-between">
          <div>
            <div className="font-semibold text-slate-200">Auto-Archive on Idle</div>
            <div className="text-slate-500 text-[11px]">Propose safe project ZIP when workspace is idle.</div>
          </div>
          <input
            type="checkbox"
            checked={settings.chat.autoArchiveEnabled}
            onChange={(e) => applySettingPatch('chat', { autoArchiveEnabled: e.target.checked })}
            className="w-4 h-4 rounded text-blue-600"
          />
        </div>
      </div>
    );
  }

  if (category === 'privacy') {
    return (
      <div className="space-y-4 max-w-2xl">
        <div className="p-3 bg-neutral-900 border border-neutral-800 rounded-lg text-slate-300 text-xs leading-relaxed space-y-2">
          <div className="font-semibold text-slate-100 flex items-center gap-1.5">
            <Shield className="w-4 h-4 text-emerald-400" />
            Local-First Architecture & Zero Telemetry
          </div>
          <p>
            Polyglot Code Studio adheres to an offline-first, local-only telemetry discipline. No analytics, tracking tokens, or user data are transmitted to external servers without explicit user confirmation.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 max-w-2xl">
      <div className="flex items-center justify-between">
        <div>
          <div className="font-semibold text-slate-200">Debug Mode</div>
          <div className="text-slate-500 text-[11px]">Verbose console logging and trace IDs.</div>
        </div>
        <input
          type="checkbox"
          checked={settings.advanced.debugMode}
          onChange={(e) => applySettingPatch('advanced', { debugMode: e.target.checked })}
          className="w-4 h-4 rounded text-blue-600"
        />
      </div>

      <button
        type="button"
        onClick={() => {
          settingsStore.resetAllToDefaults();
          onPersistServer();
        }}
        className="px-3 py-1.5 rounded bg-rose-950/60 hover:bg-rose-900/80 border border-rose-800 text-rose-300 text-xs font-medium transition-colors"
      >
        Reset All Settings to Defaults
      </button>

      <AdminDiagnosticsPanel isAdmin={isAdmin} />
    </div>
  );
}
