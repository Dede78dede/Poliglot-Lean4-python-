export interface ProviderConfig {
  providerId: string;
  name: string;
  endpoint?: string;
  defaultModel: string;
  rateLimitRpm?: number;
  priority: number;
  secretRef?: string;
  enabled: boolean;
}

export interface PolyglotConfigExport {
  version: '1.0.0';
  exportedAt: string;
  checksum?: string;
  providers: ProviderConfig[];
  resourceProfile: 'lite' | 'standard' | 'full';
}

function validateProviderConfig(raw: unknown): { success: true; data: ProviderConfig } | { success: false; error: Error } {
  if (typeof raw !== 'object' || raw === null) return { success: false, error: new Error('Expected object') };
  const r = raw as Record<string, unknown>;
  if (typeof r.providerId !== 'string' || r.providerId.length < 1) return { success: false, error: new Error('providerId invalid') };
  if (typeof r.name !== 'string' || r.name.length < 1) return { success: false, error: new Error('name invalid') };
  if (r.endpoint !== undefined) {
    if (typeof r.endpoint !== 'string') return { success: false, error: new Error('endpoint invalid') };
    try { new URL(r.endpoint); } catch { return { success: false, error: new Error('endpoint invalid URL') }; }
  }
  if (typeof r.defaultModel !== 'string' || r.defaultModel.length < 1) return { success: false, error: new Error('defaultModel invalid') };
  if (r.rateLimitRpm !== undefined && (typeof r.rateLimitRpm !== 'number' || !Number.isInteger(r.rateLimitRpm) || r.rateLimitRpm <= 0)) {
    return { success: false, error: new Error('rateLimitRpm invalid') };
  }
  if (typeof r.priority !== 'number' || !Number.isInteger(r.priority) || r.priority < 1 || r.priority > 100) {
    return { success: false, error: new Error('priority invalid') };
  }
  if (r.secretRef !== undefined && typeof r.secretRef !== 'string') return { success: false, error: new Error('secretRef invalid') };
  if (r.enabled !== undefined && typeof r.enabled !== 'boolean') return { success: false, error: new Error('enabled invalid') };
  return {
    success: true,
    data: {
      providerId: r.providerId,
      name: r.name,
      ...(r.endpoint !== undefined ? { endpoint: r.endpoint } : {}),
      defaultModel: r.defaultModel,
      ...(r.rateLimitRpm !== undefined ? { rateLimitRpm: r.rateLimitRpm } : {}),
      priority: r.priority,
      ...(r.secretRef !== undefined ? { secretRef: r.secretRef } : {}),
      enabled: r.enabled ?? true,
    },
  };
}

function validateConfigExport(raw: unknown): { success: true; data: PolyglotConfigExport } | { success: false; error: Error } {
  if (typeof raw !== 'object' || raw === null) return { success: false, error: new Error('Expected object') };
  const r = raw as Record<string, unknown>;
  if (r.version !== '1.0.0' || typeof r.exportedAt !== 'string' || !Array.isArray(r.providers)) {
    return { success: false, error: new Error('Invalid config export header') };
  }
  if (r.checksum !== undefined && typeof r.checksum !== 'string') return { success: false, error: new Error('checksum invalid') };
  const rp = r.resourceProfile ?? 'standard';
  if (rp !== 'lite' && rp !== 'standard' && rp !== 'full') return { success: false, error: new Error('resourceProfile invalid') };
  const providers: ProviderConfig[] = [];
  for (const p of r.providers) {
    const res = validateProviderConfig(p);
    if (!res.success) return res;
    providers.push(res.data);
  }
  return {
    success: true,
    data: {
      version: '1.0.0',
      exportedAt: r.exportedAt,
      ...(r.checksum !== undefined ? { checksum: r.checksum } : {}),
      providers,
      resourceProfile: rp,
    },
  };
}

export const ProviderConfigSchema = {
  safeParse: validateProviderConfig,
  parse: (raw: unknown): ProviderConfig => {
    const res = validateProviderConfig(raw);
    if (!res.success) throw res.error;
    return res.data;
  },
};

export const PolyglotConfigExportSchema = {
  safeParse: validateConfigExport,
  parse: (raw: unknown): PolyglotConfigExport => {
    const res = validateConfigExport(raw);
    if (!res.success) throw res.error;
    return res.data;
  },
};

export const DEFAULT_PROVIDER_CONFIGS: readonly ProviderConfig[] = [
  {
    providerId: 'nvidia-nim',
    name: 'NVIDIA NIM',
    endpoint: 'https://integrate.api.nvidia.com/v1',
    defaultModel: 'meta/llama-3.3-70b-instruct',
    rateLimitRpm: 40,
    priority: 1,
    enabled: true,
  },
  {
    providerId: 'groq',
    name: 'Groq Cloud',
    endpoint: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    rateLimitRpm: 30,
    priority: 2,
    enabled: true,
  },
  {
    providerId: 'cerebras',
    name: 'Cerebras Inference',
    endpoint: 'https://api.cerebras.ai/v1',
    defaultModel: 'llama3.3-70b',
    rateLimitRpm: 30,
    priority: 3,
    enabled: true,
  },
  {
    providerId: 'gemini',
    name: 'Google Gemini',
    endpoint: 'https://generativelanguage.googleapis.com',
    defaultModel: 'gemini-2.5-flash',
    rateLimitRpm: 15,
    priority: 4,
    enabled: true,
  },
  {
    providerId: 'openrouter',
    name: 'OpenRouter Free Tier',
    endpoint: 'https://openrouter.ai/api/v1',
    defaultModel: 'meta-llama/llama-3.3-70b-instruct:free',
    rateLimitRpm: 20,
    priority: 5,
    enabled: true,
  },
  {
    providerId: 'mistral',
    name: 'Mistral Free Experiment',
    endpoint: 'https://api.mistral.ai/v1',
    defaultModel: 'codestral-latest',
    rateLimitRpm: 10,
    priority: 6,
    enabled: true,
  },
];

export class ConfigRepository {
  private readonly configs = new Map<string, ProviderConfig>();
  private readonly storageKey = 'polyglot_provider_configs_v1';

  constructor() {
    this.loadFromStorage();
  }

  private loadFromStorage(): void {
    if (typeof localStorage !== 'undefined') {
      try {
        const raw = localStorage.getItem(this.storageKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            for (const item of parsed) {
              const validated = ProviderConfigSchema.safeParse(item);
              if (validated.success) {
                this.configs.set(validated.data.providerId, validated.data);
              }
            }
          }
        }
      } catch {
        // fallback to defaults
      }
    }

    if (this.configs.size === 0) {
      for (const d of DEFAULT_PROVIDER_CONFIGS) {
        this.configs.set(d.providerId, d);
      }
    }
  }

  private save(): void {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(this.storageKey, JSON.stringify(Array.from(this.configs.values())));
    }
  }

  public listConfigs(): readonly ProviderConfig[] {
    return Array.from(this.configs.values());
  }

  public getConfig(providerId: string): ProviderConfig | undefined {
    return this.configs.get(providerId);
  }

  public setConfig(config: ProviderConfig): void {
    const validated = ProviderConfigSchema.parse(config);
    this.configs.set(validated.providerId, validated);
    this.save();
  }

  /**
   * Exports provider configurations WITHOUT any secrets.
   */
  public exportConfig(resourceProfile: 'lite' | 'standard' | 'full' = 'standard'): PolyglotConfigExport {
    const sanitizedProviders = Array.from(this.configs.values()).map((p) => {
      // Ensure no raw secret key could ever be exported
      const { secretRef, ...rest } = p;
      return {
        ...rest,
        ...(secretRef ? { secretRef } : {}),
      };
    });

    return {
      version: '1.0.0',
      exportedAt: new Date().toISOString(),
      providers: sanitizedProviders,
      resourceProfile,
    };
  }

  /**
   * Validates and imports a JSON configuration.
   */
  public importConfig(jsonPayload: unknown): { readonly success: boolean; readonly count: number; readonly error?: string } {
    const validation = PolyglotConfigExportSchema.safeParse(jsonPayload);
    if (!validation.success) {
      return {
        success: false,
        count: 0,
        error: `Schema validation failed: ${validation.error.message}`,
      };
    }

    let count = 0;
    for (const p of validation.data.providers) {
      this.configs.set(p.providerId, p);
      count++;
    }
    this.save();
    return { success: true, count };
  }
}

export const configRepository = new ConfigRepository();
