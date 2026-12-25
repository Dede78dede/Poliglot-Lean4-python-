import type { SupportedLanguage } from '../types/language';
import { applyAllLeanFixes, type LeanCodeAction } from '../services/autocorrect/lean-lsp-actions';
import { runDeterministicPythonFixer } from '../services/autocorrect/python-deterministic-fixer';
import { authorizedFetch } from '../services/auth/api-client';
import { API_ENDPOINTS } from '../../shared/config/api-endpoints';

export type AutoCorrectLevelId = 'L1' | 'L2' | 'L3' | 'L4' | 'L5';

export interface AutoCorrectLevelInfo {
  readonly id: AutoCorrectLevelId;
  readonly name: string;
  readonly category: string;
  readonly engine: string;
  readonly privacy: 'Zero Network' | 'Local REPL' | 'Local MoE' | 'Cloud (Opt-In)' | 'Skeptical Oracle';
  readonly requiresConsent?: boolean;
}

export const DEFAULT_LEVEL_INFO: AutoCorrectLevelInfo = {
  id: 'L1',
  name: 'Deterministic',
  category: 'Rule Engine',
  engine: 'Ruff CLI & Lean LSP Actions',
  privacy: 'Zero Network',
};

export const AUTO_CORRECT_LEVELS: readonly AutoCorrectLevelInfo[] = [
  DEFAULT_LEVEL_INFO,
  {
    id: 'L2',
    name: 'Feedback-Loop',
    category: 'Compiler REPL',
    engine: 'LeanProbe & mypy Feedback',
    privacy: 'Local REPL',
  },
  {
    id: 'L3',
    name: 'Specialized Models',
    category: 'Local MoE & 5-Worker',
    engine: 'Leanstral 1.5 & PyFixer',
    privacy: 'Local MoE',
  },
  {
    id: 'L4',
    name: 'Cloud Metaprogramming',
    category: 'AXLE Engine',
    engine: 'AXLE repair_proofs (ICML 2026)',
    privacy: 'Cloud (Opt-In)',
    requiresConsent: true,
  },
  {
    id: 'L5',
    name: 'Certified CAS',
    category: 'Computer Algebra',
    engine: 'Veriphy (SageMath + Lean Kernel)',
    privacy: 'Skeptical Oracle',
  },
];

export interface AutoCorrectFeedbackNotice {
  readonly type: 'success' | 'warning' | 'error';
  readonly message: string;
}

export interface LocalTelemetry {
  appliedCount: Record<AutoCorrectLevelId, number>;
  lastDurationMs: Record<AutoCorrectLevelId, number>;
}

export interface WorkerReportItem {
  readonly workerName: string;
  readonly description: string;
}

export interface RepairOutcome {
  readonly notice?: AutoCorrectFeedbackNotice;
  readonly previewCode?: string;
  readonly l3ContractPassed?: boolean;
  readonly l3WorkerReports?: readonly WorkerReportItem[];
  readonly cloudPasses?: readonly string[];
  readonly casWitnessStatus?: string;
}

const TELEMETRY_STORAGE_KEY = 'polyglot_autocorrect_telemetry';
const JSON_HEADERS = { 'Content-Type': 'application/json' };

export function createEmptyTelemetry(): LocalTelemetry {
  return {
    appliedCount: { L1: 0, L2: 0, L3: 0, L4: 0, L5: 0 },
    lastDurationMs: { L1: 0, L2: 0, L3: 0, L4: 0, L5: 0 },
  };
}

export function loadInitialTelemetry(): LocalTelemetry {
  try {
    const saved = localStorage.getItem(TELEMETRY_STORAGE_KEY);
    if (saved) return JSON.parse(saved) as LocalTelemetry;
  } catch {
    return createEmptyTelemetry();
  }
  return createEmptyTelemetry();
}

export function saveTelemetry(updated: LocalTelemetry): boolean {
  try {
    localStorage.setItem(TELEMETRY_STORAGE_KEY, JSON.stringify(updated));
    return true;
  } catch {
    return false;
  }
}

async function postJson(url: string, payload: Readonly<Record<string, unknown>>) {
  const res = await authorizedFetch(url, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  return { res, data };
}

export async function executeL1Repair(
  language: SupportedLanguage,
  currentCode: string,
  allowUnsafe: boolean,
  l1Actions: readonly LeanCodeAction[],
  t0: number,
): Promise<RepairOutcome> {
  if (language === 'python') {
    const { res, data } = await postJson(API_ENDPOINTS.autocorrect.deterministic, {
      code: currentCode,
      allowUnsafe,
    });
    const duration = Math.round(performance.now() - t0);
    if (res.ok && data.result) {
      return {
        previewCode: data.result.correctedCode,
        notice: {
          type: 'success',
          message: `L1 Python: Applied ${data.result.appliedRules.length} rule(s) via ${data.result.engine} in ${duration}ms.`,
        },
      };
    }
    const localRes = runDeterministicPythonFixer(currentCode, { allowUnsafe });
    return {
      previewCode: localRes.correctedCode,
      notice: {
        type: 'success',
        message: `L1 Python: Applied ${localRes.appliedRules.length} rule(s) via deterministic engine in ${duration}ms.`,
      },
    };
  }

  const result = applyAllLeanFixes(currentCode, l1Actions);
  const duration = Math.round(performance.now() - t0);
  return {
    previewCode: result.updatedCode,
    notice: {
      type: 'success',
      message: `L1 Lean 4: Elaborated ${result.appliedCount} Quick Fix action(s) in ${duration}ms.`,
    },
  };
}

export async function executeL2Repair(
  language: SupportedLanguage,
  currentCode: string,
  l2MaxAttempts: number,
  t0: number,
): Promise<RepairOutcome> {
  if (language === 'python') {
    const { res, data } = await postJson(API_ENDPOINTS.autocorrect.pythonFeedback, {
      code: currentCode,
    });
    const duration = Math.round(performance.now() - t0);
    if (res.ok && data.result) {
      return {
        previewCode: data.result.repairedCode,
        notice: {
          type: 'success',
          message: `L2 Python: Injected ${data.result.appliedFixes.length} type annotations/declarations in ${duration}ms.`,
        },
      };
    }
    return {};
  }

  const { res, data } = await postJson(API_ENDPOINTS.autocorrect.feedbackLoop, {
    code: currentCode,
    maxAttempts: l2MaxAttempts,
  });
  const duration = Math.round(performance.now() - t0);
  if (res.ok && data.result) {
    return {
      previewCode: data.result.repairedCode,
      notice: {
        type: 'success',
        message: `L2 LeanProbe: Declaration verified in ${data.result.attempts} loop attempt(s) via "${data.result.closedBy}" in ${duration}ms.`,
      },
    };
  }
  if (res.status === 503) {
    return {
      notice: {
        type: 'warning',
        message: 'LeanProbe compiler daemon offline. Run `lean-probe --repl` on port 8082 to enable warm feedback.',
      },
    };
  }
  return {
    notice: {
      type: 'error',
      message: data.message || 'L2 feedback loop could not complete.',
    },
  };
}

export async function executeL3Repair(
  language: SupportedLanguage,
  currentCode: string,
  t0: number,
): Promise<RepairOutcome> {
  if (language === 'python') {
    const { res, data } = await postJson(API_ENDPOINTS.autocorrect.pythonSpecialized, {
      code: currentCode,
    });
    const duration = Math.round(performance.now() - t0);
    if (res.ok && data.result) {
      const passed = Boolean(data.result.contractGatePassed);
      return {
        previewCode: data.result.repairedCode,
        l3ContractPassed: passed,
        l3WorkerReports: data.result.workerReports,
        notice: passed
          ? {
              type: 'success',
              message: `L3 PyFixer 5-Worker: Repaired code passed Behavioral Contract Gate in ${duration}ms.`,
            }
          : {
              type: 'error',
              message: `L3 PyFixer: ${data.result.reason}`,
            },
      };
    }
    return {};
  }

  const { res, data } = await postJson(API_ENDPOINTS.autocorrect.specialized, {
    brokenProof: currentCode,
  });
  const duration = Math.round(performance.now() - t0);
  if (res.ok && data.result) {
    return {
      previewCode: data.result.repairedProof,
      notice: {
        type: 'success',
        message: `L3 Leanstral 1.5: Repaired proof certified by Lean 4 kernel in ${duration}ms.`,
      },
    };
  }
  return {
    notice: {
      type: 'warning',
      message: data.message || 'Leanstral local daemon offline (start vLLM/Ollama on :11434).',
    },
  };
}

export async function executeL4Repair(
  currentCode: string,
  cloudConsentGiven: boolean,
  t0: number,
): Promise<RepairOutcome> {
  const { res, data } = await postJson(API_ENDPOINTS.autocorrect.cloud, {
    brokenProof: currentCode,
    consentGiven: cloudConsentGiven,
  });
  const duration = Math.round(performance.now() - t0);
  if (res.status === 403) {
    return {
      notice: {
        type: 'error',
        message: 'Consent check failed (HTTP 403 CONSENT_REQUIRED).',
      },
    };
  }
  if (res.status === 429) {
    return {
      notice: {
        type: 'warning',
        message: `AXLE Rate Limit reached. Retry after ${data.retryAfter ?? 60}s.`,
      },
    };
  }
  if (res.ok && data.result) {
    const passNames = data.result.passesApplied?.map((p: { name: string }) => p.name) ?? [];
    return {
      previewCode: data.result.repairedProof,
      cloudPasses: passNames,
      notice: {
        type: 'success',
        message: `L4 AXLE Cloud: Completed repair passes in ${duration}ms.`,
      },
    };
  }
  return {
    notice: {
      type: 'error',
      message: data.message || 'AXLE repair failed.',
    },
  };
}

export async function executeL5Repair(currentCode: string, t0: number): Promise<RepairOutcome> {
  const { res, data } = await postJson(API_ENDPOINTS.autocorrect.certifiedCas, {
    goal: currentCode,
  });
  const duration = Math.round(performance.now() - t0);
  if (res.status === 503) {
    return {
      notice: {
        type: 'warning',
        message: 'SageMath 10.x binary not found on host PATH. Simulated skeptical oracle active.',
      },
    };
  }
  if (res.ok && data.result) {
    if (!data.result.kernelVerified) {
      return {
        notice: {
          type: 'error',
          message: `Veriphy rejected proof: ${data.result.error ?? 'Kernel verification failed.'}`,
        },
      };
    }
    return {
      casWitnessStatus: 'Certified by Lean 4 Kernel (No sorry, standard axioms only)',
      previewCode: data.result.synthesizedTacticBlock,
      notice: {
        type: 'success',
        message: `L5 Veriphy: Synthesized tactic certified by Lean 4 kernel in ${duration}ms.`,
      },
    };
  }
  return {};
}
