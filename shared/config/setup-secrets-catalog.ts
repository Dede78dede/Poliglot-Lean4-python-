/**
 * Canonical Setup & Secrets Catalog (Shared Client + Server)
 *
 * Single source of truth describing environment variables, external API key
 * consoles (with verified official URLs and pricing tiers), and internal
 * cryptographic secrets generated locally.
 *
 * Security Invariant:
 * Contains ZERO secret values, prefixes, or hardcoded tokens.
 */

export type SetupSecretCategory = 'ai' | 'integration' | 'security' | 'runner';

export type SetupSecretRequirement = 'production' | 'optional' | 'self-hosted';

export type SetupSecretPricing =
  | 'free-tier'
  | 'free'
  | 'paid'
  | 'generate-locally';

export interface SetupSecretDescriptor {
  readonly envVar: string;
  readonly providerId?: string;
  readonly label: string;
  readonly description: string;
  readonly category: SetupSecretCategory;
  readonly requirement: SetupSecretRequirement;
  readonly pricing: SetupSecretPricing;
  readonly officialUrl?: string;
  readonly officialUrlLabel?: string;
  readonly cliGenerateCommand?: string;
  readonly minLength?: number;
  readonly whereToSet: string;
}

export const SETUP_SECRETS_CATALOG: readonly SetupSecretDescriptor[] = [
  {
    envVar: 'GEMINI_API_KEY',
    providerId: 'gemini',
    label: 'Google Gemini API',
    description:
      'Chiave server-side per la chat e i suggerimenti AI tramite proxy backend (/api/v1/chat).',
    category: 'ai',
    requirement: 'optional',
    pricing: 'free-tier',
    officialUrl: 'https://aistudio.google.com/',
    officialUrlLabel: 'Google AI Studio',
    whereToSet: 'Settings -> Secrets oppure file .env del server (mai nel codice client)',
  },
  {
    envVar: 'GROQ_API_KEY',
    providerId: 'groq',
    label: 'Groq Cloud LPU',
    description: 'Inferenza rapida a bassa latenza per modelli open-weight.',
    category: 'ai',
    requirement: 'optional',
    pricing: 'free-tier',
    officialUrl: 'https://console.groq.com',
    officialUrlLabel: 'Groq Console',
    whereToSet: 'Settings -> Secrets oppure file .env del server',
  },
  {
    envVar: 'CEREBRAS_API_KEY',
    providerId: 'cerebras',
    label: 'Cerebras Inference',
    description: 'Motore ad alta velocità per completamento codice e ragionamento.',
    category: 'ai',
    requirement: 'optional',
    pricing: 'free-tier',
    officialUrl: 'https://cloud.cerebras.ai',
    officialUrlLabel: 'Cerebras Cloud',
    whereToSet: 'Settings -> Secrets oppure file .env del server',
  },
  {
    envVar: 'OPENROUTER_API_KEY',
    providerId: 'openrouter',
    label: 'OpenRouter',
    description: 'Router unificato con modelli gratuiti e a pagamento.',
    category: 'ai',
    requirement: 'optional',
    pricing: 'free-tier',
    officialUrl: 'https://openrouter.ai/settings/keys',
    officialUrlLabel: 'OpenRouter Keys',
    whereToSet: 'Settings -> Secrets oppure file .env del server',
  },
  {
    envVar: 'NVIDIA_API_KEY',
    providerId: 'nvidia-nim',
    label: 'NVIDIA NIM',
    description: 'Endpoint ospitati Llama, Mixtral e Nemotron con quota gratuita per sviluppatori.',
    category: 'ai',
    requirement: 'optional',
    pricing: 'free-tier',
    officialUrl: 'https://build.nvidia.com',
    officialUrlLabel: 'NVIDIA Build',
    whereToSet: 'Settings -> Secrets oppure file .env del server',
  },
  {
    envVar: 'MISTRAL_API_KEY',
    providerId: 'mistral',
    label: 'Mistral AI / Codestral',
    description: 'Modelli Mistral e Codestral per analisi codice e bozze di dimostrazioni.',
    category: 'ai',
    requirement: 'optional',
    pricing: 'free-tier',
    officialUrl: 'https://console.mistral.ai',
    officialUrlLabel: 'Mistral Console',
    whereToSet: 'Settings -> Secrets oppure file .env del server',
  },
  {
    envVar: 'OPENAI_API_KEY',
    providerId: 'openai',
    label: 'OpenAI Platform',
    description: 'Modelli GPT e serie reasoning a consumo.',
    category: 'ai',
    requirement: 'optional',
    pricing: 'paid',
    officialUrl: 'https://platform.openai.com/api-keys',
    officialUrlLabel: 'OpenAI API Keys',
    whereToSet: 'Settings -> Secrets oppure file .env del server',
  },
  {
    envVar: 'ANTHROPIC_API_KEY',
    providerId: 'anthropic',
    label: 'Anthropic Claude',
    description: 'Modelli Claude per ragionamento esteso e revisione formale.',
    category: 'ai',
    requirement: 'optional',
    pricing: 'paid',
    officialUrl: 'https://console.anthropic.com',
    officialUrlLabel: 'Anthropic Console',
    whereToSet: 'Settings -> Secrets oppure file .env del server',
  },
  {
    envVar: 'DEEPSEEK_API_KEY',
    providerId: 'deepseek',
    label: 'DeepSeek Platform',
    description: 'Modelli DeepSeek V3 / R1 per codice e matematica.',
    category: 'ai',
    requirement: 'optional',
    pricing: 'paid',
    officialUrl: 'https://platform.deepseek.com/api_keys',
    officialUrlLabel: 'DeepSeek API Keys',
    whereToSet: 'Settings -> Secrets oppure file .env del server',
  },
  {
    envVar: 'KIMI_API_KEY',
    providerId: 'kimi',
    label: 'Moonshot Kimi',
    description: 'Accesso API ai modelli Moonshot Kimi.',
    category: 'ai',
    requirement: 'optional',
    pricing: 'paid',
    officialUrl: 'https://platform.kimi.ai',
    officialUrlLabel: 'Kimi Platform',
    whereToSet: 'Settings -> Secrets oppure file .env del server',
  },
  {
    envVar: 'MINIMAX_API_KEY',
    providerId: 'minimax',
    label: 'MiniMax',
    description: 'Accesso API ai modelli MiniMax.',
    category: 'ai',
    requirement: 'optional',
    pricing: 'paid',
    officialUrl: 'https://platform.minimax.io',
    officialUrlLabel: 'MiniMax Platform',
    whereToSet: 'Settings -> Secrets oppure file .env del server',
  },
  {
    envVar: 'GITHUB_CLIENT_ID',
    label: 'GitHub OAuth App Client ID',
    description:
      'Abilita il login GitHub Device Flow per sincronizzare repository senza gestire segreti server.',
    category: 'integration',
    requirement: 'optional',
    pricing: 'free',
    officialUrl: 'https://github.com/settings/developers',
    officialUrlLabel: 'GitHub Developer Settings',
    whereToSet: 'Settings -> Secrets oppure file .env del server',
  },
  {
    envVar: 'AXLE_API_KEY',
    providerId: 'axle',
    label: 'AXLE Formal Cloud Key',
    description:
      'Chiave opzionale per istanza remota AXLE (impostare anche AXLE_API_URL se self-hosted).',
    category: 'integration',
    requirement: 'optional',
    pricing: 'paid',
    whereToSet: 'Settings -> Secrets oppure file .env del server',
  },
] as const;

export function getSetupSecretByProviderId(
  providerId: string,
): SetupSecretDescriptor | undefined {
  return SETUP_SECRETS_CATALOG.find((item) => item.providerId === providerId);
}

/**
 * Generates a clean, zero-secret `.env` starter template ready for
 * distribution or self-hosted deployments.
 */
export function buildCleanEnvTemplate(
  extraDescriptors: readonly SetupSecretDescriptor[] = [],
): string {
  const combined: readonly SetupSecretDescriptor[] = [...SETUP_SECRETS_CATALOG, ...extraDescriptors];
  const lines: string[] = [
    '# Polyglot Code Studio — Clean Distribution Environment Template',
    '# Never commit a filled .env file or real API keys to source control.',
    '# Copy this file to .env and configure only the variables you need.',
    '# Generate internal server secrets locally with: openssl rand -hex 32',
    '',
  ];

  const sections: ReadonlyArray<{ category: SetupSecretCategory; heading: string }> = [
    { category: 'ai', heading: 'AI Provider API Keys (Server-Side Only)' },
    { category: 'integration', heading: 'External Integrations' },
    { category: 'security', heading: 'Internal Security Secrets (Generate Locally)' },
    { category: 'runner', heading: 'Isolated Runner Tokens (Production / Self-Hosted)' },
  ];

  for (const section of sections) {
    const items = combined.filter((item) => item.category === section.category);
    if (items.length === 0) continue;
    lines.push(`# --- ${section.heading} ---`);
    for (const item of items) {
      lines.push(`# ${item.label}: ${item.description}`);
      if (item.officialUrl) {
        lines.push(`# Console: ${item.officialUrl}`);
      } else if (item.cliGenerateCommand) {
        lines.push(`# Generate: ${item.cliGenerateCommand}`);
      }
      lines.push(`${item.envVar}=`);
      lines.push('');
    }
  }

  return lines.join('\n');
}

/**
 * Generates a cryptographically strong random hex string strictly inside the
 * local browser or Node runtime. Never transmits the generated value.
 */
export function generateLocalSecretHex(byteLength = 32): string {
  const safeLength = Math.max(16, Math.min(64, Math.floor(byteLength)));
  const bytes = new Uint8Array(safeLength);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    throw new Error('Secure WebCrypto random source is unavailable in this runtime.');
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface SecretReadinessEntry {
  readonly envVar: string;
  readonly configured: boolean;
  readonly category: SetupSecretCategory;
  readonly requirement: SetupSecretRequirement;
  readonly descriptor?: SetupSecretDescriptor;
}
