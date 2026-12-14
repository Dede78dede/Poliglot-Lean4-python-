import type { McpToolPermission } from './mcp-server-registry';

export interface McpServerToolSummary {
  readonly name: string;
  readonly description: string;
  readonly permission: McpToolPermission;
  readonly inputSchema: Record<string, unknown>;
}

export const MCP_SERVER_TOOL_CATALOG: readonly McpServerToolSummary[] = Object.freeze([
  {
    name: 'polyglot_list_commands',
    description: 'Lists all 62 registered commands with category and keybinding in Polyglot Code Studio',
    permission: 'safe',
    inputSchema: { type: 'object', additionalProperties: false, properties: { category: { type: 'string' } } },
  },
  {
    name: 'polyglot_get_context_keys',
    description: 'Retrieves all 28 context keys with current boolean/string values',
    permission: 'safe',
    inputSchema: { type: 'object', additionalProperties: false, properties: { keys: { type: 'array', items: { type: 'string' } } } },
  },
  {
    name: 'polyglot_get_proof_automation_status',
    description: 'Inspects status and availability of Duper, AXLE, Pantograph, Leanstral, and Kernel verifier',
    permission: 'safe',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'polyglot_get_project_manifest',
    description: 'Generates RO-Crate 1.3 JSON-LD research software and proof manifest',
    permission: 'safe',
    inputSchema: { type: 'object', additionalProperties: false, properties: { projectName: { type: 'string' } } },
  },
  {
    name: 'polyglot_get_bibliography',
    description: 'Exports the project CSL-JSON bibliography or formatted citations',
    permission: 'safe',
    inputSchema: { type: 'object', additionalProperties: false, properties: { style: { type: 'string', enum: ['ieee', 'apa', 'nature', 'ams'] } } },
  },
  {
    name: 'polyglot_search_workspace',
    description: 'Full-text BM25 token search across workspace Lean and Python files',
    permission: 'safe',
    inputSchema: { type: 'object', additionalProperties: false, required: ['query'], properties: { query: { type: 'string' } } },
  },
  {
    name: 'polyglot_get_blueprint',
    description: 'Retrieves Blueprint DAG nodes and dependency edges',
    permission: 'safe',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'polyglot_apply_autocorrect',
    description: 'Performs L1-L5 auto-correction; returns proposal diff. Two-phase commit: requires confirmationToken to apply.',
    permission: 'confirm',
    inputSchema: { type: 'object', additionalProperties: false, required: ['filePath', 'code'], properties: { filePath: { type: 'string' }, code: { type: 'string' }, confirmationToken: { type: 'string' } } },
  },
  {
    name: 'polyglot_suggest_tactic',
    description: 'AI tactic suggestion using active provider (Leanstral 1.5, AXLE, or local heuristic)',
    permission: 'safe',
    inputSchema: { type: 'object', additionalProperties: false, required: ['goal'], properties: { goal: { type: 'string' } } },
  },
  {
    name: 'polyglot_propose_proof',
    description: 'Automated proof generation via Duper/Pantograph. Returns proposal; requires confirmationToken to insert into file.',
    permission: 'confirm',
    inputSchema: { type: 'object', additionalProperties: false, required: ['theoremName', 'goal'], properties: { theoremName: { type: 'string' }, goal: { type: 'string' }, confirmationToken: { type: 'string' } } },
  },
  {
    name: 'polyglot_probe_tactic',
    description: 'Speculatively evaluates a Lean 4 tactic using lean-beam MCP broker without mutating workspace files.',
    permission: 'safe',
    inputSchema: { type: 'object', additionalProperties: false, required: ['path', 'version', 'line', 'character', 'text'], properties: { path: { type: 'string' }, version: { type: 'number' }, line: { type: 'number' }, character: { type: 'number' }, text: { type: 'string' } } },
  },
]);
