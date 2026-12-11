import { useSyncExternalStore, useState, useCallback } from 'react';
import { femevEngine } from '../services/femev/femev-engine';
import {
  pastaLeanBridge,
  type TwoFileWorkspaceResult,
} from '../../server/src/services/pastalean/pastalean-bridge';
import {
  leanFlowBridge,
  type LeanFlowFormalizeResult,
} from '../../server/src/services/leanflow/leanflow-bridge';
import {
  leanScreenBridge,
  type LeanScreenFastResult,
  type LeanScreenDeepResult,
} from '../../server/src/services/leanscreen/leanscreen-bridge';
import {
  latexIngestionService,
  type SpanAlignmentLedger,
} from '../../server/src/services/latex/latex-ingestion';
import {
  leanCertBridge,
  type LeanCertVerifyResult,
} from '../../server/src/services/leancert/leancert-bridge';
import { createLogger } from '../../shared/logging/logger';
import { getErrorMessage } from '../../shared/errors/error-utils';

const logger = createLogger('femev-drawer');

export type FemevDrawerTab =
  | 'workflow'
  | 'leanflow'
  | 'pastalean'
  | 'numeric'
  | 'paperproof'
  | 'timeline'
  | 'kernels';

export type NumericVerificationMethod = 'interval' | 'taylor-model' | 'solver';

const DEFAULT_LATEX_INPUT = `\\documentclass{article}
\\begin{document}
\\begin{theorem}[Infinitude of Primes]\\label{thm:primes_infinite}
There are infinitely many prime numbers.
\\end{theorem}
\\begin{lemma}[Prime Divisor]\\label{lem:prime_divisor}
Every integer $n > 1$ has at least one prime divisor.
\\end{lemma}
\\end{document}`;

const DEFAULT_PYTHON_INPUT =
  'def is_even(n: int) -> bool:\n    remainder = n % 2\n    return remainder == 0\n';

export function normalizeFemevPhaseIndex(id: string): number {
  if (id === 'phase1_visual' || id === 'visual_exploration') return 0;
  if (id === 'phase2_conjecture' || id === 'quantitative_conjecture') return 1;
  if (id === 'phase3_heuristic' || id === 'heuristic_validation') return 2;
  if (id === 'phase4_formal_proof' || id === 'formal_proof') return 3;
  return 0;
}

export function useFemevWorkflow() {
  const [activeTab, setActiveTab] = useState<FemevDrawerTab>('workflow');
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
  const [isLungoModalOpen, setIsLungoModalOpen] = useState(false);

  // LeanCert state
  const [numericClaim, setNumericClaim] = useState<string>('sin(x) < 1 for all x in [0, 2]');
  const [numericMethod, setNumericMethod] = useState<NumericVerificationMethod>('interval');
  const [numericResult, setNumericResult] = useState<LeanCertVerifyResult | null>(null);
  const [isVerifyingNumeric, setIsVerifyingNumeric] = useState(false);

  // PastaLean state
  const [pythonInput, setPythonInput] = useState<string>(DEFAULT_PYTHON_INPUT);
  const [isTranslating, setIsTranslating] = useState(false);
  const [translationResult, setTranslationResult] = useState<TwoFileWorkspaceResult | null>(null);

  // LeanFlow & LaTeX state
  const [latexInput, setLatexInput] = useState<string>(DEFAULT_LATEX_INPUT);
  const [paperName, setPaperName] = useState<string>('primes_paper');
  const [isFormalizing, setIsFormalizing] = useState(false);
  const [isProving, setIsProving] = useState(false);
  const [formalizeResult, setFormalizeResult] = useState<LeanFlowFormalizeResult | null>(null);
  const [spanLedger, setSpanLedger] = useState<SpanAlignmentLedger | null>(null);
  const [fastScreen, setFastScreen] = useState<LeanScreenFastResult | null>(null);
  const [deepScreen, setDeepScreen] = useState<LeanScreenDeepResult | null>(null);
  const [isDeepScreening, setIsDeepScreening] = useState(false);
  const [deepBudgetUsd, setDeepBudgetUsd] = useState<number>(2.0);

  const state = useSyncExternalStore(
    femevEngine.subscribe,
    femevEngine.getState.bind(femevEngine),
  );

  const currentPhaseIndex = normalizeFemevPhaseIndex(state.activePhase);

  const handleSimulateVisual = useCallback(async () => {
    await femevEngine.executePhase1Simulation();
  }, []);

  const handleFormulateConjecture = useCallback(() => {
    femevEngine.formulateConjecture();
    femevEngine.transitionToPhase('phase2_conjecture');
  }, []);

  const handleRunHeuristic = useCallback(async () => {
    await femevEngine.runHeuristicValidation();
    femevEngine.transitionToPhase('phase3_heuristic');
  }, []);

  const handleVerifyFormalProof = useCallback(async () => {
    await femevEngine.executeFormalProofVerification();
    femevEngine.transitionToPhase('phase4_formal_proof');
  }, []);

  const handleCopyCode = useCallback((code: string, label: string) => {
    void navigator.clipboard.writeText(code);
    setCopyFeedback(label);
    setTimeout(() => setCopyFeedback(null), 2000);
  }, []);

  const handleVerifyNumeric = useCallback(async () => {
    setIsVerifyingNumeric(true);
    try {
      const res = await leanCertBridge.verifyNumeric({
        claim: numericClaim,
        method: numericMethod,
      });
      setNumericResult(res);
    } catch (err: unknown) {
      logger.error('LeanCert verification error', undefined, { error: getErrorMessage(err) });
    } finally {
      setIsVerifyingNumeric(false);
    }
  }, [numericClaim, numericMethod]);

  const handlePastaLeanTranslate = useCallback(async () => {
    setIsTranslating(true);
    try {
      const res = await pastaLeanBridge.generateTwoFileBundle({
        pythonCode: pythonInput,
        target: 'command',
      });
      setTranslationResult(res);
    } catch (err: unknown) {
      logger.error('PastaLean translation failed', undefined, { error: getErrorMessage(err) });
    } finally {
      setIsTranslating(false);
    }
  }, [pythonInput]);

  const handleFormalize = useCallback(async () => {
    setIsFormalizing(true);
    try {
      const envs = latexIngestionService.extractEnvironments(latexInput);
      const res = await leanFlowBridge.formalize({
        sourcePath: `docs/${paperName}.tex`,
        projectName: paperName,
        provider: 'lemex',
        latexSource: latexInput,
      });
      setFormalizeResult(res);

      const formalDict: Record<string, { fqn: string; hasSorry: boolean }> = {};
      for (const d of res.declarations) {
        formalDict[d.sourceLabel] = { fqn: d.leanName, hasSorry: d.hasSorry };
      }
      setSpanLedger(latexIngestionService.generateSpanLedger(paperName, envs, formalDict));

      if (res.declarations[0]) {
        const fast = await leanScreenBridge.checkFast({
          informal: res.declarations[0].statement,
          lean: res.declarations[0].leanStatement,
          declarationName: res.declarations[0].leanName,
        });
        setFastScreen(fast);
      }
    } catch (err: unknown) {
      logger.error('LeanFlow formalization failed', undefined, { error: getErrorMessage(err) });
    } finally {
      setIsFormalizing(false);
    }
  }, [latexInput, paperName]);

  const handleProve = useCallback(async () => {
    if (!formalizeResult) return;
    setIsProving(true);
    try {
      await leanFlowBridge.prove({
        projectPath: formalizeResult.projectPath,
        researchWorkers: 3,
        cleanRoom: true,
      });

      if (spanLedger) {
        const envs = latexIngestionService.extractEnvironments(latexInput);
        const formalDict: Record<string, { fqn: string; hasSorry: boolean }> = {};
        for (const d of formalizeResult.declarations) {
          formalDict[d.sourceLabel] = { fqn: d.leanName, hasSorry: false };
        }
        setSpanLedger(latexIngestionService.generateSpanLedger(paperName, envs, formalDict));
      }
    } catch (err: unknown) {
      logger.error('LeanFlow proving failed', undefined, { error: getErrorMessage(err) });
    } finally {
      setIsProving(false);
    }
  }, [formalizeResult, latexInput, paperName, spanLedger]);

  const handleRunDeepScreen = useCallback(async () => {
    if (!formalizeResult || !formalizeResult.declarations[0]) return;
    setIsDeepScreening(true);
    try {
      const decl = formalizeResult.declarations[0];
      const deep = await leanScreenBridge.checkDeep(
        {
          informal: decl.statement,
          lean: decl.leanStatement,
          declarationName: decl.leanName,
        },
        deepBudgetUsd,
      );
      setDeepScreen(deep);
    } catch (err: unknown) {
      logger.error('leanscreen deep screen failed', undefined, { error: getErrorMessage(err) });
    } finally {
      setIsDeepScreening(false);
    }
  }, [deepBudgetUsd, formalizeResult]);

  return {
    state,
    activeTab,
    setActiveTab,
    copyFeedback,
    isLungoModalOpen,
    setIsLungoModalOpen,
    currentPhaseIndex,
    numericClaim,
    setNumericClaim,
    numericMethod,
    setNumericMethod,
    numericResult,
    isVerifyingNumeric,
    pythonInput,
    setPythonInput,
    isTranslating,
    translationResult,
    latexInput,
    setLatexInput,
    paperName,
    setPaperName,
    isFormalizing,
    isProving,
    formalizeResult,
    spanLedger,
    fastScreen,
    deepScreen,
    isDeepScreening,
    deepBudgetUsd,
    setDeepBudgetUsd,
    handleSimulateVisual,
    handleFormulateConjecture,
    handleRunHeuristic,
    handleVerifyFormalProof,
    handleCopyCode,
    handleVerifyNumeric,
    handlePastaLeanTranslate,
    handleFormalize,
    handleProve,
    handleRunDeepScreen,
  };
}
