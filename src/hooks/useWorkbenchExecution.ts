import { useState, useCallback } from 'react';
import { executionStore } from '../services/execution/execution-store';
import { useStoreSelector } from '../services/stores/use-store-selector';
import { executeLean, executeLeanConsensus } from '../services/lean-executor';
import { ExecutionError } from '../types/execution';
import { useAuthContext } from '../context/AuthContext';
import { usePyodideContext } from '../context/PyodideContext';
import { EXECUTION_STATUS, LANGUAGES } from '../constants/navigation';

export interface UseWorkbenchExecutionOptions {
  readonly currentCode: string;
  readonly currentLanguage: string;
}

export function useWorkbenchExecution({
  currentCode,
  currentLanguage,
}: UseWorkbenchExecutionOptions) {
  const auth = useAuthContext();
  const pyodide = usePyodideContext();
  const [isCancellingPython, setIsCancellingPython] = useState(false);

  const executionState = useStoreSelector(executionStore, (s) => s);

  const handleExecute = useCallback(async () => {
    if (currentLanguage === LANGUAGES.PYTHON) {
      setIsCancellingPython(false);
      executionStore.startExecution('python');
      try {
        const res = await pyodide.execute(currentCode, 15_000);
        executionStore.completeExecution(res, 'python');
      } catch (err: unknown) {
        executionStore.failExecution(
          err instanceof ExecutionError
            ? err
            : new ExecutionError(
                'PYODIDE_EXECUTION_FAILED',
                err instanceof Error ? err.message : String(err),
              ),
          'python',
        );
      } finally {
        setIsCancellingPython(false);
      }
      return;
    }

    if (!auth.authenticated) {
      auth.openAuthModal();
      executionStore.failExecution(
        new ExecutionError(
          'INVALID_REQUEST',
          'Autenticazione richiesta per eseguire il verificatore Lean sul server.',
          { reason: 'AUTH_REQUIRED' },
        ),
        'lean',
      );
      return;
    }

    if (!auth.hasPermission('proof:verify')) {
      executionStore.failExecution(
        new ExecutionError(
          'INVALID_REQUEST',
          `Il ruolo attivo (${auth.activeRole ?? 'viewer'}) non dispone del permesso proof:verify.`,
          { reason: 'FORBIDDEN_ROLE' },
        ),
        'lean',
      );
      return;
    }

    executionStore.startExecution('lean');
    try {
      const res = await executeLeanConsensus({
        language: LANGUAGES.LEAN4,
        code: currentCode,
        timeoutMs: 15_000,
      });
      executionStore.completeExecution(res, 'lean');
    } catch (err: unknown) {
      const executionErr =
        err instanceof ExecutionError
          ? err
          : new ExecutionError(
              'LEAN_EXECUTION_FAILED',
              err instanceof Error ? err.message : String(err),
            );
      executionStore.failExecution(executionErr, 'lean');
    }
  }, [auth, currentCode, currentLanguage, pyodide]);

  const handleExecuteSingleEngine = useCallback(async () => {
    if (!auth.authenticated) {
      auth.openAuthModal();
      executionStore.failExecution(
        new ExecutionError(
          'INVALID_REQUEST',
          'Autenticazione richiesta per eseguire il verificatore Lean sul server.',
          { reason: 'AUTH_REQUIRED' },
        ),
        'lean',
      );
      return;
    }

    if (!auth.hasPermission('proof:verify')) {
      executionStore.failExecution(
        new ExecutionError(
          'INVALID_REQUEST',
          `Il ruolo attivo (${auth.activeRole ?? 'viewer'}) non dispone del permesso proof:verify.`,
          { reason: 'FORBIDDEN_ROLE' },
        ),
        'lean',
      );
      return;
    }

    executionStore.startExecution('lean');
    try {
      const res = await executeLean({
        language: LANGUAGES.LEAN4,
        code: currentCode,
        timeoutMs: 10_000,
      });
      executionStore.completeExecution(res, 'lean');
    } catch (err: unknown) {
      const executionErr =
        err instanceof ExecutionError
          ? err
          : new ExecutionError(
              'LEAN_EXECUTION_FAILED',
              err instanceof Error ? err.message : String(err),
            );
      executionStore.failExecution(executionErr, 'lean');
    }
  }, [auth, currentCode]);

  const handleCancelPython = useCallback(() => {
    setIsCancellingPython(true);
    pyodide.cancelExecution?.();
  }, [pyodide]);

  const compilerOutputText =
    executionState.kind === EXECUTION_STATUS.COMPLETED
      ? `${executionState.result.stdout}\n${executionState.result.stderr}`.trim()
      : executionState.kind === EXECUTION_STATUS.FAILED
      ? executionState.error.message
      : '';

  return {
    auth,
    pyodide,
    executionState,
    isCancellingPython,
    compilerOutputText,
    handleExecute,
    handleExecuteSingleEngine,
    handleCancelPython,
  };
}
