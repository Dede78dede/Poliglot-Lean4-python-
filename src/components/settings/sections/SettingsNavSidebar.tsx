import React from 'react';
import { Download, Upload } from 'lucide-react';
import type { SettingsCategory } from '../../../services/settings/settings-types';

export interface SettingsCategoryItem {
  readonly id: SettingsCategory;
  readonly label: string;
  readonly icon: React.ComponentType<{ className?: string }>;
}

export interface SettingsNavSidebarProps {
  readonly categories: readonly SettingsCategoryItem[];
  readonly activeCategory: SettingsCategory;
  readonly importSuccess: boolean;
  readonly importError: string | null;
  readonly onSelectCategory: (id: SettingsCategory) => void;
  readonly onExport: () => void;
  readonly onImportFile: (e: React.ChangeEvent<HTMLInputElement>) => void;
}

export function SettingsNavSidebar({
  categories,
  activeCategory,
  importSuccess,
  importError,
  onSelectCategory,
  onExport,
  onImportFile,
}: SettingsNavSidebarProps): React.JSX.Element {
  return (
    <nav
      aria-label="Settings Categories"
      className="w-56 bg-[#06090e] border-r border-neutral-800 p-2 overflow-y-auto space-y-0.5 shrink-0"
    >
      {categories.map((cat) => {
        const Icon = cat.icon;
        const isActive = activeCategory === cat.id;
        return (
          <button
            key={cat.id}
            type="button"
            onClick={() => onSelectCategory(cat.id)}
            className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-left transition-colors ${
              isActive
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:bg-neutral-800/60 hover:text-slate-200'
            }`}
          >
            <Icon className="w-4 h-4 shrink-0" />
            <span>{cat.label}</span>
          </button>
        );
      })}

      <div className="pt-4 mt-4 border-t border-neutral-800 px-2 space-y-2">
        <button
          type="button"
          onClick={onExport}
          className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-slate-300 text-[11px] transition-colors"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Export JSON</span>
        </button>

        <label className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-slate-300 text-[11px] cursor-pointer transition-colors">
          <Upload className="w-3.5 h-3.5" />
          <span>Import JSON</span>
          <input type="file" accept=".json,application/json" onChange={onImportFile} className="sr-only" />
        </label>

        {importSuccess && (
          <div className="text-[10px] text-emerald-400 text-center font-mono">✓ Settings imported</div>
        )}
        {importError && (
          <div className="text-[10px] text-rose-400 text-center break-words">{importError}</div>
        )}
      </div>
    </nav>
  );
}
