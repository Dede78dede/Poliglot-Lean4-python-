import { useState, useEffect, useCallback, useMemo } from 'react';
import type { SupportedLanguage } from '../types/language';
import {
  extractLeanCodeActions,
  applyAllLeanFixes,
  type LeanCodeAction,
} from '../services/autocorrect/lean-lsp-actions';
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

export const AUTO_CORRECT_LEVELS: readonly AutoCorrectLevelInfo[] = [
  {
    id: 'L1',
    name: 'Deterministic',
    category: 'Rule Engine',
    engine: 'Ruff CLI & Lean LSP Actions',
    privacy: 'Zero Network',
  },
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

const TELEMETRY_STORAGE_KEY = 'polyglot_autocorrect_telemetry';

function loadInitialTelemetry(): LocalTelemetry {
  try {
    const saved = localStorage.getItem(TELEMETRY_STORAGE_KEY);
    if (saved) return JSON.parse(saved) as LocalTelemetry;
  } catch {
    // Fallback to zeroed counters when storage is unavailable or corrupted
  }
  return {
    appliedCount: { L1: 0, L2: 0, L3: 0, L4: 0, L5: 0 },
    lastDurationMs: { L1: 0, L2: 0, L3: 0, L4: 0, L5: 0 },
  };
}

export interface UseAutoCorrectionOptions {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly currentCode: string;
  readonly language: SupportedLanguage;
  readonly onApplyFix: (newCode: string) => void;
  readonly compilerOutput: string;
}

export function useAutoCorrection({
  isOpen,
  onClose,
  currentCode,
  language,
  onApplyFix,
  compilerOutput,
}: UseAutoCorrectionOptions) {
  const [activeTab, setActiveTab] = useState<AutoCorrectLevelId>('L1');
  const [allowUnsafe, setAllowUnsafe] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [previewCode, setPreviewCode] = useState<string | null>(null);
  const [feedbackNotice, setFeedbackNotice] = useState<AutoCorrectFeedbackNotice | null>(null);

  const [l2MaxAttempts, setL2MaxAttempts] = useState(3);
  const [l3ContractPassed, setL3ContractPassed] = useState<boolean | null>(null);
  const [l3WorkerReports, setL3WorkerReports] = useState<readonly WorkerReportItem[]>([]);
  const [cloudConsentGiven, setCloudConsentGiven] = useState(false);
  const [cloudPasses, setCloudPasses] = useState<readonly string[]>([]);
  const [casWitnessStatus, setCasWitnessStatus] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<LocalTelemetry>(loadInitialTelemetry);

  const recordTelemetry = useCallback((level: AutoCorrectLevelId, durationMs: number) => {
    setTelemetry((prev) => {
      const updated: LocalTelemetry = {
        appliedCount: { ...prev.appliedCount, [level]: (prev.appliedCount[level] ?? 0) + 1 },
        lastDurationMs: { ...prev.lastDurationMs, [level]: durationMs },
      };
      try {
        localStorage.setItem(TELEMETRY_STORAGE_KEY, JSON.stringify(updated));
      } catch {
        // Ignore quota exceeded
      }
      return updated;
    });
  }, []);

  const l1Actions = useMemo<readonly LeanCodeAction[]>(
    () => (language === 'lean4' ? extractLeanCodeActions(currentCode, compilerOutput) : []),
    [currentCode, compilerOutput, language],
  );

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const selectTab = useCallback((levelId: AutoCorrectLevelId) => {
    setActiveTab(levelId);
    setPreviewCode(null);
    setFeedbackNotice(null);
  }, []);

  const handleApplySingleL1Action = useCallback(
    (action: LeanCodeAction) => {
      const lines = currentCode.split('\n');
      lines[action.line - 1] = action.replacementText;
      onApplyFix(lines.join('\n'));
      recordTelemetry('L1', 10);
    },
    [currentCode, onApplyFix, recordTelemetry],
  );

  const handleRunL1 = useCallback(async () => {
    setIsProcessing(true);
    setFeedbackNotice(null);
    const t0 = performance.now();

    try {
      if (language === 'python') {
        const res = await authorizedFetch(API_ENDPOINTS.autocorrect.deterministic, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: currentCode, allowUnsafe }),
        });
        const data = await res.json();
        const duration = Math.round(performance.now() - t0);

        if (res.ok && data.result) {
          setPreviewCode(data.result.correctedCode);
          setFeedbackNotice({
            type: 'success',
            message: `L1 Python: Applied ${data.result.appliedRules.length} rule(s) via ${data.result.engine} in ${duration}ms.`,
          });
        } else {
          const localRes = runDeterministicPythonFixer(currentCode, { allowUnsafe });
          setPreviewCode(localRes.correctedCode);
          setFeedbackNotice({
            type: 'success',
            message: `L1 Python: Applied ${localRes.appliedRules.length} rule(s) via deterministic engine in ${duration}ms.`,
          });
        }
      } else {
        const result = applyAllLeanFixes(currentCode, l1Actions);
        const duration = Math.round(performance.now() - t0);
        setPreviewCode(result.updatedCode);
        setFeedbackNotice({
          type: 'success',
          message: `L1 Lean 4: Elaborated ${result.appliedCount} Quick Fix action(s) in ${duration}ms.`,
        });
      }
    } catch (err) {
      setFeedbackNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'L1 repair failed',
      });
    } finally {
      setIsProcessing(false);
    }
  }, [allowUnsafe, currentCode, l1Actions, language]);

  const handleRunL2 = useCallback(async () => {
    setIsProcessing(true);
    setFeedbackNotice(null);
    const t0 = performance.now();

    try {
      if (language === 'python') {
        const res = await authorizedFetch(API_ENDPOINTS.autocorrect.pythonFeedback, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: currentCode }),
        });
        const data = await res.json();
        const duration = Math.round(performance.now() - t0);

        if (res.ok && data.result) {
          setPreviewCode(data.result.repairedCode);
          setFeedbackNotice({
            type: 'success',
            message: `L2 Python: Injected ${data.result.appliedFixes.length} type annotations/declarations in ${duration}ms.`,
          });
        }
      } else {
        const res = await authorizedFetch(API_ENDPOINTS.autocorrect.feedbackLoop, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: currentCode, maxAttempts: l2MaxAttempts }),
        });
        const data = await res.json();
        const duration = Math.round(performance.now() - t0);

        if (res.ok && data.result) {
          setPreviewCode(data.result.repairedCode);
          setFeedbackNotice({
            type: 'success',
            message: `L2 LeanProbe: Declaration verified in ${data.result.attempts} loop attempt(s) via "${data.result.closedBy}" in ${duration}ms.`,
          });
        } else if (res.status === 503) {
          setFeedbackNotice({
            type: 'warning',
            message: 'LeanProbe compiler daemon offline. Run `lean-probe --repl` on port 8082 to enable warm feedback.',
          });
        } else {
          setFeedbackNotice({
            type: 'error',
            message: data.message || 'L2 feedback loop could not complete.',
          });
        }
      }
    } catch (err) {
      setFeedbackNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'L2 feedback failed',
      });
    } finally {
      setIsProcessing(false);
    }
  }, [currentCode, l2MaxAttempts, language]);

  const handleRunL3 = useCallback(async () => {
    setIsProcessing(true);
    setFeedbackNotice(null);
    const t0 = performance.now();

    try {
      if (language === 'python') {
        const res = await authorizedFetch(API_ENDPOINTS.autocorrect.pythonSpecialized, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: currentCode }),
        });
        const data = await res.json();
        const duration = Math.round(performance.now() - t0);

        if (res.ok && data.result) {
          setPreviewCode(data.result.repairedCode);
          setL3ContractPassed(data.result.contractGatePassed);
          setL3WorkerReports(data.result.workerReports);
          if (data.result.contractGatePassed) {
            setFeedbackNotice({
              type: 'success',
              message: `L3 PyFixer 5-Worker: Repaired code passed Behavioral Contract Gate in ${duration}ms.`,
            });
          } else {
            setFeedbackNotice({
              type: 'error',
              message: `L3 PyFixer: ${data.result.reason}`,
            });
          }
        }
      } else {
        const res = await authorizedFetch(API_ENDPOINTS.autocorrect.specialized, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ brokenProof: currentCode }),
        });
        const data = await res.json();
        const duration = Math.round(performance.now() - t0);

        if (res.ok && data.result) {
          setPreviewCode(data.result.repairedProof);
          setFeedbackNotice({
            type: 'success',
            message: `L3 Leanstral 1.5: Repaired proof certified by Lean 4 kernel in ${duration}ms.`,
          });
        } else {
          setFeedbackNotice({
            type: 'warning',
            message: data.message || 'Leanstral local daemon offline (start vLLM/Ollama on :11434).',
          });
        }
      }
    } catch (err) {
      setFeedbackNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'L3 specialized model failed',
      });
    } finally {
      setIsProcessing(false);
    }
  }, [currentCode, language]);

  const handleRunL4 = useCallback(async () => {
    if (!cloudConsentGiven) {
      setFeedbackNotice({
        type: 'warning',
        message: 'Explicit user consent is mandatory before sending proof terms to AXLE Cloud.',
      });
      return;
    }

    setIsProcessing(true);
    setFeedbackNotice(null);
    const t0 = performance.now();

    try {
      const res = await authorizedFetch(API_ENDPOINTS.autocorrect.cloud, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brokenProof: currentCode, consentGiven: cloudConsentGiven }),
      });
      const data = await res.json();
      const duration = Math.round(performance.now() - t0);

      if (res.status === 403) {
        setFeedbackNotice({
          type: 'error',
          message: 'Consent check failed (HTTP 403 CONSENT_REQUIRED).',
        });
      } else if (res.status === 429) {
        setFeedbackNotice({
          type: 'warning',
          message: `AXLE Rate Limit reached. Retry after ${data.retryAfter ?? 60}s.`,
        });
      } else if (res.ok && data.result) {
        setPreviewCode(data.result.repairedProof);
        const passNames = data.result.passesApplied?.map((p: { name: string }) => p.name) ?? [];
        setCloudPasses(passNames);
        setFeedbackNotice({
          type: 'success',
          message: `L4 AXLE Cloud: Completed repair passes in ${duration}ms.`,
        });
      } else {
        setFeedbackNotice({
          type: 'error',
          message: data.message || 'AXLE repair failed.',
        });
      }
    } catch (err) {
      setFeedbackNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'L4 cloud repair failed',
      });
    } finally {
      setIsProcessing(false);
    }
  }, [cloudConsentGiven, currentCode]);

  const handleRunL5 = useCallback(async () => {
    setIsProcessing(true);
    setFeedbackNotice(null);
    const t0 = performance.now();

    try {
      const res = await authorizedFetch(API_ENDPOINTS.autocorrect.certifiedCas, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ goal: currentCode }),
      });
      const data = await res.json();
      const duration = Math.round(performance.now() - t0);

      if (res.status === 503) {
        setFeedbackNotice({
          type: 'warning',
          message: 'SageMath 10.x binary not found on host PATH. Simulated skeptical oracle active.',
        });
      } else if (res.ok && data.result) {
        if (!data.result.kernelVerified) {
          setFeedbackNotice({
            type: 'error',
            message: `Veriphy rejected proof: ${data.result.error ?? 'Kernel verification failed.'}`,
          });
        } else {
          setCasWitnessStatus('Certified by Lean 4 Kernel (No sorry, standard axioms only)');
          setPreviewCode(data.result.synthesizedTacticBlock);
          setFeedbackNotice({
            type: 'success',
            message: `L5 Veriphy: Synthesized tactic certified by Lean 4 kernel in ${duration}ms.`,
          });
        }
      }
    } catch (err) {
      setFeedbackNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'L5 CAS failed',
      });
    } finally {
      setIsProcessing(false);
    }
  }, [currentCode]);

  const handleApplyPreview = useCallback(() => {
    if (!previewCode) return;
    const t0 = performance.now();
    onApplyFix(previewCode);
    recordTelemetry(activeTab, Math.round(performance.now() - t0));
    setFeedbackNotice({
      type: 'success',
      message: `Code successfully applied from ${activeTab}!`,
    });
    setPreviewCode(null);
  }, [activeTab, onApplyFix, previewCode, recordTelemetry]);

  const activeLevelInfo = AUTO_CORRECT_LEVELS.find((l) => l.id === activeTab)!;

  return {
    activeTab,
    activeLevelInfo,
    allowUnsafe,
    setAllowUnsafe,
    isProcessing,
    previewCode,
    feedbackNotice,
    l2MaxAttempts,
    setL2MaxAttempts,
    l3ContractPassed,
    l3WorkerReports,
    cloudConsentGiven,
    setCloudConsentGiven,
    cloudPasses,
    casWitnessStatus,
    telemetry,
    l1Actions,
    selectTab,
    handleApplySingleL1Action,
    handleRunL1,
    handleRunL2,
    handleRunL3,
    handleRunL4,
    handleRunL5,
    handleApplyPreview,
  };
}
