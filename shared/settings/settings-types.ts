/**
 * Settings Types & Contracts (Canonical Shared Layer)
 */

export type SettingsCategory =
  | 'editor'
  | 'appearance'
  | 'runtime'
  | 'providers'
  | 'flags'
  | 'mcp'
  | 'toolchain'
  | 'keybindings'
  | 'chat'
  | 'memory'
  | 'privacy'
  | 'advanced';

export interface EditorSettings {
  fontSize: number;
  tabSize: number;
  wordWrap: 'on' | 'off' | 'wordWrapColumn';
  minimap: boolean;
  lineNumbers: 'on' | 'off' | 'relative';
  renderWhitespace: 'none' | 'boundary' | 'selection' | 'all';
  bracketPairColorization: boolean;
  stickyScroll: boolean;
  formatOnSave: boolean;
  autoSaveDelay: number;
}

export interface AppearanceSettings {
  theme: 'dark' | 'light' | 'high-contrast' | 'system';
  accentColor: string;
  activityBarSize: 'default' | 'compact';
  sidePanelPosition: 'left' | 'right';
  workspaceMode?: 'core' | 'lab';
}

export interface RuntimeSettings {
  pyodideVersion: string;
  defaultLeanToolchain: string;
  containerHealthCheckIntervalMs: number;
  idleTimeoutMinutes: number;
  memoryLimitMb: number;
}

export interface AiProviderConfig {
  id: string;
  enabled: boolean;
  apiKey?: string;
  defaultModel: string;
  priorityOrder: number;
}

export interface McpSettings {
  serverEnabled: boolean;
  httpTransportEnabled: boolean;
  bearerToken: string;
  toolSearchEnabled: boolean;
  gateway: 'none' | 'litellm' | 'agentgateway';
}

export interface ChatSettings {
  defaultProvider: string;
  systemPrompt: string;
  maxToolCalls: number;
  maxFileEdits: number;
  streamingEnabled: boolean;
  sessionRetentionDays: number;
  autoArchiveEnabled: boolean;
  autoArchiveIdleHours: number;
}

export interface PrivacySettings {
  telemetryEnabled: boolean;
  localOnlyNoticeAcknowledged: boolean;
}

export interface AdvancedSettings {
  debugMode: boolean;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  enableCorrelationHeaders: boolean;
}

export interface PolyglotSettings {
  editor: EditorSettings;
  appearance: AppearanceSettings;
  runtime: RuntimeSettings;
  providers: Record<string, AiProviderConfig>;
  flags: Record<string, boolean>;
  mcp: McpSettings;
  chat: ChatSettings;
  privacy: PrivacySettings;
  advanced: AdvancedSettings;
}

export const SETTINGS_MASKED_SECRET_PLACEHOLDER = '••••••••' as const;

export const DEFAULT_SETTINGS: Readonly<PolyglotSettings> = Object.freeze({
  editor: {
    fontSize: 14,
    tabSize: 2,
    wordWrap: 'on' as const,
    minimap: true,
    lineNumbers: 'on' as const,
    renderWhitespace: 'selection' as const,
    bracketPairColorization: true,
    stickyScroll: true,
    formatOnSave: true,
    autoSaveDelay: 1000,
  },
  appearance: {
    theme: 'dark' as const,
    accentColor: '#3b82f6',
    activityBarSize: 'default' as const,
    sidePanelPosition: 'left' as const,
    workspaceMode: 'core' as const,
  },
  runtime: {
    pyodideVersion: '0.27.2',
    defaultLeanToolchain: 'v4.35.0-rc4',
    containerHealthCheckIntervalMs: 15000,
    idleTimeoutMinutes: 60,
    memoryLimitMb: 1024,
  },
  providers: {
    gemini: { id: 'gemini', enabled: true, defaultModel: 'gemini-4-hydrogen', priorityOrder: 1 },
    'nvidia-nim': { id: 'nvidia-nim', enabled: true, defaultModel: 'meta/llama-3.3-70b-instruct', priorityOrder: 2 },
    groq: { id: 'groq', enabled: true, defaultModel: 'llama-3.3-70b-versatile', priorityOrder: 3 },
    cerebras: { id: 'cerebras', enabled: true, defaultModel: 'llama3.1-70b', priorityOrder: 4 },
    mistral: { id: 'mistral', enabled: true, defaultModel: 'codestral-latest', priorityOrder: 5 },
    openrouter: { id: 'openrouter', enabled: true, defaultModel: 'deepseek/deepseek-r1:free', priorityOrder: 6 },
    anthropic: { id: 'anthropic', enabled: true, defaultModel: 'claude-3-7-sonnet', priorityOrder: 7 },
    openai: { id: 'openai', enabled: true, defaultModel: 'gpt-4.5-preview', priorityOrder: 8 },
    deepseek: { id: 'deepseek', enabled: true, defaultModel: 'deepseek-chat', priorityOrder: 9 },
    kimi: { id: 'kimi', enabled: true, defaultModel: 'moonshot-v1-8k', priorityOrder: 10 },
    minimax: { id: 'minimax', enabled: true, defaultModel: 'MiniMax-Text-01', priorityOrder: 11 },
    leanstral: { id: 'leanstral', enabled: true, defaultModel: 'leanstral-1.5', priorityOrder: 12 },
    axle: { id: 'axle', enabled: true, defaultModel: 'axle-prover-v2', priorityOrder: 13 },
    'no-ai': { id: 'no-ai', enabled: true, defaultModel: 'local-heuristic-prover', priorityOrder: 14 },
  },
  flags: {},
  mcp: {
    serverEnabled: true,
    httpTransportEnabled: false,
    bearerToken: '',
    toolSearchEnabled: false,
    gateway: 'none' as const,
  },
  chat: {
    defaultProvider: 'gemini',
    systemPrompt:
      'You are Polyglot Code Studio Assistant. Assist with Lean 4 formal proofs and Python algorithms. When the user asks to test a tactic without applying it, use polyglot_probe_tactic. It returns goals before and after, without mutating the file. Do not confuse a successful probe with a kernel-verified proof — only SEAL_KERNEL_VERIFIED_TIER5 certifies.',
    maxToolCalls: 50,
    maxFileEdits: 10,
    streamingEnabled: true,
    sessionRetentionDays: 30,
    autoArchiveEnabled: true,
    autoArchiveIdleHours: 24,
  },
  privacy: {
    telemetryEnabled: false,
    localOnlyNoticeAcknowledged: true,
  },
  advanced: {
    debugMode: false,
    logLevel: 'info' as const,
    enableCorrelationHeaders: true,
  },
});
