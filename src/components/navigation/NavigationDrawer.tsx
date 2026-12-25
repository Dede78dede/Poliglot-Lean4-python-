/**
 * Navigation Drawer Component (Phase 14.1+)
 *
 * Provides top-left responsive view switcher, live browser session/role
 * controls (RBAC switcher + Vault login + Studio Settings), and unified
 * launcher for all workbench drawers and panels.
 * Enforces >=44px touch targets and full keyboard accessibility.
 */

import React, { useEffect, useRef } from 'react';
import { type ActiveView, KEYBOARD_SHORTCUTS } from '../../constants/navigation';
import { X, Sparkles } from 'lucide-react';
import { useOptionalAuthContext } from '../../context/AuthContext';
import {
  NavigationModeSection,
  NavigationSectionsList,
  NavigationSessionSection,
  NavigationWorkbenchTools,
} from './NavigationDrawerParts';

export type WorkbenchToolId =
  | 'projects'
  | 'autocorrect'
  | 'proof'
  | 'femev-drawer'
  | 'blueprint-modal'
  | 'discovery'
  | 'new-project'
  | 'storage'
  | 'memory'
  | 'secrets'
  | 'mcp'
  | 'diff'
  | 'dock-explorer'
  | 'dock-lspec'
  | 'dock-chat'
  | 'dock-pipeline'
  | 'dock-archon'
  | 'dock-blueprint';

interface NavigationDrawerProps {
  readonly isOpen: boolean;
  readonly activeView: ActiveView;
  readonly onSelectView: (view: ActiveView) => void;
  readonly onClose: () => void;
  readonly onOpenAuthModal?: () => void;
  readonly onOpenSettingsModal?: () => void;
  readonly onOpenTool?: (toolId: WorkbenchToolId) => void;
  readonly workspaceMode?: 'core' | 'lab';
  readonly onChangeWorkspaceMode?: (mode: 'core' | 'lab') => void;
}

export function NavigationDrawer({
  isOpen,
  activeView,
  onSelectView,
  onClose,
  onOpenAuthModal,
  onOpenSettingsModal,
  onOpenTool,
  workspaceMode = 'lab',
  onChangeWorkspaceMode,
}: NavigationDrawerProps): React.JSX.Element | null {
  const drawerRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const auth = useOptionalAuthContext();

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === KEYBOARD_SHORTCUTS.ESCAPE) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (isOpen) {
      closeButtonRef.current?.focus();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <div role="presentation" className="fixed inset-0 z-50 flex">
      <div
        className="fixed inset-0 bg-slate-950/80 backdrop-blur-xs transition-opacity duration-200"
        onClick={onClose}
        aria-hidden="true"
      />

      <div
        id="navigation-drawer"
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="navigation-drawer-heading"
        className="relative z-10 w-full max-w-xs sm:max-w-sm h-full bg-slate-900 border-r border-slate-800 shadow-2xl flex flex-col overflow-hidden text-slate-100"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800 shrink-0 bg-slate-900/95">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-blue-600/20 border border-blue-500/40 flex items-center justify-center text-blue-400">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h2
                id="navigation-drawer-heading"
                className="text-sm font-bold tracking-tight text-white whitespace-nowrap"
              >
                POLYGLOT STUDIO
              </h2>
              <p className="text-[11px] text-slate-400">Navigazione Spazi di Lavoro</p>
            </div>
          </div>

          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800/80 active:scale-95 transition-all focus:outline-hidden focus:ring-2 focus:ring-blue-500 touch-manipulation"
            aria-label="Chiudi menu navigazione"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav
          aria-label="Sezioni del programma"
          className="flex-1 overflow-y-auto p-3 space-y-4 touch-pan-y"
        >
          {auth && (
            <NavigationSessionSection
              auth={auth}
              onClose={onClose}
              onOpenAuthModal={onOpenAuthModal}
              onOpenSettingsModal={onOpenSettingsModal}
            />
          )}

          {onChangeWorkspaceMode && (
            <NavigationModeSection
              workspaceMode={workspaceMode}
              onChangeWorkspaceMode={onChangeWorkspaceMode}
            />
          )}

          <NavigationSectionsList
            activeView={activeView}
            workspaceMode={workspaceMode}
            onSelectView={onSelectView}
            onClose={onClose}
          />

          {onOpenTool && (
            <NavigationWorkbenchTools
              workspaceMode={workspaceMode}
              onOpenTool={onOpenTool}
              onClose={onClose}
            />
          )}
        </nav>

        <div className="p-4 border-t border-slate-800 bg-slate-950/60 shrink-0 text-xs text-slate-400 space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-slate-500">Kernel Runtime</span>
            <span className="font-mono text-emerald-400">Lean 4 · Tier-5</span>
          </div>
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-slate-500">Touch Optimization</span>
            <span className="font-mono text-slate-300">Android / iOS ≥44px</span>
          </div>
        </div>
      </div>
    </div>
  );
}
