import React, { useState, useRef, useEffect, useId } from 'react';
import { cn } from '../lib/cn';

export interface TooltipProps {
  readonly content: React.ReactNode;
  readonly children: React.ReactElement;
  readonly delay?: number;
  readonly className?: string;
}

export function Tooltip({
  content,
  children,
  delay = 400,
  className,
}: TooltipProps): React.JSX.Element {
  const [visible, setVisible] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const spanRef = useRef<HTMLSpanElement>(null);
  const tooltipId = useId();

  useEffect(() => {
    const el = spanRef.current;
    if (!el) return;

    const show = () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (delay <= 0) {
        setVisible(true);
      } else {
        timerRef.current = setTimeout(() => setVisible(true), delay);
      }
    };

    const hide = () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      setVisible(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    };

    el.addEventListener('mouseover', show);
    el.addEventListener('mouseout', hide);
    el.addEventListener('focusin', show);
    el.addEventListener('focusout', hide);
    el.addEventListener('keydown', handleKeyDown);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      el.removeEventListener('mouseover', show);
      el.removeEventListener('mouseout', hide);
      el.removeEventListener('focusin', show);
      el.removeEventListener('focusout', hide);
      el.removeEventListener('keydown', handleKeyDown);
    };
  }, [delay]);

  return (
    <span
      ref={spanRef}
      className="relative inline-flex"
      aria-describedby={visible ? tooltipId : undefined}
    >
      {children}
      {visible && (
        <span
          id={tooltipId}
          role="tooltip"
          className={cn(
            'absolute left-1/2 -translate-x-1/2 bottom-full mb-1.5 whitespace-nowrap z-50 rounded bg-slate-800 px-2 py-1 text-[11px] text-slate-200 border border-slate-700 shadow-md pointer-events-none',
            className
          )}
        >
          {content}
        </span>
      )}
    </span>
  );
}
