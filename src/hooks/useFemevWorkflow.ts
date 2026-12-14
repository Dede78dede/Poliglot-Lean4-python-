import { useSyncExternalStore, useState, useCallback } from 'react';
import { femevEngine } from '../services/femev/femev-engine';

export type FemevDrawerTab = 'workflow' | 'paperproof' | 'timeline' | 'kernels';

export function normalizeFemevPhaseIndex(id: string): number {
  if (id === 'phase1_visual' || id === 'visual_exploration') return 0;
  if (id === 'phase2_conjecture' || id === 'quantitative_conjecture') return 1;
  if (id === 'phase3_heuristic' || id === 'heuristic_validation') return 2;
  if (id === 'phase4_formal_proof' || id === 'formal_proof') return 3;
  return 0;
}

export function useFemevWorkflow() {
  const [activeTab, setActiveTab] = useState<FemevDrawerTab>('workflow');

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

  return {
    state,
    activeTab,
    setActiveTab,
    currentPhaseIndex,
    handleSimulateVisual,
    handleFormulateConjecture,
    handleRunHeuristic,
    handleVerifyFormalProof,
  };
}
