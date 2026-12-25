import React, { useState, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { commandRegistry } from '../../services/navigation/command-registry';
import { keybindingResolver } from '../../services/navigation/keybinding-resolver';
import { contextKeyService } from '../../services/navigation/context-key-service';
import type { CommandRegistration, CommandCategory } from '../../types/navigation';
import { COMMAND_CATEGORIES } from '../../types/navigation';
import Search from 'lucide-react/dist/esm/icons/search';
import CornerDownLeft from 'lucide-react/dist/esm/icons/corner-down-left';
import Sparkles from 'lucide-react/dist/esm/icons/sparkles';
import Clock from 'lucide-react/dist/esm/icons/clock';

export interface CommandPaletteProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
}

const RECENT_COMMANDS_KEY = 'polyglot_recent_commands';

interface RenderedEntry {
  readonly key: string;
  readonly cmd: CommandRegistration;
}

export function CommandPalette({ isOpen, onClose }: CommandPaletteProps): React.JSX.Element | null {
  const [search, setSearch] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [recentIds, setRecentIds] = useState<string[]>(() => {
    try {
      const stored = localStorage.getItem(RECENT_COMMANDS_KEY);
      return stored ? JSON.parse(stored) : [];
    } catch {
      return [];
    }
  });

  const inputRef = useRef<HTMLInputElement>(null);
  const [prevOpen, setPrevOpen] = useState(isOpen);
  if (isOpen !== prevOpen) {
    setPrevOpen(isOpen);
    if (isOpen) {
      setSearch('');
      setSelectedIndex(0);
    }
  }

  const contextSnapshot = useSyncExternalStore(
    contextKeyService.subscribe,
    contextKeyService.getSnapshot,
    contextKeyService.getSnapshot
  );

  useEffect(() => {
    contextKeyService.setKey('commandPaletteOpen', isOpen);
    if (isOpen) {
      inputRef.current?.focus();
    }
  }, [isOpen]);

  const visibleCommands = useMemo(() => {
    return commandRegistry
      .getAllCommands()
      .filter((cmd) => commandRegistry.isCommandVisible(cmd.id, contextSnapshot));
  }, [contextSnapshot]);

  const normalizedQuery = search.trim().toLowerCase();

  const filteredCommands = useMemo(() => {
    if (!normalizedQuery) return visibleCommands;
    return visibleCommands.filter((cmd) => {
      const haystack = `${cmd.category}: ${cmd.title} ${cmd.description || ''}`.toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  }, [normalizedQuery, visibleCommands]);

  const groupedCommands = useMemo(() => {
    const map = new Map<CommandCategory, CommandRegistration[]>();
    for (const cat of COMMAND_CATEGORIES) {
      map.set(cat, []);
    }
    for (const cmd of filteredCommands) {
      map.get(cmd.category)?.push(cmd);
    }
    return map;
  }, [filteredCommands]);

  const recentCommands = useMemo(() => {
    if (normalizedQuery) return [];
    return recentIds
      .map((id) => visibleCommands.find((c) => c.id === id))
      .filter((c): c is CommandRegistration => Boolean(c))
      .slice(0, 5);
  }, [normalizedQuery, recentIds, visibleCommands]);

  const flatEntries = useMemo<RenderedEntry[]>(() => {
    const entries: RenderedEntry[] = [];
    for (const cmd of recentCommands) {
      entries.push({ key: `recent-${cmd.id}`, cmd });
    }
    for (const category of COMMAND_CATEGORIES) {
      for (const cmd of groupedCommands.get(category) ?? []) {
        entries.push({ key: cmd.id, cmd });
      }
    }
    return entries;
  }, [groupedCommands, recentCommands]);

  const clampedIndex = flatEntries.length > 0 ? Math.min(selectedIndex, flatEntries.length - 1) : -1;

  const handleSelect = (cmd: CommandRegistration): void => {
    const nextRecents = [cmd.id, ...recentIds.filter((id) => id !== cmd.id)].slice(0, 10);
    setRecentIds(nextRecents);
    try {
      localStorage.setItem(RECENT_COMMANDS_KEY, JSON.stringify(nextRecents));
    } catch {
      // ignore storage errors
    }

    onClose();
    setTimeout(() => {
      void commandRegistry.executeCommand(cmd.id);
    }, 10);
  };

  const handleKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (flatEntries.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % flatEntries.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev - 1 + flatEntries.length) % flatEntries.length);
    } else if (e.key === 'Enter' && clampedIndex >= 0) {
      e.preventDefault();
      const entry = flatEntries[clampedIndex];
      if (entry) handleSelect(entry.cmd);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    const onEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onEscape);
    return () => document.removeEventListener('keydown', onEscape);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  let renderOffset = 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] bg-black/60 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
      role="presentation"
    >
      <div
        className="w-full max-w-2xl bg-[#0B0F17] border border-[#1E293B] shadow-2xl overflow-hidden flex flex-col max-h-[70vh]"
        role="dialog"
        aria-modal="true"
        aria-label="Command Palette"
      >
        {/* Header & Search Input */}
        <div className="flex items-center px-3.5 border-b border-[#1E293B] bg-[#111827]">
          <Search className="w-4 h-4 text-slate-400 mr-2 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-listbox"
            aria-activedescendant={
              clampedIndex >= 0 && flatEntries[clampedIndex] !== undefined
                ? `cmd-opt-${flatEntries[clampedIndex].key}`
                : undefined
            }
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder="Type a command or search actions..."
            className="w-full py-3 bg-transparent text-[13px] text-slate-100 placeholder:text-slate-500 font-sans outline-none"
            aria-label="Search workbench commands"
          />
          <kbd className="hidden sm:inline-block font-mono text-[10px] text-slate-400 border border-[#1E293B] bg-[#0B0F17] px-1.5 py-0.5">
            ESC
          </kbd>
        </div>

        {/* Results List */}
        <div
          id="command-palette-listbox"
          role="listbox"
          aria-label="Available workbench commands"
          className="overflow-y-auto p-1.5 scrollbar-thin scrollbar-thumb-[#1E293B] flex-1 max-h-[50vh]"
          aria-live="polite"
        >
          {flatEntries.length === 0 && (
            <div className="py-8 text-center text-xs text-slate-500">
              No matching commands found.
            </div>
          )}

          {recentCommands.length > 0 && (
            <div role="group" aria-label="Recent Commands">
              <div className="flex items-center gap-1.5 px-2 py-1 text-[10px] font-mono uppercase text-slate-400 tracking-wider">
                <Clock className="w-3 h-3 text-[#06b6d4]" />
                <span>Recent Commands</span>
              </div>
              {recentCommands.map((cmd) => {
                const idx = renderOffset++;
                return (
                  <CommandItemRow
                    key={`recent-${cmd.id}`}
                    optionId={`cmd-opt-recent-${cmd.id}`}
                    cmd={cmd}
                    isSelected={idx === clampedIndex}
                    onHover={() => setSelectedIndex(idx)}
                    onSelect={() => handleSelect(cmd)}
                  />
                );
              })}
            </div>
          )}

          {COMMAND_CATEGORIES.map((category) => {
            const items = groupedCommands.get(category) || [];
            if (items.length === 0) return null;

            return (
              <div key={category} role="group" aria-label={category}>
                <div className="px-2 py-1 text-[10px] font-mono uppercase text-slate-400 tracking-wider">
                  {category}
                </div>
                {items.map((cmd) => {
                  const idx = renderOffset++;
                  return (
                    <CommandItemRow
                      key={cmd.id}
                      optionId={`cmd-opt-${cmd.id}`}
                      cmd={cmd}
                      isSelected={idx === clampedIndex}
                      onHover={() => setSelectedIndex(idx)}
                      onSelect={() => handleSelect(cmd)}
                    />
                  );
                })}
              </div>
            );
          })}
        </div>

        {/* Footer Bar */}
        <div className="flex items-center justify-between px-3 py-1.5 bg-[#0e141f] border-t border-[#1E293B] text-[11px] text-slate-500 font-mono">
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1">
              <kbd className="bg-[#1E293B] px-1 text-slate-400 text-[10px]">↑</kbd>
              <kbd className="bg-[#1E293B] px-1 text-slate-400 text-[10px]">↓</kbd>
              <span>Navigate</span>
            </span>
            <span className="flex items-center gap-1">
              <kbd className="bg-[#1E293B] px-1 text-slate-400 text-[10px]">↵</kbd>
              <span>Execute</span>
            </span>
          </div>
          <div className="flex items-center gap-1 text-[#06b6d4]">
            <Sparkles className="w-3 h-3" />
            <span>{visibleCommands.length} commands available</span>
          </div>
        </div>
      </div>
    </div>
  );
}

interface CommandItemRowProps {
  readonly optionId: string;
  readonly cmd: CommandRegistration;
  readonly isSelected: boolean;
  readonly onHover: () => void;
  readonly onSelect: () => void;
}

function CommandItemRow({
  optionId,
  cmd,
  isSelected,
  onHover,
  onSelect,
}: CommandItemRowProps): React.JSX.Element {
  const kb = keybindingResolver.getKeybindingForCommand(cmd.id) || cmd.keybinding;
  const formattedKb = kb ? keybindingResolver.formatKeybindingDisplay(kb) : undefined;

  return (
    <button
      id={optionId}
      type="button"
      role="option"
      aria-selected={isSelected}
      data-selected={isSelected ? 'true' : 'false'}
      onMouseEnter={onHover}
      onClick={onSelect}
      className="w-full text-left flex items-center justify-between px-2.5 py-2 min-h-[40px] text-xs text-slate-300 data-[selected=true]:bg-[#1E293B] data-[selected=true]:text-white cursor-pointer rounded-none group transition-colors"
    >
      <div className="flex items-center gap-2 overflow-hidden pr-2">
        <span className="text-slate-400 font-mono text-[11px] shrink-0">
          {cmd.category} &gt;
        </span>
        <span className="truncate font-medium text-slate-200 group-data-[selected=true]:text-white">
          {cmd.title}
        </span>
        {cmd.description && (
          <span className="hidden md:inline truncate text-[11px] text-slate-400">
            — {cmd.description}
          </span>
        )}
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {formattedKb && (
          <kbd className="font-mono text-[10px] bg-[#111827] border border-[#1E293B] text-slate-400 px-1.5 py-0.5 tracking-wider uppercase group-data-[selected=true]:border-slate-600 group-data-[selected=true]:text-slate-200">
            {formattedKb}
          </kbd>
        )}
        <CornerDownLeft className="w-3 h-3 text-slate-600 group-data-[selected=true]:text-[#06b6d4] opacity-0 group-data-[selected=true]:opacity-100" />
      </div>
    </button>
  );
}
