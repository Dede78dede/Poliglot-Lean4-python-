import React from 'react';
import { Compass, Terminal, Layers } from 'lucide-react';
import type { AuxiliaryTab } from '../../types/workspace';

export interface AuxiliaryTabBarProps {
  readonly isLean: boolean;
  readonly activeTab: AuxiliaryTab;
  readonly hasPipeline: boolean;
  readonly onSelectTab: (tab: AuxiliaryTab) => void;
  readonly variant: 'desktop' | 'mobile';
}

export function AuxiliaryTabBar({
  isLean,
  activeTab,
  hasPipeline,
  onSelectTab,
  variant,
}: AuxiliaryTabBarProps): React.JSX.Element {
  const isOutputActive = activeTab === 'output' || (!isLean && activeTab === 'infoview');
  const containerClass =
    variant === 'desktop'
      ? 'flex items-center gap-1 px-3 py-1.5 bg-[#090d15] border-b border-neutral-800 text-xs shrink-0'
      : 'flex items-center gap-2 px-3 py-1.5 bg-[#0d131f] border-b border-neutral-800 text-xs';
  const activeShadow = variant === 'desktop' ? 'bg-blue-600 text-white shadow-xs' : 'bg-blue-600 text-white';

  return (
    <div className={containerClass}>
      {isLean && (
        <button
          type="button"
          onClick={() => onSelectTab('infoview')}
          className={`flex items-center gap-1.5 px-3 py-1 rounded text-xs font-medium transition-colors ${
            activeTab === 'infoview' ? activeShadow : 'text-slate-400 hover:text-slate-200 bg-neutral-900'
          }`}
        >
          <Compass className="w-3.5 h-3.5" />
          <span>Infoview</span>
        </button>
      )}

      <button
        type="button"
        onClick={() => onSelectTab('output')}
        className={`flex items-center gap-1.5 px-3 py-1 rounded text-xs font-medium transition-colors ${
          isOutputActive ? activeShadow : 'text-slate-400 hover:text-slate-200 bg-neutral-900'
        }`}
      >
        <Terminal className="w-3.5 h-3.5" />
        <span>Output Console</span>
      </button>

      {hasPipeline && (
        <button
          type="button"
          onClick={() => onSelectTab('pipeline')}
          className={`flex items-center gap-1.5 px-3 py-1 rounded text-xs font-medium transition-colors ${
            activeTab === 'pipeline' ? activeShadow : 'text-slate-400 hover:text-slate-200 bg-neutral-900'
          }`}
        >
          <Layers className={variant === 'desktop' ? 'w-3.5 h-3.5 text-blue-400' : 'w-3.5 h-3.5'} />
          <span>Pipeline</span>
        </button>
      )}
    </div>
  );
}
