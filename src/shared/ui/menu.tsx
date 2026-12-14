import React, { useState, useRef, useEffect } from 'react';
import { cn } from '../lib/cn';

export interface MenuItemData {
  readonly id: string;
  readonly label: string;
  readonly onAction?: () => void;
  readonly disabled?: boolean;
  readonly destructive?: boolean;
  readonly shortcut?: string;
}

export interface MenuProps {
  readonly trigger: React.ReactNode;
  readonly items: readonly MenuItemData[];
  readonly onAction?: (key: string) => void;
  readonly ariaLabel?: string;
  readonly className?: string;
}

export function Menu({
  trigger,
  items,
  onAction,
  ariaLabel = 'Menu options',
  className,
}: MenuProps): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = triggerRef.current;
    if (!el) return;
    const handleClick = () => setIsOpen((prev) => !prev);
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setIsOpen(true);
      }
    };
    el.addEventListener('click', handleClick);
    el.addEventListener('keydown', handleKeyDown);
    return () => {
      el.removeEventListener('click', handleClick);
      el.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutsideClick = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isOpen]);

  return (
    <div ref={containerRef} className="relative inline-block">
      <div ref={triggerRef} className="inline-flex">
        {trigger}
      </div>

      {isOpen && (
        <div
          role="menu"
          aria-label={ariaLabel}
          className={cn(
            'absolute left-0 mt-1 min-w-[180px] rounded-md border border-slate-700 bg-slate-900 p-1 shadow-lg text-slate-100 z-50 outline-hidden flex flex-col gap-0.5',
            className
          )}
        >
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onClick={(e) => {
                e.stopPropagation();
                if (item.disabled) return;
                item.onAction?.();
                onAction?.(item.id);
                setIsOpen(false);
              }}
              className={cn(
                'flex items-center justify-between px-2.5 py-1.5 text-xs rounded transition-colors cursor-pointer outline-hidden select-none text-left focus-visible:ring-2 focus-visible:ring-blue-500',
                item.destructive
                  ? 'text-rose-400 hover:bg-rose-600 hover:text-white'
                  : 'text-slate-300 hover:bg-blue-600 hover:text-white',
                item.disabled && 'opacity-40 cursor-not-allowed'
              )}
            >
              <span>{item.label}</span>
              {item.shortcut && (
                <span className="text-[10px] text-slate-400 font-mono tracking-wider ml-3">
                  {item.shortcut}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
