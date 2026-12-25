import { useEffect } from 'react';

export interface ShortcutHandlers {
  readonly onRunCode?: () => void;
  readonly onOpenGallery?: () => void;
  readonly onEscape?: () => void;
  readonly onToggleExplorer?: () => void;
  readonly onCloseTab?: () => void;
  readonly onTogglePipeline?: () => void;
  readonly onToggleZenMode?: () => void;
  readonly onSplitEditor?: () => void;
  readonly onReopenTab?: () => void;
  readonly onOpenSettings?: () => void;
  readonly onNewProject?: () => void;
}

interface ShortcutBinding {
  readonly keys: readonly string[];
  readonly code?: string;
  readonly shift?: boolean;
  readonly notShift?: boolean;
  readonly alt?: boolean;
  readonly handlerKey: keyof ShortcutHandlers;
  readonly onlyIfHandled?: boolean;
}

const SHORTCUT_BINDINGS: readonly ShortcutBinding[] = [
  { keys: [','], handlerKey: 'onOpenSettings' },
  { keys: ['n'], shift: true, handlerKey: 'onNewProject' },
  { keys: ['enter'], handlerKey: 'onRunCode' },
  { keys: ['k'], handlerKey: 'onOpenGallery' },
  { keys: ['b'], handlerKey: 'onToggleExplorer' },
  { keys: ['w'], notShift: true, handlerKey: 'onCloseTab', onlyIfHandled: true },
  { keys: ['p'], shift: true, handlerKey: 'onTogglePipeline' },
  { keys: ['\\'], code: 'Backslash', handlerKey: 'onSplitEditor' },
  { keys: ['t'], shift: true, handlerKey: 'onReopenTab' },
  { keys: ['x'], alt: true, handlerKey: 'onToggleZenMode' },
];

function matchesBinding(e: KeyboardEvent, binding: ShortcutBinding): boolean {
  if (binding.shift && !e.shiftKey) return false;
  if (binding.notShift && e.shiftKey) return false;
  if (binding.alt && !e.altKey) return false;
  const lowerKey = e.key.toLowerCase();
  if (binding.keys.includes(lowerKey)) return true;
  return binding.code !== undefined && e.code === binding.code;
}

function dispatchShortcut(e: KeyboardEvent, handlers: ShortcutHandlers): void {
  if (e.metaKey || e.ctrlKey) {
    for (const binding of SHORTCUT_BINDINGS) {
      if (!matchesBinding(e, binding)) continue;
      const handler = handlers[binding.handlerKey];
      if (binding.onlyIfHandled && !handler) continue;
      e.preventDefault();
      handler?.();
      return;
    }
  }

  if (e.key === 'Escape') {
    handlers.onEscape?.();
  }
}

export function useKeyboardShortcuts({
  onRunCode,
  onOpenGallery,
  onEscape,
  onToggleExplorer,
  onCloseTab,
  onTogglePipeline,
  onToggleZenMode,
  onSplitEditor,
  onReopenTab,
  onOpenSettings,
  onNewProject,
}: ShortcutHandlers): void {
  useEffect(() => {
    const handlers: ShortcutHandlers = {
      ...(onRunCode ? { onRunCode } : {}),
      ...(onOpenGallery ? { onOpenGallery } : {}),
      ...(onEscape ? { onEscape } : {}),
      ...(onToggleExplorer ? { onToggleExplorer } : {}),
      ...(onCloseTab ? { onCloseTab } : {}),
      ...(onTogglePipeline ? { onTogglePipeline } : {}),
      ...(onToggleZenMode ? { onToggleZenMode } : {}),
      ...(onSplitEditor ? { onSplitEditor } : {}),
      ...(onReopenTab ? { onReopenTab } : {}),
      ...(onOpenSettings ? { onOpenSettings } : {}),
      ...(onNewProject ? { onNewProject } : {}),
    };
    const handleKeyDown = (e: KeyboardEvent) => dispatchShortcut(e, handlers);
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    onRunCode,
    onOpenGallery,
    onEscape,
    onToggleExplorer,
    onCloseTab,
    onTogglePipeline,
    onToggleZenMode,
    onSplitEditor,
    onReopenTab,
    onOpenSettings,
    onNewProject,
  ]);
}
