'use client';

import { useEffect, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { cn } from '../../lib/cn';

interface DrawerProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  /** Right-side drawer width in tailwind units (default w-[420px]). */
  width?: string;
  children: ReactNode;
  footer?: ReactNode;
}

/**
 * Right-side slide-in panel. Click-outside + Esc to close. Used by the flow
 * builder's step inspector. Renders nothing when closed so children unmount
 * — keep this in mind for state stored inside.
 */
export function Drawer({
  open,
  onClose,
  title,
  subtitle,
  width = 'w-[460px]',
  children,
  footer,
}: DrawerProps) {
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-slate-950/30 backdrop-blur-[1px] animate-in fade-in-0"
      onClick={onClose}
      role="presentation"
    >
      <aside
        className={cn(
          'flex h-full flex-col border-l border-border bg-card shadow-float',
          'animate-in slide-in-from-right-4 fade-in-0 duration-200',
          width,
        )}
        onClick={(e) => {
          e.stopPropagation();
        }}
        role="dialog"
        aria-modal="true"
      >
        <header className="flex items-start justify-between border-b border-border px-5 py-4">
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold text-foreground">{title}</div>
            {subtitle ? (
              <div className="mt-0.5 truncate text-xs text-muted-foreground">{subtitle}</div>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
          >
            <X className="size-4" />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        {footer ? <div className="border-t border-border px-5 py-3">{footer}</div> : null}
      </aside>
    </div>
  );
}
