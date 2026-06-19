'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { cn } from '../../lib/cn';
import { parseToken } from '../../lib/expression';
import { humanizeKey } from '../../lib/humanize';
import type { NodeDraft, TestSample } from '../../lib/flow-types';
import { VariablePicker } from './VariablePicker';

interface ExpressionInputProps {
  value: string;
  onChange: (v: string) => void;
  upstream: NodeDraft[];
  samples: Record<string, TestSample>;
  placeholder?: string;
  type?: 'text' | 'number' | 'url' | 'email' | 'password';
  multiline?: boolean;
  invalid?: boolean;
  style?: CSSProperties;
}

/**
 * Text input that doubles as an expression slot. When the current value is a
 * single `{{ steps.X.output.Y }}` token it renders as a removable chip;
 * otherwise it's a normal input. The "fx" button opens the VariablePicker
 * regardless of mode.
 */
export function ExpressionInput({
  value,
  onChange,
  upstream,
  samples,
  placeholder,
  type = 'text',
  multiline = false,
  invalid = false,
  style,
}: ExpressionInputProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const parsed = parseToken(value);

  // Resolve a `{{ steps.<id>.output.<path> }}` token to a human-friendly chip:
  // the upstream step's number + name and the humanized leaf field, e.g.
  // "② Find Spreadsheet › Email" — never the raw node id or dotted path.
  const tokenIdx = parsed ? upstream.findIndex((n) => n.id === parsed.nodeId) : -1;
  const tokenStep = tokenIdx >= 0 ? upstream[tokenIdx] : undefined;
  const tokenStepLabel = tokenStep?.displayName ?? 'Previous step';
  const tokenFieldLabel = parsed?.path
    ? humanizeKey(parsed.path.split('.').pop() || parsed.path)
    : 'Output';

  // Click-outside to close picker
  useEffect(() => {
    if (!pickerOpen) return;
    function onClick(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setPickerOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setPickerOpen(false);
    }
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [pickerOpen]);

  function insertToken(token: string) {
    // Replace if already a single token, otherwise insert at cursor.
    if (parsed || value === '') {
      onChange(token);
      return;
    }
    const el = inputRef.current;
    if (!el) {
      onChange(value + token);
      return;
    }
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    onChange(value.slice(0, start) + token + value.slice(end));
  }

  const inputClass = cn(
    'block w-full rounded-lg border bg-card px-2.5 py-1.5 text-sm text-foreground shadow-soft transition-[color,box-shadow,border-color]',
    'placeholder:text-muted-foreground/70 focus:outline-none focus-visible:ring-[3px]',
    invalid
      ? 'border-destructive focus-visible:border-destructive focus-visible:ring-destructive/25'
      : 'border-input focus-visible:border-ring focus-visible:ring-ring/30',
  );

  return (
    <div ref={rootRef} className="relative" style={style}>
      <div className="flex items-stretch gap-1">
        {parsed ? (
          <div
            className={cn(
              'flex flex-1 items-center gap-1.5 rounded-lg border bg-accent px-2 py-1.5 text-xs',
              invalid ? 'border-destructive' : 'border-primary/20',
            )}
          >
            {tokenIdx >= 0 ? (
              <span className="grid h-4 w-4 shrink-0 place-items-center rounded bg-primary/15 text-[10px] font-bold text-primary">
                {tokenIdx + 1}
              </span>
            ) : (
              <span className="rounded bg-primary/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-primary">
                fx
              </span>
            )}
            <span
              className="min-w-0 flex-1 truncate text-accent-foreground"
              title={`${tokenStepLabel} › ${tokenFieldLabel}`}
            >
              <span className="font-medium">{tokenStepLabel}</span>
              <span className="text-muted-foreground"> › {tokenFieldLabel}</span>
            </span>
            <button
              type="button"
              aria-label="Remove expression"
              onClick={() => {
                onChange('');
              }}
              className="rounded p-0.5 text-primary/70 transition-colors hover:bg-primary/10 hover:text-primary"
            >
              <svg viewBox="0 0 16 16" className="h-3 w-3" fill="currentColor" aria-hidden>
                <path d="M4.3 3.3a1 1 0 0 1 1.4 0L8 5.6l2.3-2.3a1 1 0 1 1 1.4 1.4L9.4 7l2.3 2.3a1 1 0 0 1-1.4 1.4L8 8.4 5.7 10.7a1 1 0 0 1-1.4-1.4L6.6 7 4.3 4.7a1 1 0 0 1 0-1.4Z" />
              </svg>
            </button>
          </div>
        ) : multiline ? (
          <textarea
            ref={(el) => {
              inputRef.current = el;
            }}
            value={value}
            onChange={(e) => {
              onChange(e.target.value);
            }}
            placeholder={placeholder}
            className={cn(inputClass, 'min-h-[72px] font-mono text-xs')}
          />
        ) : (
          <input
            ref={(el) => {
              inputRef.current = el;
            }}
            type={type}
            value={value}
            onChange={(e) => {
              onChange(e.target.value);
            }}
            placeholder={placeholder}
            className={inputClass}
          />
        )}
        <button
          type="button"
          aria-label="Insert variable"
          onClick={() => {
            setPickerOpen((p) => !p);
          }}
          className={cn(
            'shrink-0 rounded-lg border px-2 text-xs font-semibold transition-colors',
            pickerOpen
              ? 'border-primary/30 bg-primary/15 text-primary'
              : 'border-input bg-card text-muted-foreground hover:border-primary/30 hover:bg-accent hover:text-primary',
          )}
          title="Insert variable from a previous step"
        >
          fx
        </button>
      </div>
      {pickerOpen ? (
        <>
          {/* Invisible backdrop to close on click-outside */}
          <div className="fixed inset-0 z-[55]" onClick={() => setPickerOpen(false)} aria-hidden />
          {/* Sub-panel: fixed to the LEFT of the right drawer (420px from viewport right) */}
          <div className="fixed right-[422px] top-1/4 z-[60] animate-in slide-in-from-right-2 fade-in-0 duration-150">
            <VariablePicker
              upstream={upstream}
              samples={samples}
              onPick={insertToken}
              onClose={() => setPickerOpen(false)}
            />
          </div>
        </>
      ) : null}
    </div>
  );
}
