import React from 'react';
import { Button } from '../../shared/ui/button';
import { Badge } from '../../shared/ui/badge';
import {
  LANGUAGES,
  EXECUTION_STATUS,
  KEYBOARD_SHORTCUTS,
  NAVIGATION_SECTIONS,
  type ActiveView,
  type SupportedLanguage,
} from '../../constants/navigation';
import type { AuthContextValue } from '../../context/AuthContext';
import type { ExecutionState } from '../../types/execution';
import Menu from 'lucide-react/dist/esm/icons/menu';
import Search from 'lucide-react/dist/esm/icons/search';
import SettingsIcon from 'lucide-react/dist/esm/icons/settings';
import UserCheck from 'lucide-react/dist/esm/icons/user-check';

export interface StudioHeaderBarProps {
  readonly isDrawerOpen: boolean;
  readonly workspaceMode: 'core' | 'lab';
  readonly activeView: ActiveView;
  readonly currentLanguage: SupportedLanguage;
  readonly executionState: ExecutionState;
  readonly auth: AuthContextValue;
  readonly onOpenDrawer: () => void;
  readonly onNavigateView: (view: ActiveView) => void;
  readonly onOpenSettings: () => void;
  readonly onOpenCommandPalette: () => void;
  readonly onExecute: () => void;
}

export function StudioHeaderBar({
  isDrawerOpen,
  workspaceMode,
  activeView,
  currentLanguage,
  executionState,
  auth,
  onOpenDrawer,
  onNavigateView,
  onOpenSettings,
  onOpenCommandPalette,
  onExecute,
}: StudioHeaderBarProps): React.JSX.Element {
  const isRunning = executionState.kind === EXECUTION_STATUS.RUNNING;
  const authLabel = auth.authenticated
    ? `${auth.user?.username ?? 'session'} · ${(auth.activeRole ?? 'viewer').toUpperCase()}`
    : 'Accedi';

  return (
    <header className="flex items-center justify-between gap-4 sm:gap-8 px-3 sm:px-6 py-2 border-b border-slate-800 bg-slate-900/90 shrink-0 min-h-[52px]">
      <div className="flex items-center gap-2 sm:gap-3 shrink-0">
        <button
          type="button"
          onClick={onOpenDrawer}
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-slate-800/80 active:scale-95 transition-all focus:outline-hidden focus:ring-2 focus:ring-blue-500 touch-manipulation"
          aria-label="Apri menu navigazione"
          aria-expanded={isDrawerOpen}
          aria-controls="navigation-drawer"
          title={`Menu Navigazione (${KEYBOARD_SHORTCUTS.MENU_TOGGLE})`}
        >
          <Menu className="w-5 h-5" />
        </button>

        <span className="text-xs sm:text-sm font-bold tracking-tight text-white whitespace-nowrap shrink-0">
          POLYGLOT CODE STUDIO
        </span>
        <Badge variant="verified" unboxed className="hidden xl:inline-flex whitespace-nowrap shrink-0">
          · Lean 4 / Python 3.14
        </Badge>
      </div>

      <nav
        aria-label="Studio Navigation"
        className="hidden md:flex items-center gap-5 text-xs font-medium text-slate-400"
      >
        {NAVIGATION_SECTIONS.filter((sec) => workspaceMode === 'lab' || sec.tier === 'core').map(
          (sec) => (
            <button
              key={sec.id}
              type="button"
              onClick={() => onNavigateView(sec.id)}
              className={`min-h-[40px] px-2 py-1.5 rounded hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 touch-manipulation ${
                activeView === sec.id ? 'text-blue-400 font-semibold border-b-2 border-blue-400' : ''
              }`}
              aria-current={activeView === sec.id ? 'page' : undefined}
            >
              {sec.label}
            </button>
          ),
        )}
      </nav>

      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={() => auth.openAuthModal()}
          className="min-h-[44px] px-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-xs text-slate-200 flex items-center gap-1.5 whitespace-nowrap shrink-0 touch-manipulation focus:outline-hidden focus:ring-2 focus:ring-blue-500"
          aria-label="Sessione Utente e Ruolo"
          title="Gestisci Login e Ruolo"
        >
          <UserCheck className="w-3.5 h-3.5 text-blue-400 shrink-0" />
          <span className="hidden lg:inline font-mono">{authLabel}</span>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-slate-300 hover:text-white touch-manipulation focus:outline-hidden focus:ring-2 focus:ring-blue-500 shrink-0"
          aria-label="Apri Impostazioni Avanzate"
          title="Impostazioni Studio (Ctrl+,)"
        >
          <SettingsIcon className="w-4 h-4" />
        </button>

        <Button
          variant="secondary"
          size="sm"
          onClick={onOpenCommandPalette}
          className="min-h-[44px] px-3 text-xs text-slate-400 flex items-center gap-1.5 touch-manipulation whitespace-nowrap shrink-0"
          aria-label="Open Command Palette"
        >
          <Search className="w-4 h-4" />
          <span className="hidden xl:inline">Commands</span>
          <kbd className="hidden xl:inline-block px-1 text-[10px] bg-slate-800 rounded border border-slate-700">
            {KEYBOARD_SHORTCUTS.COMMANDS}
          </kbd>
        </Button>

        <Button
          variant="primary"
          size="sm"
          onClick={onExecute}
          disabled={isRunning}
          className="min-h-[44px] px-3.5 text-xs font-medium touch-manipulation whitespace-nowrap shrink-0"
          aria-label={currentLanguage === LANGUAGES.PYTHON ? 'Run Python' : 'Verify Proof'}
        >
          {isRunning
            ? 'Running...'
            : currentLanguage === LANGUAGES.PYTHON
            ? 'Run Python (Ctrl+Enter)'
            : 'Verify Proof (Ctrl+Enter)'}
        </Button>
      </div>
    </header>
  );
}
