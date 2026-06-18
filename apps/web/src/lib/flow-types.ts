/**
 * Shared flow-builder types — kept here so they don't drift between page,
 * rail, picker, drawer and form components.
 */

export interface UnitMeta {
  packKey: string;
  packVersion: string;
  packDisplayName: string;
  unitKey: string;
  displayName: string;
  description?: string;
  category: string;
  defaultVersion: number;
  /** Unit/pack icon URL (relative path or absolute). */
  iconUrl?: string;
}

/** One choice in a dynamic dropdown (from a unit's loadOptions). */
export interface OptionItem {
  label: string;
  value: string | number | boolean;
}

export interface UnitsCatalog {
  packs: { key: string; version: string; displayName: string }[];
  units: UnitMeta[];
}

/** Mirror of `JSON Schema (Draft 2020-12)` shape we actually consume. */
export interface JsonSchemaNode {
  type?: 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'null';
  title?: string;
  description?: string;
  default?: unknown;
  enum?: unknown[];
  format?: string;
  /** Secret/credential field — rendered as a masked password input. */
  writeOnly?: boolean;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  properties?: Record<string, JsonSchemaNode>;
  required?: string[];
  additionalProperties?: boolean | JsonSchemaNode;
  items?: JsonSchemaNode;
  anyOf?: JsonSchemaNode[];
  oneOf?: JsonSchemaNode[];
  allOf?: JsonSchemaNode[];
  /** Extension: leaf field accepts `{{ steps.X.output.Y }}` expressions. */
  'x-ncb-expression'?: boolean;
  /** Extension: field's options load live from the provider (dynamic dropdown). */
  'x-ncb-dynamic-options'?: boolean;
  /**
   * Extension: plain-language metadata for an enum's choices, so non-technical
   * users see a friendly label and an explanation of the selected option rather
   * than a raw token like `modulo`.
   */
  'x-ncb-enum-options'?: { value: unknown; label?: string; description?: string }[];
}

export interface UnitDetail extends UnitMeta {
  unitVersion: number;
  inputSchema: JsonSchemaNode;
  outputSchema: JsonSchemaNode;
  /** Set when the unit declares `auth: { type, required }`. */
  auth: { type: string; required: boolean } | null;
  /** Label for the event-type dropdown in the Setup step (platform's own terminology). */
  setupEventLabel: string | null;
  /** Unit-declared default retry policy for its step (null when the unit declares none). */
  retry?: RetryPolicyDraft | null;
  /** Set when this metadata describes a trigger — which kind of trigger it is. */
  triggerType?: 'webhook' | 'schedule' | 'manual' | 'polling';
}

/** Per-step retry policy (unit default or flow-author override). */
export interface RetryPolicyDraft {
  maxAttempts: number;
  backoffMs?: number;
}

/** Connection row as returned by `/api/connections` (no credential blob). */
export interface ConnectionRow {
  id: string;
  packKey: string;
  authType: string;
  name: string;
  status: string;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

/** Provider account label (e.g. "Jane (jane@x.com)") if captured, else the user-given name. */
export function connectionLabel(c: { name: string; metadata: Record<string, unknown> }): string {
  const al = c.metadata?.accountLabel;
  return typeof al === 'string' && al.trim() ? al : c.name;
}

/** Per-pack auth options exposed by `/api/connections/auth/:packKey`. */
export interface PackAuthOptions {
  packKey: string;
  oauthProviders: { key: string; displayName: string; scopes: readonly string[] }[];
  authSchemes: {
    key: string;
    displayName: string;
    type: 'apikey' | 'basic' | 'custom-header' | 'hmac' | 'sigv4';
    description?: string;
    fieldsSchema: JsonSchemaNode;
  }[];
}

export interface FlowSummary {
  id: string;
  name: string;
  status: string;
  projectId: string;
  createdAt: string;
}
export interface FlowVersion {
  id: string;
  version: number;
  status: string;
  publishedAt: string | null;
  createdAt: string;
  graph?: {
    startNodeId: string;
    nodes: SerializedGraphNode[];
  };
}

/** A node as stored in the version graph JSON. */
export interface SerializedGraphNode {
  id: string;
  packKey: string;
  packVersion: string;
  unitKey: string;
  unitVersion?: number;
  displayName?: string;
  category?: string;
  connectionId?: string;
  inputs: Record<string, unknown>;
  next?: string;
  retry?: RetryPolicyDraft;
  onError?: 'halt' | 'continue';
  branches?: {
    executionType: 'first_match' | 'all_match';
    paths: {
      id: string;
      name: string;
      /** OR groups (AND within each). Primary model — must round-trip. */
      conditionGroups?: ConditionGroupDraft[];
      /** Legacy flat AND conditions, kept for backwards compat. */
      conditions: BranchConditionDraft[];
      nodes: SerializedGraphNode[];
    }[];
  };
}
export interface FlowDeployment {
  id: string;
  env: 'test' | 'live';
  flowVersionId: string;
  deployedAt: string;
}
export interface FlowResponse {
  flow: FlowSummary;
  versions: FlowVersion[];
  deployments: FlowDeployment[];
}

/** Branch condition: value <operator> compareTo */
export interface BranchConditionDraft {
  value: unknown;
  operator:
    | 'equals'
    | 'not_equals'
    | 'greater_than'
    | 'less_than'
    | 'greater_than_or_equals'
    | 'less_than_or_equals'
    | 'contains'
    | 'not_contains'
    | 'starts_with'
    | 'ends_with'
    | 'one_of'
    | 'not_one_of'
    | 'matches_regex'
    | 'not_matches_regex'
    | 'is_empty'
    | 'is_not_empty'
    | 'is_true'
    | 'is_false';
  compareTo?: unknown;
}

/** A group of conditions (ANDed together). Multiple groups are ORed. */
export interface ConditionGroupDraft {
  id: string;
  conditions: BranchConditionDraft[];
}

/** A branch path within a router node. */
export interface BranchPathDraft {
  id: string;
  name: string;
  /** New: OR groups. If present, used instead of flat conditions[]. */
  conditionGroups?: ConditionGroupDraft[];
  /** Legacy flat AND conditions (backwards compat). */
  conditions: BranchConditionDraft[];
  nodes: NodeDraft[];
}

/** Router configuration on a node. */
export interface BranchesDraft {
  executionType: 'first_match' | 'all_match';
  paths: BranchPathDraft[];
}

export interface NodeDraft {
  id: string;
  packKey: string;
  packVersion: string;
  unitKey: string;
  unitVersion?: number;
  displayName: string;
  packDisplayName: string;
  category: string;
  description?: string;
  /** Form values, keyed by input path. Stored as JSON-able object. */
  inputs: Record<string, unknown>;
  /** Optional credential binding (Connection.id). */
  connectionId?: string;
  /** Present when this node is a router (conditional branch). */
  branches?: BranchesDraft;
  /** Flow-author override of the unit's default retry policy for this step. */
  retry?: RetryPolicyDraft;
  /** On failure after retries: 'halt' (default) stops the run; 'continue' exposes the error so a router can branch. */
  onError?: 'halt' | 'continue';
}

export interface TestSample {
  output: unknown;
  capturedAt: string;
  updatedAt: string;
}

export type TestStatus = 'untested' | 'success' | 'error';

// ─── Inline test-run (whole-flow) projection ─────────────────────────────────

export type RunStatus = 'queued' | 'running' | 'succeeded' | 'failed';
export type StepStatus = 'pending' | 'running' | 'succeeded' | 'failed';

export interface RunStepResult {
  nodeId: string;
  attempt: number;
  packKey: string;
  packVersion: string;
  unitKey: string;
  unitVersion: number;
  status: StepStatus;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  input: unknown;
  output: unknown;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface RunResult {
  status: RunStatus;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  taskCount: number;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface InlineRunResponse {
  runId: string;
  run: RunResult;
  steps: RunStepResult[];
  events: unknown[];
}
