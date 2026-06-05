'use client';

import { createContext, useContext, useEffect, useRef, type ChangeEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { isExpression } from '../../lib/expression';
import type { JsonSchemaNode, NodeDraft, OptionItem, TestSample } from '../../lib/flow-types';
import { ExpressionInput } from './ExpressionInput';

/** Identifies the unit + connection so dynamic fields can load their options. */
export interface UnitRef {
  packKey: string;
  packVersion: string;
  unitKey: string;
  connectionId: string | undefined;
}

const UnitRefContext = createContext<UnitRef | null>(null);

interface SchemaFormProps {
  schema: JsonSchemaNode;
  value: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
  upstream: NodeDraft[];
  samples: Record<string, TestSample>;
  errors?: Record<string, string>;
  /** Present when fields may declare dynamic dropdowns (needs unit + connection). */
  unitRef?: UnitRef;
}

/**
 * Renders a unit's input JSON schema as a form. Field types covered:
 *   - object       -> nested section
 *   - string/num   -> ExpressionInput (when x-ncb-expression) or plain Input
 *   - enum         -> select
 *   - boolean      -> checkbox
 *   - array        -> JSON textarea (deferred: dedicated array editor)
 *
 * Any path in `errors` is rendered as a per-field message. Unknown schema
 * shapes fall back to a JSON textarea so the user can still edit safely.
 */
export function SchemaForm(props: SchemaFormProps): React.ReactElement {
  const { schema, value, onChange, upstream, samples, errors, unitRef } = props;

  // Top-level must be an object schema; if not, render a raw JSON editor.
  const body =
    schema.type !== 'object' || !schema.properties ? (
      <RawJsonField
        label="inputs"
        value={value}
        onChange={(next) => {
          if (next && typeof next === 'object' && !Array.isArray(next)) {
            onChange(next as Record<string, unknown>);
          } else {
            onChange({});
          }
        }}
      />
    ) : (
      <ObjectField
        schema={schema}
        path=""
        value={value}
        onChange={(next) => {
          if (next && typeof next === 'object' && !Array.isArray(next)) {
            onChange(next as Record<string, unknown>);
          } else {
            onChange({});
          }
        }}
        upstream={upstream}
        samples={samples}
        errors={errors ?? {}}
      />
    );

  return <UnitRefContext.Provider value={unitRef ?? null}>{body}</UnitRefContext.Provider>;
}

interface FieldProps {
  schema: JsonSchemaNode;
  path: string; // dot path within form
  value: unknown;
  onChange: (next: unknown) => void;
  upstream: NodeDraft[];
  samples: Record<string, TestSample>;
  errors: Record<string, string>;
  required?: boolean;
  fieldKey?: string;
  /** All sibling field values at this level — passed as dependsOn to dynamic loaders. */
  siblingValues?: Record<string, unknown>;
}

function ObjectField({
  schema,
  path,
  value,
  onChange,
  upstream,
  samples,
  errors,
}: FieldProps & { value: unknown }) {
  const obj: Record<string, unknown> =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const props = schema.properties ?? {};
  const required = new Set(schema.required ?? []);

  return (
    <div className={cn(path ? 'space-y-3 rounded-md border border-border bg-muted/50 p-3' : 'space-y-4')}>
      {path ? (
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {schema.title ?? path.split('.').pop()}
        </p>
      ) : null}
      {Object.entries(props).map(([k, child]) => {
        const childPath = path ? `${path}.${k}` : k;
        return (
          <Field
            key={childPath}
            schema={child}
            path={childPath}
            fieldKey={k}
            required={required.has(k)}
            value={obj[k]}
            // Pass the full sibling object so dependent dynamic dropdowns
            // can send it as `dependsOn` when fetching their options.
            siblingValues={obj}
            onChange={(next) => {
              const copy = { ...obj };
              if (next === undefined || next === '') delete copy[k];
              else copy[k] = next;
              onChange(copy);
            }}
            upstream={upstream}
            samples={samples}
            errors={errors}
          />
        );
      })}
    </div>
  );
}

function Field({
  schema,
  path,
  fieldKey,
  required,
  value,
  onChange,
  upstream,
  samples,
  errors,
  siblingValues,
}: FieldProps) {
  const label = schema.title ?? fieldKey ?? path;
  const err = errors[path];

  if (schema['x-ncb-dynamic-options'] && fieldKey) {
    return (
      <div className="space-y-1.5">
        <FieldLabel path={path} label={label} required={required} desc={schema.description} />
        <DynamicOptionsField
          field={fieldKey}
          value={value}
          onChange={onChange}
          error={err}
          dependsOn={siblingValues ?? {}}
        />
        {err ? <p className="text-xs text-destructive">{err}</p> : null}
      </div>
    );
  }

  if (schema.type === 'object') {
    return (
      <div className="space-y-1">
        <FieldLabel path={path} label={label} required={required} desc={schema.description} />
        <ObjectField
          schema={schema}
          path={path}
          fieldKey={fieldKey}
          value={value}
          onChange={onChange}
          upstream={upstream}
          samples={samples}
          errors={errors}
        />
        {err ? <p className="text-xs text-destructive">{err}</p> : null}
      </div>
    );
  }

  if (Array.isArray(schema.enum)) {
    const current = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
    return (
      <div className="space-y-1.5">
        <FieldLabel path={path} label={label} required={required} desc={schema.description} />
        <select
          id={path}
          value={current}
          onChange={(e) => {
            onChange(e.target.value === '' ? undefined : coerceEnum(e.target.value, schema.enum));
          }}
          className={cn(
            'block w-full rounded-md border bg-card px-2.5 py-1.5 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring/30',
            err ? 'border-destructive' : 'border-border focus:border-ring',
          )}
        >
          {!required ? <option value="">— select —</option> : null}
          {schema.enum.map((opt) => (
            <option key={String(opt)} value={String(opt)}>
              {String(opt)}
            </option>
          ))}
        </select>
        {err ? <p className="text-xs text-destructive">{err}</p> : null}
      </div>
    );
  }

  if (schema.type === 'boolean') {
    const checked = value === true;
    return (
      <label htmlFor={path} className="flex items-start gap-2 text-sm">
        <input
          id={path}
          type="checkbox"
          checked={checked}
          onChange={(e: ChangeEvent<HTMLInputElement>) => {
            onChange(e.target.checked);
          }}
          className="mt-0.5 h-4 w-4 rounded border-muted-foreground/30 text-foreground focus:ring-ring/30"
        />
        <span>
          <span className="font-medium text-foreground">
            {label}
            {required ? <span className="ml-0.5 text-destructive">*</span> : null}
          </span>
          {schema.description ? (
            <span className="block text-xs text-muted-foreground">{schema.description}</span>
          ) : null}
        </span>
      </label>
    );
  }

  if (schema.type === 'array') {
    // If array items accept expressions, render as individual ExpressionInput rows.
    // This is the primary UX for row-value fields (e.g. Google Sheets "Create Row").
    const itemsAcceptExpressions = itemSchemaAcceptsExpressions(schema.items);
    if (itemsAcceptExpressions) {
      return (
        <ExpressionArrayField
          schema={schema}
          path={path}
          fieldKey={fieldKey}
          required={required}
          value={value}
          onChange={onChange}
          upstream={upstream}
          samples={samples}
          errors={errors}
          siblingValues={siblingValues}
        />
      );
    }
    return (
      <RawJsonField
        label={label}
        required={required}
        desc={schema.description}
        value={value}
        onChange={onChange}
        path={path}
        err={err}
      />
    );
  }

  // Scalar string / number / integer — expression-capable if marked.
  const acceptsExpression = schema['x-ncb-expression'] === true;
  const stringValue = safeToString(value);
  const placeholderText = schema.description ?? safeToString(schema.default) ?? undefined;

  function commit(s: string) {
    if (s === '') {
      onChange(undefined);
      return;
    }
    if (isExpression(s)) {
      onChange(s); // keep as expression token
      return;
    }
    if (schema.type === 'number') {
      const n = Number(s);
      onChange(Number.isFinite(n) ? n : s);
      return;
    }
    if (schema.type === 'integer') {
      const n = Number.parseInt(s, 10);
      onChange(Number.isInteger(n) ? n : s);
      return;
    }
    onChange(s);
  }

  const inputType = schema.format === 'uri' ? 'url' : schema.format === 'email' ? 'email' : 'text';

  return (
    <div className="space-y-1.5">
      <FieldLabel path={path} label={label} required={required} desc={schema.description} />
      {acceptsExpression ? (
        <ExpressionInput
          value={stringValue}
          onChange={commit}
          upstream={upstream}
          samples={samples}
          placeholder={placeholderText}
          type={schema.type === 'number' || schema.type === 'integer' ? 'number' : inputType}
          invalid={!!err}
        />
      ) : (
        <input
          id={path}
          type={schema.type === 'number' || schema.type === 'integer' ? 'number' : inputType}
          value={stringValue}
          onChange={(e) => {
            commit(e.target.value);
          }}
          placeholder={placeholderText}
          className={cn(
            'block w-full rounded-md border bg-card px-2.5 py-1.5 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring/30',
            err ? 'border-destructive focus:border-destructive' : 'border-border focus:border-ring',
          )}
        />
      )}
      {err ? <p className="text-xs text-destructive">{err}</p> : null}
    </div>
  );
}

function FieldLabel({
  path,
  label,
  required,
  desc,
}: {
  path: string;
  label: string;
  required?: boolean;
  desc?: string;
}) {
  return (
    <div>
      <label htmlFor={path} className="text-xs font-medium text-foreground">
        {label}
        {required ? <span className="ml-0.5 text-destructive">*</span> : null}
      </label>
      {desc ? <p className="text-[11px] text-muted-foreground">{desc}</p> : null}
    </div>
  );
}

/** True when an array's items schema marks leaf values as expression-capable. */
function itemSchemaAcceptsExpressions(items: JsonSchemaNode | undefined): boolean {
  if (!items) return false;
  if (items['x-ncb-expression']) return true;
  if (Array.isArray(items.anyOf)) return items.anyOf.some((s) => s['x-ncb-expression']);
  if (Array.isArray(items.oneOf)) return items.oneOf.some((s) => s['x-ncb-expression']);
  return false;
}

/**
 * Renders a primitive array as individual ExpressionInput rows — one per element.
 * When the parent SchemaForm has a `loadOptions` for column headers (e.g. Google
 * Sheets sheet columns), those names are shown as labels so the user knows which
 * value maps to which column.
 */
function ExpressionArrayField({
  schema,
  path,
  fieldKey,
  required,
  value,
  onChange,
  upstream,
  samples,
  errors,
  siblingValues,
}: FieldProps & { value: unknown }) {
  const label = schema.title ?? fieldKey ?? path;
  const err = errors[path];
  const unitRef = useContext(UnitRefContext);
  const arr = Array.isArray(value) ? (value as unknown[]) : [];

  // Load column headers so each row shows the column name as its label.
  // Relies on `loadOptions.columnHeaders` or `loadOptions.sheetName` being
  // declared on the unit (Google Sheets units use loadSheetTabs → columns).
  const { sheetName, spreadsheetId } = (siblingValues ?? {}) as {
    sheetName?: string; spreadsheetId?: string;
  };
  const depsKey = JSON.stringify({ sheetName, spreadsheetId });
  const headersQuery = useQuery({
    queryKey: ['col-headers', unitRef?.packKey, unitRef?.packVersion, unitRef?.unitKey, unitRef?.connectionId, depsKey],
    enabled: Boolean(unitRef?.connectionId && sheetName && spreadsheetId),
    staleTime: 60_000,
    queryFn: () =>
      api<{ options: OptionItem[] }>(
        `/api/units/${encodeURIComponent(unitRef!.packKey)}/${encodeURIComponent(unitRef!.packVersion)}/${encodeURIComponent(unitRef!.unitKey)}/options`,
        {
          method: 'POST',
          body: JSON.stringify({
            field: 'columnHeaders',
            connectionId: unitRef!.connectionId,
            dependsOn: { spreadsheetId, sheetName },
          }),
        },
      ).then((r) => r.options).catch(() => [] as OptionItem[]),
  });

  const columnNames = headersQuery.data?.map((o) => String(o.label)) ?? [];

  // Ensure at least one row, or one row per column if headers are known.
  const targetLength = columnNames.length > 0 ? columnNames.length : Math.max(arr.length, 1);
  const paddedArr: unknown[] = Array.from({ length: targetLength }, (_, i) => arr[i] ?? '');

  function updateAt(i: number, v: unknown) {
    const next = [...paddedArr];
    next[i] = v === '' ? null : v;
    onChange(next);
  }

  return (
    <div className="space-y-1.5">
      <FieldLabel path={path} label={label} required={required} desc={schema.description} />
      <div className="space-y-2">
        {paddedArr.map((item, i) => {
          const colName = columnNames[i];
          return (
            <div key={i} className="flex items-start gap-2">
              {colName ? (
                <span className="mt-[7px] w-28 shrink-0 truncate text-[11px] font-medium text-muted-foreground">
                  {colName}
                </span>
              ) : (
                <span className="mt-[7px] w-28 shrink-0 text-[11px] text-muted-foreground/60">
                  Col {i + 1}
                </span>
              )}
              <div className="flex-1">
                <ExpressionInput
                  value={safeToString(item as Parameters<typeof safeToString>[0])}
                  onChange={(v) => updateAt(i, v)}
                  upstream={upstream}
                  samples={samples}
                  placeholder={colName ? `value for ${colName}` : `column ${i + 1} value`}
                />
              </div>
              {columnNames.length === 0 ? (
                <button
                  type="button"
                  onClick={() => onChange(paddedArr.filter((_, j) => j !== i))}
                  className="mt-1.5 text-muted-foreground/50 hover:text-destructive"
                  aria-label="Remove"
                >
                  ×
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
      {columnNames.length === 0 ? (
        <button
          type="button"
          onClick={() => onChange([...paddedArr, ''])}
          className="text-xs text-primary hover:underline"
        >
          + Add value
        </button>
      ) : null}
      {err ? <p className="text-xs text-destructive">{err}</p> : null}
    </div>
  );
}

function RawJsonField({
  label,
  required,
  desc,
  value,
  onChange,
  path = label,
  err,
}: {
  label: string;
  required?: boolean;
  desc?: string;
  value: unknown;
  onChange: (next: unknown) => void;
  path?: string;
  err?: string;
}) {
  const text = value === undefined ? '' : JSON.stringify(value, null, 2);
  return (
    <div className="space-y-1.5">
      <FieldLabel path={path} label={label} required={required} desc={desc ?? 'JSON value'} />
      <textarea
        id={path}
        defaultValue={text}
        spellCheck={false}
        onBlur={(e) => {
          const v = e.target.value.trim();
          if (v === '') {
            onChange(undefined);
            return;
          }
          try {
            onChange(JSON.parse(v));
          } catch {
            // keep as raw string; engine validation will surface the issue
            onChange(v);
          }
        }}
        className={cn(
          'block w-full rounded-md border bg-card px-2.5 py-2 font-mono text-xs shadow-sm focus:outline-none focus:ring-2 focus:ring-ring/30',
          err ? 'border-destructive' : 'border-border focus:border-ring',
        )}
        rows={6}
      />
      {err ? <p className="text-xs text-destructive">{err}</p> : null}
    </div>
  );
}

/**
 * A dynamic dropdown whose options are fetched live from the provider via the
 * unit's `loadOptions`.
 *
 * - `dependsOn` carries all sibling field values so chained loaders work
 *   (e.g. sheetName depends on spreadsheetId).
 * - The query key includes a stable JSON snapshot of dependsOn so React Query
 *   automatically re-fetches when any dependency changes.
 * - When the options list changes and the current selection is no longer valid,
 *   it is cleared automatically (prevents stale sheetName after spreadsheet switch).
 */
function DynamicOptionsField({
  field,
  value,
  onChange,
  error,
  dependsOn = {},
}: {
  field: string;
  value: unknown;
  onChange: (next: unknown) => void;
  error?: string;
  dependsOn?: Record<string, unknown>;
}): React.ReactElement {
  const unitRef = useContext(UnitRefContext);
  const connectionId = unitRef?.connectionId;

  // Stable snapshot of dependsOn for the query key (exclude self to avoid cycle).
  const { [field]: _self, ...deps } = dependsOn;
  const depsKey = JSON.stringify(deps);

  // Only fetch when connection is set AND all non-empty string deps are filled.
  // This prevents sheet-tab queries firing before a spreadsheet is selected.
  const depsAllFilled = Object.values(deps).every(
    (v) => v !== undefined && v !== null && v !== '',
  );
  const enabled = Boolean(unitRef && connectionId) && (Object.keys(deps).length === 0 || depsAllFilled);

  const optionsQuery = useQuery({
    queryKey: [
      'unit-options',
      unitRef?.packKey,
      unitRef?.packVersion,
      unitRef?.unitKey,
      field,
      connectionId,
      depsKey,          // re-fetch when any dependency value changes
    ],
    enabled,
    staleTime: 30_000,
    queryFn: () =>
      api<{ options: OptionItem[] }>(
        `/api/units/${encodeURIComponent(unitRef!.packKey)}/${encodeURIComponent(unitRef!.packVersion)}/${encodeURIComponent(unitRef!.unitKey)}/options`,
        { method: 'POST', body: JSON.stringify({ field, connectionId, dependsOn: deps }) },
      ).then((r) => r.options),
  });

  // Auto-clear only when the LOADED OPTIONS actually change, not whenever any
  // sibling changes. This prevents a false cascade: selecting sheetName was
  // changing depsKey for spreadsheetId (because sheetName is a sibling), which
  // triggered the old clear and wiped the spreadsheet selection.
  // loadSpreadsheets ignores sheetName in dependsOn, so its options never
  // change when sheetName is selected → this effect never fires for spreadsheetId.
  const prevOptionsRef = useRef<string | null>(null);
  useEffect(() => {
    if (!optionsQuery.data) return;
    const snap = JSON.stringify(optionsQuery.data);
    if (prevOptionsRef.current !== null && prevOptionsRef.current !== snap) {
      if (value !== undefined && value !== '') onChange(undefined);
    }
    prevOptionsRef.current = snap;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [optionsQuery.data]);

  if (!unitRef || !connectionId) {
    return (
      <div className="rounded-md border border-dashed border-border bg-muted/40 px-2.5 py-2 text-xs text-muted-foreground">
        Select a connection above to load options.
      </div>
    );
  }

  if (!enabled && !depsAllFilled && Object.keys(deps).length > 0) {
    return (
      <div className="rounded-md border border-dashed border-border bg-muted/40 px-2.5 py-2 text-xs text-muted-foreground">
        Select a value above first.
      </div>
    );
  }

  const options = optionsQuery.data ?? [];
  const current =
    typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
      ? String(value)
      : '';
  // Surface a previously-saved value even if it's not in the freshly-loaded list.
  const hasCurrent = current !== '' && options.some((o) => String(o.value) === current);

  return (
    <div className="space-y-1">
      <select
        value={current}
        disabled={optionsQuery.isPending}
        onChange={(e) => {
          if (e.target.value === '') {
            onChange(undefined);
            return;
          }
          const picked = options.find((o) => String(o.value) === e.target.value);
          onChange(picked ? picked.value : e.target.value);
        }}
        className={cn(
          'block w-full rounded-md border bg-card px-2.5 py-1.5 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring/30 disabled:opacity-60',
          error ? 'border-destructive' : 'border-border focus:border-ring',
        )}
      >
        <option value="">{optionsQuery.isPending ? 'Loading…' : '— select —'}</option>
        {!hasCurrent && current !== '' ? <option value={current}>{current} (saved)</option> : null}
        {options.map((o) => (
          <option key={String(o.value)} value={String(o.value)}>
            {o.label}
          </option>
        ))}
      </select>
      {optionsQuery.isError ? (
        <div className="rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-xs text-destructive">
          <p className="font-medium">
            {isAuthError(optionsQuery.error) ? 'Connection expired' : 'Failed to load options'}
          </p>
          <p className="mt-0.5 text-destructive/80">
            {isAuthError(optionsQuery.error)
              ? 'Your connection token has expired. Go to the Setup tab and reconnect your account.'
              : optionsQuery.error instanceof Error
                ? optionsQuery.error.message
                : "Check your connection and try again."}
          </p>
          <button
            type="button"
            className="mt-1 underline"
            onClick={() => { void optionsQuery.refetch(); }}
          >
            Retry
          </button>
        </div>
      ) : null}
    </div>
  );
}

function isAuthError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const m = err.message.toLowerCase();
  // Only show "Connection expired" for clear authentication failures,
  // not for generic API errors that happen to mention "token".
  return (m.includes('401') || m.includes('unauthorized') || m.includes('unauthenticated')) &&
    !m.includes('csrf') && !m.includes('rate limit');
}

function coerceEnum(s: string, options: unknown[] | undefined): unknown {
  if (!options) return s;
  for (const opt of options) {
    if (String(opt) === s) return opt;
  }
  return s;
}

function safeToString(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return '';
  }
}
