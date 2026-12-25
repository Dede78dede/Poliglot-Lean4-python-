/**
 * Extracted sections and tool catalog for `NavigationDrawer`.
 */

import React from 'react';
import {
  VIEWS,
  type ActiveView,
  NAVIGATION_SECTIONS,
} from '../../constants/navigation';
import {
  Code2,
  BookOpen,
  ShieldCheck,
  FileCheck2,
  LayoutGrid,
  Settings,
  ChevronRight,
  Sparkles,
  UserCheck,
  FolderOpen,
  Wrench,
  FlaskConical,
  Network,
  Compass,
  FolderPlus,
  HardDrive,
  Database,
  KeyRound,
  Terminal,
  GitCompare,
  MessageSquare,
  Cpu,
  Layers,
} from 'lucide-react';
import type { useOptionalAuthContext } from '../../context/AuthContext';
import { ROLE_LIST, type AppRole } from '../../../shared/auth/roles';
import type { WorkbenchToolId } from './NavigationDrawer';

type OptionalAuth = ReturnType<typeof useOptionalAuthContext>;

const ICON_MAP: Record<ActiveView, React.ComponentType<{ className?: string }>> = {
  [VIEWS.EDITOR]: Code2,
  [VIEWS.NOTEBOOK]: BookOpen,
  [VIEWS.FEMEV]: ShieldCheck,
  [VIEWS.LEDGER]: FileCheck2,
  [VIEWS.SHOWCASE]: LayoutGrid,
  [VIEWS.SETTINGS]: Settings,
};

const WORKBENCH_TOOLS: readonly {
  readonly id: WorkbenchToolId;
  readonly label: string;
  readonly icon: React.ComponentType<{ className?: string }>;
  readonly tier: 'core' | 'lab';
}[] = [
  { id: 'dock-explorer', label: 'File Explorer', icon: Layers, tier: 'core' },
  { id: 'projects', label: 'Progetti', icon: FolderOpen, tier: 'core' },
  { id: 'new-project', label: 'Nuovo Progetto', icon: FolderPlus, tier: 'core' },
  { id: 'discovery', label: 'Discovery Hub', icon: Compass, tier: 'lab' },
  { id: 'autocorrect', label: 'Auto-Correct L1-L5', icon: Wrench, tier: 'lab' },
  { id: 'proof', label: 'Proof Automation', icon: Sparkles, tier: 'lab' },
  { id: 'femev-drawer', label: 'FEMEV Drawer', icon: FlaskConical, tier: 'lab' },
  { id: 'blueprint-modal', label: 'Blueprint DAG', icon: Network, tier: 'lab' },
  { id: 'dock-chat', label: 'AI Chat Studio', icon: MessageSquare, tier: 'core' },
  { id: 'dock-lspec', label: 'LSpec & CI', icon: Terminal, tier: 'lab' },
  { id: 'dock-pipeline', label: 'Pyodide Pipeline', icon: Cpu, tier: 'lab' },
  { id: 'dock-archon', label: 'Archon Monitor', icon: ShieldCheck, tier: 'lab' },
  { id: 'diff', label: 'Diff Viewer', icon: GitCompare, tier: 'core' },
  { id: 'storage', label: 'GitHub & Storage', icon: HardDrive, tier: 'core' },
  { id: 'memory', label: '5-Tier Memory', icon: Database, tier: 'lab' },
  { id: 'secrets', label: 'Token Secrets', icon: KeyRound, tier: 'core' },
  { id: 'mcp', label: 'MCP Tools', icon: Network, tier: 'lab' },
];

const ROLE_RANK: Readonly<Record<AppRole, number>> = {
  viewer: 0,
  collaborator: 1,
  verifier: 2,
  admin: 3,
};

export function NavigationSessionSection({
  auth,
  onClose,
  onOpenAuthModal,
  onOpenSettingsModal,
}: {
  readonly auth: NonNullable<OptionalAuth>;
  readonly onClose: () => void;
  readonly onOpenAuthModal?: () => void;
  readonly onOpenSettingsModal?: () => void;
}): React.JSX.Element {
  return (
    <section
      aria-label="Sessione e Controllo Ruolo"
      className="p-3 rounded-xl border border-slate-800 bg-slate-950/70 space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
            Sessione Browser
          </div>
          <div className="text-xs font-semibold text-white truncate flex items-center gap-1.5 mt-0.5">
            <UserCheck className="w-3.5 h-3.5 text-blue-400 shrink-0" />
            <span>
              {auth.authenticated
                ? `${auth.user?.username ?? 'session'} (${(auth.activeRole ?? 'viewer').toUpperCase()})`
                : 'Non autenticato'}
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            onClose();
            onOpenAuthModal?.();
          }}
          className="min-h-[36px] px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-medium shrink-0 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
        >
          {auth.authenticated ? 'Account / Vault' : 'Accedi'}
        </button>
      </div>

      {auth.authenticated && (
        <div className="space-y-1">
          <div className="text-[10px] font-mono text-slate-400">Cambio Ruolo Attivo</div>
          <div className="grid grid-cols-4 gap-1">
            {ROLE_LIST.map((r) => {
              const baseRank = ROLE_RANK[auth.baseRole ?? 'viewer'];
              const canUse = ROLE_RANK[r] <= baseRank;
              const isCurrent = auth.activeRole === r;
              return (
                <button
                  key={r}
                  type="button"
                  disabled={!canUse || isCurrent || auth.loading}
                  onClick={() => void auth.switchRole(r)}
                  className={`px-1.5 py-1 rounded text-[10px] font-mono uppercase border transition-colors focus:outline-hidden focus:ring-2 focus:ring-blue-500 ${
                    isCurrent
                      ? 'bg-blue-600/20 border-blue-500 text-blue-300 font-semibold'
                      : canUse
                      ? 'bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-800'
                      : 'bg-slate-950 border-slate-800/60 text-slate-600 opacity-50 cursor-not-allowed'
                  }`}
                >
                  {r.slice(0, 5)}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {onOpenSettingsModal && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onOpenSettingsModal();
          }}
          className="w-full min-h-[36px] px-2.5 py-1.5 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-xs text-slate-200 flex items-center justify-between focus:outline-hidden focus:ring-2 focus:ring-blue-500"
        >
          <span className="flex items-center gap-1.5">
            <Settings className="w-3.5 h-3.5 text-slate-400" />
            <span>Configurazione Avanzata Studio</span>
          </span>
          <kbd className="text-[10px] font-mono text-slate-400">Ctrl+,</kbd>
        </button>
      )}
    </section>
  );
}

export function NavigationModeSection({
  workspaceMode,
  onChangeWorkspaceMode,
}: {
  readonly workspaceMode: 'core' | 'lab';
  readonly onChangeWorkspaceMode: (mode: 'core' | 'lab') => void;
}): React.JSX.Element {
  return (
    <section
      aria-label="Modalita spazio di lavoro"
      className="p-2.5 rounded-xl border border-slate-800 bg-slate-950/70 space-y-2"
    >
      <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
        Focus Spazio di Lavoro
      </div>
      <div
        role="group"
        aria-label="Modalita spazio di lavoro drawer"
        className="grid grid-cols-2 gap-1.5"
      >
        <button
          type="button"
          aria-pressed={workspaceMode === 'core'}
          onClick={() => onChangeWorkspaceMode('core')}
          className={`min-h-[38px] px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors focus:outline-hidden focus:ring-2 focus:ring-blue-500 ${
            workspaceMode === 'core'
              ? 'bg-blue-600/20 border-blue-500 text-blue-300'
              : 'bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-800'
          }`}
        >
          Core
        </button>
        <button
          type="button"
          aria-pressed={workspaceMode === 'lab'}
          onClick={() => onChangeWorkspaceMode('lab')}
          className={`min-h-[38px] px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors focus:outline-hidden focus:ring-2 focus:ring-blue-500 ${
            workspaceMode === 'lab'
              ? 'bg-blue-600/20 border-blue-500 text-blue-300'
              : 'bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-800'
          }`}
        >
          Laboratorio avanzato
        </button>
      </div>
    </section>
  );
}

export function NavigationSectionsList({
  activeView,
  workspaceMode,
  onSelectView,
  onClose,
}: {
  readonly activeView: ActiveView;
  readonly workspaceMode: 'core' | 'lab';
  readonly onSelectView: (view: ActiveView) => void;
  readonly onClose: () => void;
}): React.JSX.Element {
  return (
    <div className="space-y-1.5">
      {NAVIGATION_SECTIONS.filter(
        (section) => workspaceMode === 'lab' || section.tier === 'core',
      ).map((section) => {
        const Icon = ICON_MAP[section.id];
        const isSelected = activeView === section.id;

        return (
          <button
            key={section.id}
            type="button"
            onClick={() => {
              onSelectView(section.id);
              onClose();
            }}
            className={`w-full min-h-[52px] px-3.5 py-3 rounded-xl flex items-center gap-3.5 text-left transition-all active:scale-[0.99] touch-manipulation border focus:outline-hidden focus:ring-2 focus:ring-blue-500 ${
              isSelected
                ? 'bg-blue-600/15 border-blue-500/50 text-white shadow-xs'
                : 'bg-slate-900/40 border-transparent hover:bg-slate-800/60 hover:border-slate-700/60 text-slate-300'
            }`}
            role="menuitem"
            aria-current={isSelected ? 'page' : undefined}
          >
            <div
              className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 border ${
                isSelected
                  ? 'bg-blue-500 text-white border-blue-400'
                  : 'bg-slate-800 text-slate-400 border-slate-700/80'
              }`}
            >
              <Icon className="w-4 h-4" />
            </div>

            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`text-sm font-semibold truncate ${
                    isSelected ? 'text-blue-300' : 'text-slate-100'
                  }`}
                >
                  {section.label}
                </span>
                {section.shortcut && (
                  <kbd className="hidden sm:inline-block px-1.5 py-0.5 text-[10px] font-mono text-slate-400 bg-slate-800 rounded border border-slate-700">
                    {section.shortcut}
                  </kbd>
                )}
              </div>
              <p className="text-[11px] text-slate-400 truncate mt-0.5 leading-tight">
                {section.description}
              </p>
            </div>

            <ChevronRight
              className={`w-4 h-4 shrink-0 transition-transform ${
                isSelected ? 'text-blue-400 translate-x-0.5' : 'text-slate-600'
              }`}
            />
          </button>
        );
      })}
    </div>
  );
}

export function NavigationWorkbenchTools({
  workspaceMode,
  onOpenTool,
  onClose,
}: {
  readonly workspaceMode: 'core' | 'lab';
  readonly onOpenTool: (toolId: WorkbenchToolId) => void;
  readonly onClose: () => void;
}): React.JSX.Element {
  return (
    <section
      aria-label="Strumenti Workbench"
      className="pt-2 border-t border-slate-800 space-y-2"
    >
      <div className="px-1 text-[10px] font-mono uppercase tracking-wider text-slate-400">
        Strumenti & Pannelli Collegati
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        {WORKBENCH_TOOLS.filter((tool) => workspaceMode === 'lab' || tool.tier === 'core').map(
          (tool) => {
            const ToolIcon = tool.icon;
            return (
              <button
                key={tool.id}
                type="button"
                onClick={() => {
                  onOpenTool(tool.id);
                  onClose();
                }}
                className="min-h-[44px] px-2.5 py-2 rounded-lg bg-slate-950/60 hover:bg-slate-800/80 border border-slate-800 hover:border-slate-700 text-left flex items-center gap-2 text-xs text-slate-300 hover:text-white transition-colors touch-manipulation focus:outline-hidden focus:ring-2 focus:ring-blue-500"
              >
                <ToolIcon className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                <span className="truncate text-[11px] font-medium">{tool.label}</span>
              </button>
            );
          },
        )}
      </div>
    </section>
  );
}
