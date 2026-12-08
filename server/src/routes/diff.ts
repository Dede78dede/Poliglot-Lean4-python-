/**
 * Structural AST Diff Express Routes (Phase 13, Sprint 13.6, DIF2)
 */

import { Router } from 'express';
import { z } from 'zod';
import { structuralDiffEngine } from '../../../src/services/diff/structural-diff';
import { createSuccessEnvelope, createErrorEnvelope } from '../../../src/shared/contracts/result-envelope';
import { getErrorMessage } from '../../../shared/errors/error-utils';

const StructuralDiffBodySchema = z.object({
  originalSource: z.string(),
  modifiedSource: z.string(),
});

export const diffRouter = Router();

diffRouter.post('/structural', (req, res) => {
  const parsed = StructuralDiffBodySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json(
      createErrorEnvelope(
        'INVALID_JSON_INPUT',
        'Both originalSource and modifiedSource must be provided as strings.'
      )
    );
  }

  try {
    const result = structuralDiffEngine.diff(parsed.data.originalSource, parsed.data.modifiedSource);
    return res.json(createSuccessEnvelope(result));
  } catch (err: unknown) {
    return res.status(500).json(
      createErrorEnvelope('STRUCTURAL_DIFF_UNAVAILABLE', getErrorMessage(err))
    );
  }
});
