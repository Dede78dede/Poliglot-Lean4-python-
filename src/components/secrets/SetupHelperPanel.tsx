import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  EyeOff,
  KeyRound,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import {
  SETUP_SECRETS_CATALOG,
  buildCleanEnvTemplate,
  generateLocalSecretHex,
  type SecretReadinessEntry,
  type SetupSecretCategory,
  type SetupSecretDescriptor,
  type SetupSecretPricing,
} from '../../../shared/config/setup-secrets-catalog';
import { authorizedFetch } from '../../services/auth/api-client';
import { useOptionalAuthContext } from '../../context/AuthContext';

type FilterOption = 'all' | SetupSecretCategory;

const FILTER_TABS: ReadonlyArray<{ readonly id: FilterOption; readonly label: string }> = [
  { id: 'all', label: 'Tutti' },
  { id: 'ai', label: 'AI Provider' },
  { id: 'security', label: 'Sicurezza' },
  { id: 'runner', label: 'Runner' },
  { id: 'integration', label: 'Integrazioni' },
];

const PRICING_LABEL: Record<SetupSecretPricing, string> = {
  'free-tier': 'Piano gratuito disponibile',
  free: 'Gratuito',
  paid: 'A pagamento',
  'generate-locally': 'Genera localmente',
};

const REQUIREMENT_LABEL = {
  production: 'Obbligatorio in produzione',
  'self-hosted': 'Per deploy self-hosted',
  optional: 'Opzionale',
} as const;

interface ParsedReadiness {
  readonly readiness: Record<string, boolean>;
  readonly extras: SetupSecretDescriptor[];
}

function parseSecretsReadinessPayload(payload: {
  ok?: boolean;
  value?: { entries?: readonly SecretReadinessEntry[] };
}): ParsedReadiness | null {
  if (!payload.ok || !Array.isArray(payload.value?.entries)) {
    return null;
  }
  const readiness: Record<string, boolean> = {};
  const extras: SetupSecretDescriptor[] = [];
  const publicVars = new Set(SETUP_SECRETS_CATALOG.map((item) => item.envVar));
  for (const entry of payload.value.entries) {
    readiness[entry.envVar] = Boolean(entry.configured);
    if (entry.descriptor && !publicVars.has(entry.envVar)) {
      extras.push(entry.descriptor);
    }
  }
  return { readiness, extras };
}

interface SetupGuidanceBannerProps {
  readonly authenticated: boolean;
  readonly isChecking: boolean;
  readonly readiness: Record<string, boolean> | null;
  readonly configuredCount: number;
  readonly totalCount: number;
  readonly readinessError: string | null;
  readonly onDownloadTemplate: () => void;
  readonly onRefreshReadiness: () => void;
}

function SetupGuidanceBanner({
  authenticated,
  isChecking,
  readiness,
  configuredCount,
  totalCount,
  readinessError,
  onDownloadTemplate,
  onRefreshReadiness,
}: SetupGuidanceBannerProps): React.JSX.Element {
  return (
    <div className="p-4 border border-slate-800 bg-[#090d15] space-y-2.5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1 max-w-xl">
          <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>Guida alla configurazione sicura di API e Secret</span>
          </h3>
          <p className="text-xs text-slate-400 leading-relaxed">
            Nessuna chiave viene salvata nel codice sorgente o nel browser client. Imposta le variabili
            elencate in <strong className="text-slate-200">Settings &rarr; Secrets</strong> (in hosting)
            oppure in un file <code className="font-mono text-slate-200">.env</code> locale escluso da Git.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onDownloadTemplate}
            className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 flex items-center gap-1.5 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Scarica .env.template</span>
          </button>
          {authenticated && (
            <button
              type="button"
              onClick={onRefreshReadiness}
              disabled={isChecking}
              className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 flex items-center gap-1.5 transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isChecking ? 'animate-spin' : ''}`} />
              <span>Verifica</span>
            </button>
          )}
        </div>
      </div>

      <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-2">
        <span>
          {authenticated && readiness
            ? `${configuredCount} di ${totalCount} variabili attive sul server`
            : 'Accedi per controllare quali variabili sono già configurate sul server (solo stato booleano, nessun valore esposto)'}
        </span>
        {readinessError && (
          <>
            <span aria-hidden="true">·</span>
            <span className="text-amber-400">{readinessError}</span>
          </>
        )}
      </div>
    </div>
  );
}

interface SecretCategoryTabsProps {
  readonly activeFilter: FilterOption;
  readonly onSelect: (filter: FilterOption) => void;
}

function SecretCategoryTabs({
  activeFilter,
  onSelect,
}: SecretCategoryTabsProps): React.JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-1 p-1 bg-[#080b12] border border-slate-800">
      {FILTER_TABS.map((tab) => (
        <button
          key={tab.id}
          type="button"
          onClick={() => onSelect(tab.id)}
          className={`px-3 py-1.5 text-xs font-medium transition-colors ${
            activeFilter === tab.id
              ? 'bg-slate-800 text-slate-100'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

interface GeneratedSecretPreviewProps {
  readonly envVar: string;
  readonly value: string;
  readonly copied: boolean;
  readonly onCopy: () => void;
  readonly onClear: () => void;
}

function GeneratedSecretPreview({
  envVar,
  value,
  copied,
  onCopy,
  onClear,
}: GeneratedSecretPreviewProps): React.JSX.Element {
  return (
    <div className="p-2.5 bg-slate-950 border border-cyan-900/60 flex flex-wrap items-center justify-between gap-2">
      <code className="text-[11px] font-mono text-cyan-200 break-all select-all">
        {envVar}={value}
      </code>
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onCopy}
          className="px-2 py-1 text-[11px] border border-cyan-800 text-cyan-300 hover:bg-cyan-950/60 flex items-center gap-1"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
          <span>{copied ? 'Copiato' : 'Copia valore'}</span>
        </button>
        <button
          type="button"
          onClick={onClear}
          className="px-2 py-1 text-[11px] border border-slate-700 text-slate-400 hover:text-slate-200 flex items-center gap-1"
        >
          <EyeOff className="w-3 h-3" />
          <span>Cancella</span>
        </button>
      </div>
    </div>
  );
}

interface SecretCatalogItemRowProps {
  readonly item: SetupSecretDescriptor;
  readonly isConfigured: boolean | null;
  readonly generatedVal?: string;
  readonly copiedId: string | null;
  readonly onCopy: (id: string, value: string) => void;
  readonly onGenerateLocal: (envVar: string) => void;
  readonly onClearGenerated: (envVar: string) => void;
}

function SecretCatalogItemRow({
  item,
  isConfigured,
  generatedVal,
  copiedId,
  onCopy,
  onGenerateLocal,
  onClearGenerated,
}: SecretCatalogItemRowProps): React.JSX.Element {
  const copiedEnv = copiedId === `env:${item.envVar}`;
  const copiedGen = copiedId === `gen:${item.envVar}`;
  const copiedCli = copiedId === `cli:${item.envVar}`;
  const cliCommand = item.cliGenerateCommand;

  return (
    <div className="p-4 space-y-2.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1 min-w-0">
          <div className="text-sm font-medium text-slate-100">{item.label}</div>
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
            <span>{PRICING_LABEL[item.pricing]}</span>
            <span aria-hidden="true">·</span>
            <span>{REQUIREMENT_LABEL[item.requirement]}</span>
            {isConfigured !== null && (
              <>
                <span aria-hidden="true">·</span>
                <span className={isConfigured ? 'text-emerald-400' : 'text-slate-500'}>
                  {isConfigured ? 'Configurato sul server' : 'Non impostato'}
                </span>
              </>
            )}
          </div>
        </div>

        {item.officialUrl && (
          <a
            href={item.officialUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="px-2.5 py-1.5 border border-cyan-800/80 bg-cyan-950/30 hover:bg-cyan-900/40 text-cyan-300 text-xs flex items-center gap-1.5 transition-colors shrink-0"
          >
            <span>Ottieni su {item.officialUrlLabel ?? 'Sito ufficiale'}</span>
            <ExternalLink className="w-3 h-3" />
          </a>
        )}
      </div>

      <p className="text-xs text-slate-400 leading-relaxed">{item.description}</p>

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <code className="px-2 py-1 bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-200">
          {item.envVar}
        </code>
        <button
          type="button"
          onClick={() => onCopy(`env:${item.envVar}`, item.envVar)}
          className="px-2 py-1 text-[11px] text-slate-400 hover:text-slate-100 border border-slate-800 hover:bg-slate-900 flex items-center gap-1 transition-colors"
        >
          {copiedEnv ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
          <span>{copiedEnv ? 'Copiato' : 'Copia nome'}</span>
        </button>

        {cliCommand && (
          <>
            <button
              type="button"
              onClick={() => onGenerateLocal(item.envVar)}
              className="px-2 py-1 text-[11px] text-cyan-300 border border-cyan-900 bg-cyan-950/20 hover:bg-cyan-900/40 flex items-center gap-1 transition-colors"
            >
              <KeyRound className="w-3 h-3" />
              <span>Genera valore locale</span>
            </button>
            <button
              type="button"
              onClick={() => onCopy(`cli:${item.envVar}`, cliCommand)}
              className="px-2 py-1 text-[11px] text-slate-400 hover:text-slate-100 border border-slate-800 hover:bg-slate-900 flex items-center gap-1 transition-colors"
            >
              {copiedCli ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              <span>{copiedCli ? 'Comando copiato' : cliCommand}</span>
            </button>
          </>
        )}
      </div>

      {generatedVal && (
        <GeneratedSecretPreview
          envVar={item.envVar}
          value={generatedVal}
          copied={copiedGen}
          onCopy={() => onCopy(`gen:${item.envVar}`, generatedVal)}
          onClear={() => onClearGenerated(item.envVar)}
        />
      )}

      <div className="text-[11px] text-slate-500">Dove impostarla: {item.whereToSet}</div>
    </div>
  );
}

export function SetupHelperPanel(): React.JSX.Element {
  const auth = useOptionalAuthContext();
  const [filter, setFilter] = useState<FilterOption>('all');
  const [readiness, setReadiness] = useState<Record<string, boolean> | null>(null);
  const [serverDescriptors, setServerDescriptors] = useState<readonly SetupSecretDescriptor[]>([]);
  const [readinessError, setReadinessError] = useState<string | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [generatedValues, setGeneratedValues] = useState<Record<string, string>>({});

  const applyReadinessResponse = useCallback(async (res: Response, isActive: () => boolean) => {
    if (!isActive()) return;
    if (!res.ok) {
      setReadinessError('Impossibile leggere lo stato ambiente dal server.');
      return;
    }
    const payload = (await res.json()) as {
      ok?: boolean;
      value?: { entries?: readonly SecretReadinessEntry[] };
    };
    const parsed = parseSecretsReadinessPayload(payload);
    if (isActive() && parsed) {
      setReadiness(parsed.readiness);
      setServerDescriptors(parsed.extras);
    }
  }, []);

  const checkServerReadiness = useCallback(async () => {
    if (!auth?.authenticated) return;
    setIsChecking(true);
    setReadinessError(null);
    try {
      const res = await authorizedFetch('/api/v1/config/secrets-status');
      await applyReadinessResponse(res, () => true);
    } catch {
      setReadinessError('Errore di connessione nel controllo di configurazione.');
    } finally {
      setIsChecking(false);
    }
  }, [applyReadinessResponse, auth?.authenticated]);

  useEffect(() => {
    if (!auth?.authenticated) return;
    let active = true;
    void authorizedFetch('/api/v1/config/secrets-status')
      .then((res) => applyReadinessResponse(res, () => active))
      .catch(() => {
        if (active) {
          setReadinessError('Errore di connessione nel controllo di configurazione.');
        }
      });
    return () => {
      active = false;
    };
  }, [applyReadinessResponse, auth?.authenticated]);

  const fullCatalog = useMemo(
    () => (serverDescriptors.length > 0 ? [...SETUP_SECRETS_CATALOG, ...serverDescriptors] : SETUP_SECRETS_CATALOG),
    [serverDescriptors],
  );

  const filteredItems = useMemo(
    () => (filter === 'all' ? fullCatalog : fullCatalog.filter((item) => item.category === filter)),
    [filter, fullCatalog],
  );

  const configuredCount = useMemo(
    () => (readiness ? fullCatalog.filter((item) => readiness[item.envVar]).length : 0),
    [fullCatalog, readiness],
  );

  const copyText = (id: string, value: string): void => {
    void navigator.clipboard
      .writeText(value)
      .then(() => {
        setCopiedId(id);
        setTimeout(() => {
          setCopiedId((cur) => (cur === id ? null : cur));
        }, 2000);
      })
      .catch(() => {
        // Clipboard API unsupported or restricted in headless contexts; ignore silently
      });
  };

  const handleGenerateLocal = (envVar: string): void => {
    try {
      const secret = generateLocalSecretHex(32);
      setGeneratedValues((prev) => ({ ...prev, [envVar]: secret }));
    } catch {
      setReadinessError('Generatore WebCrypto non disponibile in questo browser.');
    }
  };

  const handleClearGenerated = (envVar: string): void => {
    setGeneratedValues((prev) => {
      const next = { ...prev };
      delete next[envVar];
      return next;
    });
  };

  const handleDownloadEnvTemplate = (): void => {
    const content = buildCleanEnvTemplate(serverDescriptors);
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = '.env.template';
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <SetupGuidanceBanner
        authenticated={Boolean(auth?.authenticated)}
        isChecking={isChecking}
        readiness={readiness}
        configuredCount={configuredCount}
        totalCount={fullCatalog.length}
        readinessError={readinessError}
        onDownloadTemplate={handleDownloadEnvTemplate}
        onRefreshReadiness={() => void checkServerReadiness()}
      />

      <SecretCategoryTabs activeFilter={filter} onSelect={setFilter} />

      <div className="border border-slate-800 bg-[#090d15] divide-y divide-slate-800/80">
        {filteredItems.map((item) => (
          <SecretCatalogItemRow
            key={item.envVar}
            item={item}
            isConfigured={readiness ? Boolean(readiness[item.envVar]) : null}
            generatedVal={generatedValues[item.envVar]}
            copiedId={copiedId}
            onCopy={copyText}
            onGenerateLocal={handleGenerateLocal}
            onClearGenerated={handleClearGenerated}
          />
        ))}
      </div>
    </div>
  );
}
