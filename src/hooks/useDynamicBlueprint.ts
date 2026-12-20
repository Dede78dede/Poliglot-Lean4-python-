import { useMemo } from 'react';
import {
  extractBlueprintDAG,
  type SourceFilePayload,
} from '../../shared/collaboration/blueprint-extractor';
import type { BlueprintEdge, BlueprintNode } from '../../shared/types/blueprint';
import type { ExecutionState } from '../types/execution';
import { EXECUTION_STATUS, LANGUAGES } from '../constants/navigation';

export interface BlueprintSummary {
  readonly layersCount: number;
  readonly acyclic: boolean;
  readonly cycles: readonly (readonly string[])[];
  readonly hybridComplexityScore: number;
}

export interface UseDynamicBlueprintOptions {
  readonly files: Record<string, string>;
  readonly executionState: ExecutionState;
}

export function useDynamicBlueprint({
  files,
  executionState,
}: UseDynamicBlueprintOptions): {
  readonly blueprintNodes: readonly BlueprintNode[];
  readonly blueprintEdges: readonly BlueprintEdge[];
  readonly blueprintSummary: BlueprintSummary;
} {
  return useMemo(() => {
    const sources: SourceFilePayload[] = Object.entries(files).map(([path, content]) => ({
      path,
      content,
      language: path.endsWith('.lean') ? 'lean4' : 'python',
    }));

    const dag = extractBlueprintDAG(sources);

    const leanFailed =
      executionState.kind === EXECUTION_STATUS.FAILED &&
      executionState.language === LANGUAGES.LEAN4;
    const pythonFailed =
      executionState.kind === EXECUTION_STATUS.FAILED &&
      executionState.language === LANGUAGES.PYTHON;

    const nodes = dag.nodes.map((node) => {
      if (leanFailed && node.language === 'lean4') {
        return {
          ...node,
          status: 'unproven' as const,
          openGoals: [executionState.error.message],
        };
      }
      if (pythonFailed && node.language === 'python') {
        return {
          ...node,
          status: 'unproven' as const,
          openGoals: [executionState.error.message],
        };
      }
      return node;
    });

    return {
      blueprintNodes: nodes,
      blueprintEdges: dag.edges,
      blueprintSummary: {
        layersCount: dag.layersCount,
        acyclic: dag.acyclic,
        cycles: dag.cycles,
        hybridComplexityScore: dag.hybridComplexityScore,
      },
    };
  }, [executionState, files]);
}
