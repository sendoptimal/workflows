'use client';

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { isExpression } from '../../lib/expression';
import { humanizeKey } from '../../lib/humanize';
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
  /** All sibling field values at this level — used by array-row fields for column labels. */
  siblingValues?: Record<string, unknown>;
  /** Only the dynamic-dropdown values this field cascades from (declared before it). */
  dynamicDeps?: Record<string, unknown>;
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

  // Ordered list of dynamic-dropdown fields at this level. Dynamic dropdowns
  // cascade in declaration order (e.g. spreadsheetId → sheetName → column),
  // so a field depends only on the dynamic fields *before* it — never on a
  // later dropdown or a plain input. Scoping deps this way stops an unrelated
  // sibling edit from refetching every dropdown.
  const dynamicKeys = Object.entries(props)
    .filter(([, child]) => child['x-ncb-dynamic-options'])
    .map(([k]) => k);

  return (
    <div
      className={cn(
        path ? 'space-y-3 rounded-md border border-border bg-muted/50 p-3' : 'space-y-4',
      )}
    >
      {path ? (
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {schema.title ?? humanizeKey(path.split('.').pop() ?? path)}
        </p>
      ) : null}
      {Object.entries(props).map(([k, child]) => {
        const childPath = path ? `${path}.${k}` : k;
        const priorDynamic = dynamicKeys.slice(0, dynamicKeys.indexOf(k));
        return (
          <Field
            key={childPath}
            schema={child}
            path={childPath}
            fieldKey={k}
            required={required.has(k)}
            value={obj[k]}
            // Pass the full sibling object so array-row fields (e.g. Sheets
            // "Create Row") can read sheet/spreadsheet to label columns…
            siblingValues={obj}
            // …but dynamic dropdowns depend ONLY on the dropdowns declared
            // before them, so the query key stays stable otherwise.
            dynamicDeps={Object.fromEntries(priorDynamic.map((dk) => [dk, obj[dk]]))}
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
  dynamicDeps,
}: FieldProps) {
  const label = schema.title ?? (fieldKey ? humanizeKey(fieldKey) : path);
  const err = errors[path];

  // Open key/value map — an object with no fixed properties but free-form
  // additionalProperties (e.g. HTTP headers, query params, template variables,
  // custom fields). Render an editable key/value list; ObjectField only knows
  // how to render fixed properties. Checked BEFORE the dynamic-options branch so
  // a map field that also declares loadOptions seeds its KEYS from the options
  // (autocomplete + chips) rather than collapsing into a single-select.
  const isMap =
    schema.type === 'object' &&
    (!schema.properties || Object.keys(schema.properties).length === 0) &&
    Boolean(schema.additionalProperties);
  if (isMap) {
    return (
      <KeyValueField
        schema={schema}
        path={path}
        fieldKey={fieldKey}
        required={required}
        value={value}
        onChange={onChange}
        upstream={upstream}
        samples={samples}
        errors={errors}
        dynamicKeyField={schema['x-ncb-dynamic-options'] && fieldKey ? fieldKey : undefined}
        dependsOn={dynamicDeps ?? {}}
      />
    );
  }

  if (schema['x-ncb-dynamic-options'] && fieldKey) {
    return (
      <div className="space-y-1.5">
        <FieldLabel path={path} label={label} required={required} desc={schema.description} />
        <DynamicOptionsField
          field={fieldKey}
          value={value}
          onChange={onChange}
          error={err}
          dependsOn={dynamicDeps ?? {}}
          upstream={upstream}
          samples={samples}
        />
        {err ? <p className="text-xs text-destructive">{err}</p> : null}
      </div>
    );
  }

  // Union that permits a JSON object (e.g. HTTP body: string | object) — offer a
  // JSON editor instead of letting it fall through to a single-line text input.
  if (
    !schema.type &&
    Array.isArray(schema.anyOf) &&
    schema.anyOf.some((s) => s.type === 'object')
  ) {
    return (
      <RawJsonField
        label={label}
        required={required}
        desc={schema.description ?? 'JSON body — values may use {{ steps.… }} expressions'}
        value={value}
        onChange={onChange}
        path={path}
        err={err}
      />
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
    const optionsMeta = schema['x-ncb-enum-options'];
    const metaFor = (v: string) => optionsMeta?.find((o) => String(o.value) === v);
    const selectedDesc = metaFor(current)?.description;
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
          {schema.enum.map((opt) => {
            const v = String(opt);
            return (
              <option key={v} value={v}>
                {metaFor(v)?.label ?? humanizeToken(v)}
              </option>
            );
          })}
        </select>
        {/* Plain-language explanation of the chosen option, for non-technical users */}
        {selectedDesc ? (
          <p className="rounded-md bg-muted/50 px-2.5 py-1.5 text-[11px] leading-snug text-muted-foreground">
            {selectedDesc}
          </p>
        ) : null}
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
  // The description already renders above the field (FieldLabel). Don't echo it
  // inside the box too — only surface a concrete default as the placeholder.
  const defaultText = safeToString(schema.default);
  const placeholderText = defaultText !== '' ? defaultText : undefined;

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

  // Secret/credential fields render as a masked password input and never as an
  // expression chip — a live API key must not be displayed in clear text.
  const isSecret = schema.writeOnly === true || schema.format === 'password';
  const inputType = isSecret
    ? 'password'
    : schema.format === 'uri'
      ? 'url'
      : schema.format === 'email'
        ? 'email'
        : 'text';

  return (
    <div className="space-y-1.5">
      <FieldLabel path={path} label={label} required={required} desc={schema.description} />
      {acceptsExpression && !isSecret ? (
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
          autoComplete={isSecret ? 'off' : undefined}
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
      {desc ? (
        <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{desc}</p>
      ) : null}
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
  const label = schema.title ?? (fieldKey ? humanizeKey(fieldKey) : path);
  const err = errors[path];
  const unitRef = useContext(UnitRefContext);
  const arr = Array.isArray(value) ? (value as unknown[]) : [];

  // Load column headers so each row shows the column name as its label.
  // Relies on `loadOptions.columnHeaders` or `loadOptions.sheetName` being
  // declared on the unit (Google Sheets units use loadSheetTabs → columns).
  const { sheetName, spreadsheetId } = (siblingValues ?? {}) as {
    sheetName?: string;
    spreadsheetId?: string;
  };
  const depsKey = JSON.stringify({ sheetName, spreadsheetId });
  const headersQuery = useQuery({
    queryKey: [
      'col-headers',
      unitRef?.packKey,
      unitRef?.packVersion,
      unitRef?.unitKey,
      unitRef?.connectionId,
      depsKey,
    ],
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
      )
        .then((r) => r.options)
        .catch(() => [] as OptionItem[]),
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
                <span
                  title={colName}
                  className="mt-[7px] w-28 shrink-0 truncate text-[11px] font-medium text-muted-foreground"
                >
                  {colName}
                </span>
              ) : (
                <span className="mt-[7px] w-28 shrink-0 text-[11px] text-muted-foreground/60">
                  Col {i + 1}
                </span>
              )}
              <div className="flex-1">
                <ExpressionInput
                  value={safeToString(item)}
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

/**
 * Editable key/value list for open-ended object fields (HTTP headers, query
 * params — any `additionalProperties` map with no fixed keys).
 *
 * - Keys are plain text; values are ExpressionInputs, so a header value or a
 *   query param can be dynamic, e.g. `Bearer {{ steps.auth.output.token }}`.
 * - Rows are held in local state with stable ids so editing a key never drops a
 *   row or steals focus. Blank-keyed rows are simply omitted from the emitted
 *   object. The parent keys SchemaForm by node id, so this resets per step.
 */
interface KeyValueRow {
  id: string;
  k: string;
  v: string;
}

function KeyValueField({
  schema,
  path,
  fieldKey,
  required,
  value,
  onChange,
  upstream,
  samples,
  errors,
  dynamicKeyField,
  dependsOn = {},
}: FieldProps & { value: unknown; dynamicKeyField?: string; dependsOn?: Record<string, unknown> }) {
  const label = schema.title ?? (fieldKey ? humanizeKey(fieldKey) : path);
  const err = errors[path];
  const unitRef = useContext(UnitRefContext);
  const connectionId = unitRef?.connectionId;

  // Hint wording adapts to headers vs. query params vs. a generic map.
  const lower = (fieldKey ?? '').toLowerCase();
  const keyPlaceholder = lower.includes('header')
    ? 'Header-Name'
    : lower.includes('quer') || lower.includes('param')
      ? 'param'
      : 'key';

  const idSeq = useRef(0);
  const toObj = (v: unknown): Record<string, unknown> =>
    v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const rowsFromValue = (v: unknown): KeyValueRow[] =>
    Object.entries(toObj(v)).map(([k, val]) => ({
      id: `kv-${idSeq.current++}`,
      k,
      v: safeToString(val),
    }));
  const [rows, setRows] = useState<KeyValueRow[]>(() => rowsFromValue(value));

  // Reconcile local row state when `value` changes from OUTSIDE this component
  // (unit-input reset, server hydration, programmatic onChange). We stamp every
  // value we emit in `commit` into `lastCommittedRef`; if the incoming `value`
  // matches that, it's just our own change echoing back — skip, so we don't blow
  // away row ids / focus mid-edit. Any other change means the field truly
  // diverged and we rebuild rows so the UI can't silently show stale entries.
  const lastCommittedRef = useRef<string>(JSON.stringify(toObj(value)));
  useEffect(() => {
    const incomingKey = JSON.stringify(toObj(value));
    if (incomingKey === lastCommittedRef.current) return;
    lastCommittedRef.current = incomingKey;
    setRows(rowsFromValue(value));
  }, [value]);

  // When the unit declares loadOptions for this map field, fetch the available
  // KEYS (e.g. a template's {{variables}}, a sheet's columns, an entity's custom
  // fields) and offer them as autocomplete + one-click chips. The field stays
  // free-form — these only guide the user; they never force a fixed shape.
  const { [dynamicKeyField ?? '']: _self, ...deps } = dependsOn;
  const depsKey = JSON.stringify(deps);
  const depsAllFilled = Object.values(deps).every((v) => v !== undefined && v !== null && v !== '');
  const keysEnabled =
    Boolean(dynamicKeyField && unitRef && connectionId) &&
    (Object.keys(deps).length === 0 || depsAllFilled);
  const keyOptionsQuery = useQuery({
    queryKey: [
      'unit-options',
      unitRef?.packKey,
      unitRef?.packVersion,
      unitRef?.unitKey,
      dynamicKeyField,
      connectionId,
      depsKey,
    ],
    enabled: keysEnabled,
    staleTime: 30_000,
    queryFn: () =>
      api<{ options: OptionItem[] }>(
        `/api/units/${encodeURIComponent(unitRef!.packKey)}/${encodeURIComponent(unitRef!.packVersion)}/${encodeURIComponent(unitRef!.unitKey)}/options`,
        {
          method: 'POST',
          body: JSON.stringify({ field: dynamicKeyField, connectionId, dependsOn: deps }),
        },
      )
        .then((r) => r.options)
        .catch(() => [] as OptionItem[]),
  });
  const keyOptions = (keyOptionsQuery.data ?? []).map((o) => ({
    value: String(o.value),
    label: String(o.label),
  }));
  const listId = `${path}-keys`;
  const usedKeys = new Set(rows.map((r) => r.k.trim()).filter(Boolean));
  const suggestions = keyOptions.filter((o) => !usedKeys.has(o.value));

  function commit(next: KeyValueRow[]) {
    setRows(next);
    const obj: Record<string, string> = {};
    for (const r of next) {
      const key = r.k.trim();
      if (key !== '') obj[key] = r.v;
    }
    // Stamp what we're emitting so the reconcile effect treats the echoed-back
    // `value` as our own change and leaves rows (and focus) intact.
    lastCommittedRef.current = JSON.stringify(obj);
    onChange(Object.keys(obj).length > 0 ? obj : undefined);
  }

  function addKey(k: string) {
    setRows([...rows, { id: `kv-${idSeq.current++}`, k, v: '' }]);
  }

  return (
    <div className="space-y-1.5">
      <FieldLabel path={path} label={label} required={required} desc={schema.description} />
      {keyOptions.length > 0 ? (
        <datalist id={listId}>
          {keyOptions.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label !== o.value ? o.label : undefined}
            </option>
          ))}
        </datalist>
      ) : null}
      <div className="space-y-2">
        {rows.map((row, i) => (
          <div key={row.id} className="flex items-start gap-1.5">
            <input
              value={row.k}
              list={keyOptions.length > 0 ? listId : undefined}
              onChange={(e) =>
                commit(rows.map((r, j) => (j === i ? { ...r, k: e.target.value } : r)))
              }
              placeholder={keyPlaceholder}
              spellCheck={false}
              className="h-[34px] w-40 shrink-0 rounded-md border border-border bg-card px-2 text-sm shadow-sm focus:border-ring focus:outline-none focus:ring-2 focus:ring-ring/30"
            />
            <div className="flex-1 min-w-0">
              <ExpressionInput
                value={row.v}
                onChange={(v) => commit(rows.map((r, j) => (j === i ? { ...r, v } : r)))}
                upstream={upstream}
                samples={samples}
                placeholder="value"
              />
            </div>
            <button
              type="button"
              onClick={() => commit(rows.filter((_, j) => j !== i))}
              className="mt-0.5 grid h-[34px] w-6 shrink-0 place-items-center rounded text-muted-foreground/60 hover:bg-destructive/10 hover:text-destructive"
              aria-label="Remove"
            >
              ×
            </button>
          </div>
        ))}
      </div>
      {suggestions.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {suggestions.map((o) => (
            <button
              key={o.value}
              type="button"
              onClick={() => addKey(o.value)}
              title={o.label !== o.value ? `key: ${o.value}` : undefined}
              className="rounded border border-border bg-muted/50 px-1.5 py-0.5 text-[11px] text-muted-foreground hover:border-ring hover:text-foreground"
            >
              + {o.label}
            </button>
          ))}
        </div>
      ) : null}
      <button
        type="button"
        onClick={() => addKey('')}
        className="text-xs font-medium text-primary hover:underline"
      >
        + Add {keyPlaceholder === 'key' ? 'entry' : keyPlaceholder.toLowerCase()}
      </button>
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
 * - `dependsOn` carries only the *upstream* dynamic-dropdown values this field
 *   cascades from (e.g. sheetName depends on spreadsheetId, but spreadsheetId
 *   depends on nothing). Plain inputs and later dropdowns are deliberately
 *   excluded, so editing them never refetches this list.
 * - The query key includes a stable JSON snapshot of dependsOn so React Query
 *   re-fetches only when an actual upstream dependency changes.
 * - When the options list changes and the current selection is no longer valid,
 *   it is cleared automatically (prevents stale sheetName after spreadsheet switch).
 */
function DynamicOptionsField({
  field,
  value,
  onChange,
  error,
  dependsOn = {},
  upstream,
  samples,
}: {
  field: string;
  value: unknown;
  onChange: (next: unknown) => void;
  error?: string;
  dependsOn?: Record<string, unknown>;
  upstream: NodeDraft[];
  samples: Record<string, TestSample>;
}): React.ReactElement {
  const unitRef = useContext(UnitRefContext);
  const connectionId = unitRef?.connectionId;

  // `dependsOn` already holds only the upstream dropdowns this field cascades
  // from; defensively drop self in case a schema lists a field among its own deps.
  const { [field]: _self, ...deps } = dependsOn;
  const depsKey = JSON.stringify(deps);

  // A dependency (or this field's own value) set to an expression like
  // `{{ steps.x.output.id }}` has no concrete value, so the options API can't
  // resolve it. Detect that and fall back to manual/expression entry rather than
  // firing a doomed query that returns an empty list with no explanation.
  const depsHaveExpression = Object.values(deps).some((v) => isExpression(v));
  const valueIsExpression = isExpression(value);
  const [manualMode, setManualMode] = useState(false);
  const exprMode = manualMode || valueIsExpression || depsHaveExpression;

  // Only fetch when connection is set AND all non-empty string deps are filled.
  // This prevents sheet-tab queries firing before a spreadsheet is selected.
  const depsAllFilled = Object.values(deps).every((v) => v !== undefined && v !== null && v !== '');
  const enabled =
    !exprMode &&
    Boolean(unitRef && connectionId) &&
    (Object.keys(deps).length === 0 || depsAllFilled);

  const optionsQuery = useQuery({
    queryKey: [
      'unit-options',
      unitRef?.packKey,
      unitRef?.packVersion,
      unitRef?.unitKey,
      field,
      connectionId,
      depsKey, // re-fetch when any dependency value changes
    ],
    enabled,
    staleTime: 30_000,
    queryFn: () =>
      api<{ options: OptionItem[] }>(
        `/api/units/${encodeURIComponent(unitRef!.packKey)}/${encodeURIComponent(unitRef!.packVersion)}/${encodeURIComponent(unitRef!.unitKey)}/options`,
        { method: 'POST', body: JSON.stringify({ field, connectionId, dependsOn: deps }) },
      ).then((r) => r.options),
  });

  // Drop a now-invalid selection ONLY when the option *set* genuinely changes
  // and the current value is no longer offered. Keying on the sorted set of
  // option values (not a JSON snapshot of the whole array) means a benign
  // refetch that returns the same options in a different order/identity never
  // wipes the user's choice — the previous implementation cleared on any array
  // change, silently losing saved selections on every 30s refetch.
  const optionValuesKey = useMemo(
    () =>
      (optionsQuery.data ?? [])
        .map((o) => String(o.value))
        .sort()
        .join(' '),
    [optionsQuery.data],
  );
  const prevOptionValuesRef = useRef<string | null>(null);
  useEffect(() => {
    if (!optionsQuery.data) return;
    const changed =
      prevOptionValuesRef.current !== null && prevOptionValuesRef.current !== optionValuesKey;
    prevOptionValuesRef.current = optionValuesKey;
    if (!changed) return; // first load or identical set → never clear
    const present = optionsQuery.data.some((o) => String(o.value) === String(value));
    if (value !== undefined && value !== '' && !present) onChange(undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [optionValuesKey]);

  // Expression mode: the value comes from a previous step (or the user opted in),
  // or a dependency is itself an expression. Offer an expression input instead of
  // a dropdown that cannot be resolved.
  if (exprMode) {
    return (
      <div className="space-y-1">
        <ExpressionInput
          value={typeof value === 'string' ? value : ''}
          onChange={(v) => {
            onChange(v === '' ? undefined : v);
          }}
          upstream={upstream}
          samples={samples}
          placeholder="{{ steps.… }} or a literal value"
          invalid={!!error}
        />
        {depsHaveExpression ? (
          <p className="text-xs text-muted-foreground">
            A field this depends on uses an expression, so options can’t be listed here. Enter a
            value or an expression.
          </p>
        ) : (
          <button
            type="button"
            className="text-xs text-muted-foreground underline"
            onClick={() => {
              setManualMode(false);
              if (valueIsExpression) onChange(undefined);
            }}
          >
            Pick from list instead
          </button>
        )}
        {error ? <p className="text-xs text-destructive">{error}</p> : null}
      </div>
    );
  }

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
      <button
        type="button"
        className="text-xs text-muted-foreground underline"
        onClick={() => {
          setManualMode(true);
        }}
      >
        Use a value from a previous step
      </button>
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
                : 'Check your connection and try again.'}
          </p>
          <button
            type="button"
            className="mt-1 underline"
            onClick={() => {
              void optionsQuery.refetch();
            }}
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
  return (
    (m.includes('401') || m.includes('unauthorized') || m.includes('unauthenticated')) &&
    !m.includes('csrf') &&
    !m.includes('rate limit')
  );
}

function coerceEnum(s: string, options: unknown[] | undefined): unknown {
  if (!options) return s;
  for (const opt of options) {
    if (String(opt) === s) return opt;
  }
  return s;
}

/**
 * Turn a raw enum token into a readable label when the unit didn't supply one
 * (e.g. `starts_with` → "Starts with", `add` → "Add"). Sentence-case so it reads
 * naturally to a non-technical user rather than as a code identifier.
 */
function humanizeToken(v: string): string {
  const spaced = v.replace(/[_-]+/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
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
