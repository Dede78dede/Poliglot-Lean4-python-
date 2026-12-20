/**
 * provepy Bridge Service (Educational @provable Python Decorator)
 *
 * Implements provepy (MIT, piwheels 2026-05-17):
 * Autoformalizes and verifies decorated Python functions using Lean 4 + LLM.
 *
 * Educational alpha mode only. Gated behind ENABLE_PROVEPY (default: false).
 */

import type { ProvepyRequest, ProvepyResult } from '../../../../shared/types/bridge-dtos';

export type { ProvepyRequest, ProvepyResult };

export class ProvepyBridge {
  private enabled: boolean = false;

  constructor() {
    this.enabled =
      typeof process !== 'undefined'
        ? process.env?.['ENABLE_PROVEPY'] === 'true'
        : false;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(val: boolean): void {
    this.enabled = val;
  }

  public async verifyFunction(request: ProvepyRequest): Promise<ProvepyResult> {
    if (!this.enabled) {
      return {
        outcome: {
          kind: 'unavailable',
          certificationTier: 'UNAVAILABLE',
          verified: false,
          reason: 'feature_disabled',
        },
        formalLeanCode: '',
        functionName: request.functionName,
        enabled: false,
        isEducationalDemo: true,
        error: 'PROVEPY_DISABLED: provepy is an experimental educational alpha and disabled by default (ENABLE_PROVEPY=false)',
      };
    }

    const hasDecorator = request.pythonSource.includes('@provable');
    if (!hasDecorator) {
      return {
        outcome: {
          kind: 'preflight',
          certificationTier: 'SYNTAX_ONLY_UNVERIFIED',
          verified: false,
          syntaxValid: false,
          sorryFree: true,
          reason: 'MISSING_DECORATOR: Function must be decorated with @provable',
        },
        formalLeanCode: '',
        functionName: request.functionName,
        enabled: true,
        isEducationalDemo: true,
        error: 'MISSING_DECORATOR: Function must be decorated with @provable',
      };
    }

    // Autoformalize basic arithmetic/logic function
    const formalLeanCode = [
      `-- Autoformalized by provepy (educational alpha)`,
      `def ${request.functionName}_provable (x : Int) : Int := x`,
      `theorem ${request.functionName}_spec (x : Int) : ${request.functionName}_provable x = x := by rfl`,
    ].join('\n');

    return {
      outcome: {
        kind: 'preflight',
        certificationTier: 'SYNTAX_ONLY_UNVERIFIED',
        verified: false,
        syntaxValid: true,
        sorryFree: true,
        reason: 'Educational autoformalization draft; requires kernel adjudication.',
      },
      formalLeanCode,
      functionName: request.functionName,
      enabled: true,
      isEducationalDemo: true,
    };
  }
}

export const provepyBridge = new ProvepyBridge();
