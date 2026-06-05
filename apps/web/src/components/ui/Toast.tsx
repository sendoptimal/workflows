'use client';

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { CheckCircle2, AlertCircle, Info, Copy, Check, type LucideIcon } from 'lucide-react';
import { cn } from '../../lib/cn';

type ToastKind = 'success' | 'error' | 'info';
interface Toast {
  id: number;
  kind: ToastKind;
  message: string;
}

interface ToastApi {
  toast: (message: string, kind?: ToastKind) => void;
  success: (message: string) => void;
  error: (message: string) => void;
}

const ToastCtx = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const ctx = useContext(ToastCtx);
  if (!ctx) throw new Error('useToast must be inside <ToastProvider>');
  return ctx;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);

  const toast = useCallback<ToastApi['toast']>((message, kind = 'info') => {
    const id = Date.now() + Math.random();
    setItems((prev) => [...prev, { id, kind, message }]);
    setTimeout(() => {
      setItems((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const api = useMemo<ToastApi>(
    () => ({
      toast,
      success: (m) => {
        toast(m, 'success');
      },
      error: (m) => {
        toast(m, 'error');
      },
    }),
    [toast],
  );

  return (
    <ToastCtx.Provider value={api}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 bottom-4 z-60 flex flex-col items-center gap-2 px-4"
      >
        {items.map((t) => (
          <ToastItem key={t.id} toast={t} />
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

function ToastItem({ toast: t }: { toast: Toast }) {
  const [copied, setCopied] = useState(false);
  const { icon: Icon, accent } = toastStyles[t.kind];

  const handleCopy = useCallback(() => {
    void navigator.clipboard.writeText(t.message).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }, [t.message]);

  return (
    <div className="pointer-events-auto flex w-full max-w-md items-start gap-3 rounded-xl border border-border bg-card/95 px-4 py-3 text-sm text-card-foreground shadow-float backdrop-blur-md animate-in fade-in-0 slide-in-from-bottom-2">
      <Icon className={cn('mt-0.5 size-4 shrink-0', accent)} aria-hidden />
      <span className="min-w-0 flex-1 wrap-break-word leading-snug">{t.message}</span>
      {t.kind === 'error' && (
        <button
          type="button"
          onClick={handleCopy}
          aria-label="Copy error message"
          className="mt-0.5 shrink-0 text-muted-foreground transition-colors hover:text-card-foreground"
        >
          {copied ? (
            <Check className="size-3.5" aria-hidden />
          ) : (
            <Copy className="size-3.5" aria-hidden />
          )}
        </button>
      )}
    </div>
  );
}

const toastStyles: Record<ToastKind, { icon: LucideIcon; accent: string }> = {
  success: { icon: CheckCircle2, accent: 'text-success' },
  error: { icon: AlertCircle, accent: 'text-destructive' },
  info: { icon: Info, accent: 'text-primary' },
};
