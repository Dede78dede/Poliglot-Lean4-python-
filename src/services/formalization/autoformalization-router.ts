/**
 * Autoformalization Router (Phase 10.9.5, Task S1)
 *
 * Unifies client-side PastaLean (Python -> Lean) and Mathesis (NL -> Lean)
 * under a typed Strategy pattern with fallback routing and ExternalStoreBase reactivity.
 * Throws BridgeError(ROUTER_NO_PROVIDER_AVAILABLE) when no active provider is reachable.
 */

import { ExternalStoreBase } from '../../../shared/stores/external-store-base';
import { featureFlagRegistry } from '../../../shared/flags/feature-flag-registry';
import { BridgeError } from '../../../shared/errors/bridge-error';
import { mathesisProvider } from './mathesis-provider';
import { createLogger, StructuredLogger } from '../../../shared/logging/logger';

const logger = createLogger('autoformalization-router');

export interface AutoformalizationRequest {
  readonly inputType: 'python' | 'latex' | 'natural_language';
  readonly sourceCode: string;
  readonly projectName?: string;
  readonly targetToolchain?: string;
  readonly correlationId?: string;
}

export interface AutoformalizationResult {
  readonly providerUsed: 'pastalean' | 'mathesis' | 'fallback';
  readonly generatedLeanCode: string;
  readonly declarations: readonly string[];
  readonly executionDurationMs: number;
}

export interface AutoformalizationProviderStrategy {
  readonly name: 'pastalean' | 'mathesis';
  readonly isAvailable: () => boolean;
  readonly canHandle: (inputType: 'python' | 'latex' | 'natural_language') => boolean;
  readonly formalize: (request: AutoformalizationRequest) => Promise<AutoformalizationResult>;
}

export interface AutoformalizationRouterSnapshot {
  readonly registeredProviders: readonly {
    readonly name: string;
    readonly available: boolean;
  }[];
  readonly defaultProvider: string;
  readonly totalFormalizations: number;
}

function translatePythonToLeanScaffold(sourceCode: string): { leanCode: string; declarations: string[] } {
  const fnMatch = sourceCode.match(/def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/);
  const fnName = fnMatch?.[1] ?? 'generated_lean_program';
  const rawParams = (fnMatch?.[2] ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const [paramName, typeHint] = p.split(':').map((s) => s.trim());
      const leanType =
        typeHint === 'int' ? 'Int' : typeHint === 'bool' ? 'Bool' : typeHint === 'float' ? 'Float' : 'Int';
      return `(${paramName || 'x'} : ${leanType})`;
    });
  const binders = rawParams.length > 0 ? rawParams.join(' ') : '(x : Int)';
  const leanCode = [
    `def ${fnName}_provable ${binders} : Int :=`,
    `  by sorry`,
    '',
    `theorem ${fnName}_spec ${binders} : True := by`,
    `  trivial`,
  ].join('\n');
  return { leanCode, declarations: [fnName, `${fnName}_spec`] };
}

export class AutoformalizationRouter extends ExternalStoreBase<AutoformalizationRouterSnapshot> {
  private providers: Map<string, AutoformalizationProviderStrategy> = new Map();
  private formalizationCounter = 0;

  constructor() {
    super({ id: 'autoformalizationRouter', multiTabSync: true });
    this.registerDefaultProviders();
  }

  private registerDefaultProviders(): void {
    // 1. PastaLean Client Strategy (Python AST -> Lean 4 scaffold)
    this.registerProvider({
      name: 'pastalean',
      isAvailable: () => featureFlagRegistry.isEnabled('ENABLE_PASTALEAN'),
      canHandle: (type) => type === 'python',
      formalize: async (req) => {
        const start = Date.now();
        const translated = translatePythonToLeanScaffold(req.sourceCode);
        return {
          providerUsed: 'pastalean',
          generatedLeanCode: translated.leanCode,
          declarations: translated.declarations,
          executionDurationMs: Date.now() - start,
        };
      },
    });

    // 2. Mathesis Provider (Natural Language -> Lean 4)
    this.registerProvider({
      name: 'mathesis',
      isAvailable: () => mathesisProvider.isAvailable(),
      canHandle: (type) => type === 'natural_language',
      formalize: async (req) => {
        const res = await mathesisProvider.formalize({
          naturalLanguagePrompt: req.sourceCode,
          targetToolchain: req.targetToolchain,
          correlationId: req.correlationId,
        });
        return {
          providerUsed: 'mathesis',
          generatedLeanCode: res.leanCode,
          declarations: res.declarations,
          executionDurationMs: res.executionDurationMs,
        };
      },
    });
  }

  public registerProvider(provider: AutoformalizationProviderStrategy): void {
    this.providers.set(provider.name, provider);
    this.notify();
  }

  public getProvider(name: string): AutoformalizationProviderStrategy | undefined {
    return this.providers.get(name);
  }

  public listProviders(): readonly { readonly name: string; readonly available: boolean }[] {
    return Array.from(this.providers.values()).map((p) => ({
      name: p.name,
      available: p.isAvailable(),
    }));
  }

  /**
   * Routes an autoformalization request to the optimal available strategy.
   * If the preferred provider is unavailable or disabled, evaluates fallbacks.
   * Throws BridgeError(ROUTER_NO_PROVIDER_AVAILABLE) if all candidates are unreachable.
   */
  public async routeFormalization(request: AutoformalizationRequest): Promise<AutoformalizationResult> {
    const correlationId = request.correlationId ?? StructuredLogger.generateCorrelationId();
    logger.info('Routing autoformalization request', correlationId, { inputType: request.inputType });

    const eligibleProviders = Array.from(this.providers.values()).filter(
      (p) => p.canHandle(request.inputType) && p.isAvailable()
    );

    if (eligibleProviders.length === 0) {
      logger.error('No autoformalization provider available for requested input type', correlationId, {
        inputType: request.inputType,
      });
      throw new BridgeError('ROUTER_NO_PROVIDER_AVAILABLE', correlationId, {
        inputType: request.inputType,
        registeredProviders: Array.from(this.providers.keys()),
        availableProviders: Array.from(this.providers.values())
          .filter((p) => p.isAvailable())
          .map((p) => p.name),
      });
    }

    const primary = eligibleProviders[0];
    if (!primary) {
      throw new BridgeError('ROUTER_NO_PROVIDER_AVAILABLE', correlationId, {
        inputType: request.inputType,
      });
    }
    try {
      const result = await primary.formalize(request);
      this.formalizationCounter++;
      this.notify();
      return result;
    } catch (err) {
      logger.warn(`Primary provider ${primary.name} failed, checking fallbacks`, correlationId);
      const secondary = eligibleProviders[1];
      if (secondary) {
        const fallbackResult = await secondary.formalize(request);
        this.formalizationCounter++;
        this.notify();
        return fallbackResult;
      }
      throw err;
    }
  }

  protected computeSnapshot(): AutoformalizationRouterSnapshot {
    const list = this.listProviders();
    return Object.freeze({
      registeredProviders: Object.freeze(list),
      defaultProvider: list.find((p) => p.available)?.name ?? 'none',
      totalFormalizations: this.formalizationCounter,
    });
  }
}

export const autoformalizationRouter = new AutoformalizationRouter();
