import { useState, useEffect, useCallback, useMemo } from 'react';
import type { SupportedLanguage } from '../types/language';
import {
  extractLeanCodeActions,
  applyAllLeanFixes,
  type LeanCodeAction,
} from '../services/autocorrect/lean-lsp-actions';
import {
  AUTO_CORRECT_LEVELS,
  DEFAULT_LEVEL_INFO,
  executeL1Repair,
  executeL2Repair,
  executeL3Repair,
  executeL4Repair,
  executeL5Repair,
  loadInitialTelemetry,
  saveTelemetry,
  type AutoCorrectFeedbackNotice,
  type AutoCorrectLevelId,
  type AutoCorrectLevelInfo,
  type LocalTelemetry,
  type RepairOutcome,
  type WorkerReportItem,
} from './autoCorrectionHelpers';

export {
  AUTO_CORRECT_LEVELS,
  type AutoCorrectFeedbackNotice,
  type AutoCorrectLevelId,
  type AutoCorrectLevelInfo,
  type LocalTelemetry,
  type WorkerReportItem,
};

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
      saveTelemetry(updated);
      return updated;
    });
  }, []);

  const applyOutcome = useCallback((outcome: RepairOutcome) => {
    if (outcome.previewCode !== undefined) setPreviewCode(outcome.previewCode);
    if (outcome.l3ContractPassed !== undefined) setL3ContractPassed(outcome.l3ContractPassed);
    if (outcome.l3WorkerReports !== undefined) setL3WorkerReports(outcome.l3WorkerReports);
    if (outcome.cloudPasses !== undefined) setCloudPasses(outcome.cloudPasses);
    if (outcome.casWitnessStatus !== undefined) setCasWitnessStatus(outcome.casWitnessStatus);
    if (outcome.notice) setFeedbackNotice(outcome.notice);
  }, []);

  const runWithProcessing = useCallback(
    async (task: (t0: number) => Promise<RepairOutcome>, fallbackError: string) => {
      setIsProcessing(true);
      setFeedbackNotice(null);
      const t0 = performance.now();
      try {
        applyOutcome(await task(t0));
      } catch (err) {
        setFeedbackNotice({
          type: 'error',
          message: err instanceof Error ? err.message : fallbackError,
        });
      } finally {
        setIsProcessing(false);
      }
    },
    [applyOutcome],
  );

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
    if (language !== 'python') {
      const t0 = performance.now();
      try {
        const result = applyAllLeanFixes(currentCode, l1Actions);
        const duration = Math.round(performance.now() - t0);
        setPreviewCode(result.updatedCode);
        setFeedbackNotice({
          type: 'success',
          message: `L1 Lean 4: Elaborated ${result.appliedCount} Quick Fix action(s) in ${duration}ms.`,
        });
      } catch (err) {
        setFeedbackNotice({
          type: 'error',
          message: err instanceof Error ? err.message : 'L1 repair failed',
        });
      }
      return;
    }
    await runWithProcessing(
      (t0) => executeL1Repair(language, currentCode, allowUnsafe, l1Actions, t0),
      'L1 repair failed',
    );
  }, [allowUnsafe, currentCode, l1Actions, language, runWithProcessing]);

  const handleRunL2 = useCallback(
    () =>
      runWithProcessing(
        (t0) => executeL2Repair(language, currentCode, l2MaxAttempts, t0),
        'L2 feedback failed',
      ),
    [currentCode, l2MaxAttempts, language, runWithProcessing],
  );

  const handleRunL3 = useCallback(
    () =>
      runWithProcessing(
        (t0) => executeL3Repair(language, currentCode, t0),
        'L3 specialized model failed',
      ),
    [currentCode, language, runWithProcessing],
  );

  const handleRunL4 = useCallback(async () => {
    if (!cloudConsentGiven) {
      setFeedbackNotice({
        type: 'warning',
        message: 'Explicit user consent is mandatory before sending proof terms to AXLE Cloud.',
      });
      return;
    }
    await runWithProcessing(
      (t0) => executeL4Repair(currentCode, cloudConsentGiven, t0),
      'L4 cloud repair failed',
    );
  }, [cloudConsentGiven, currentCode, runWithProcessing]);

  const handleRunL5 = useCallback(
    () => runWithProcessing((t0) => executeL5Repair(currentCode, t0), 'L5 CAS failed'),
    [currentCode, runWithProcessing],
  );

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

  const activeLevelInfo = AUTO_CORRECT_LEVELS.find((l) => l.id === activeTab) ?? DEFAULT_LEVEL_INFO;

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
