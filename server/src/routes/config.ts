/**
 * Dynamic Config Discovery & Adaptive Recommendation Express Routes (Phase 13, Sprint 13.4, CFG3)
 */

import { Router } from 'express';
import { z } from 'zod';
import { configManager, type SystemSignals } from '../../../shared/config/config-manager';
import { featureFlagRegistry } from '../../../shared/flags/feature-flag-registry';
import { createErrorEnvelope, createSuccessEnvelope } from '../../../shared/contracts/result-envelope';
import {
  SETUP_SECRETS_CATALOG,
  type SecretReadinessEntry,
} from '../../../shared/config/setup-secrets-catalog';
import { INTERNAL_SERVER_SECRETS_CATALOG } from '../config/internal-secrets-catalog';
import { isGeminiConfigured } from '../services/ai/gemini-proxy';

const ConfigSignalsQuerySchema = z.object({
  memoryGb: z.coerce.number().finite().nonnegative().optional().default(32),
  vramGb: z.coerce.number().finite().nonnegative().optional().default(16),
  concurrencyCores: z.coerce.number().finite().positive().optional().default(12),
  theorems: z.coerce.number().finite().nonnegative().optional().default(15),
  cacheMissRate: z.coerce.number().finite().min(0).max(1).optional().default(0.42),
  meanSolveTimeMs: z.coerce.number().finite().nonnegative().optional().default(850),
  throughput: z.coerce.number().finite().nonnegative().optional().default(14.2),
  searchLatency: z.coerce.number().finite().nonnegative().optional().default(65),
  memoryMb: z.coerce.number().finite().nonnegative().optional().default(240),
});

const ConfigApplyBodySchema = z.object({
  userConfirmed: z.boolean().optional().default(false),
});

export const configRouter = Router();

// GET /api/v1/config/proposals - Evaluate system signals and retrieve ranked proposals
configRouter.get('/proposals', (req, res) => {
  if (!featureFlagRegistry.isEnabled('ENABLE_CONFIG_MANAGER')) {
    return res.status(403).json(
      createErrorEnvelope('FORBIDDEN_OPERATION', 'Adaptive Config Manager is disabled by feature flag.')
    );
  }

  const queryParsed = ConfigSignalsQuerySchema.safeParse(req.query);
  if (!queryParsed.success) {
    return res.status(400).json(
      createErrorEnvelope('INVALID_JSON_INPUT', 'Invalid config signal query parameters.')
    );
  }
  const q = queryParsed.data;

  const signals: SystemSignals = {
    hardware: {
      memoryGb: q.memoryGb,
      vramGb: q.vramGb,
      concurrencyCores: q.concurrencyCores,
      detectedAt: new Date().toISOString(),
    },
    usage: {
      activeTheoremsPerDay: q.theorems,
      cacheMissRate: q.cacheMissRate,
      meanSolveTimeMs: q.meanSolveTimeMs,
      observedAt: new Date().toISOString(),
    },
    benchmark: {
      oProverThroughput: q.throughput,
      miniSearchLatencyMs: q.searchLatency,
      memoryFootprintMb: q.memoryMb,
      benchmarkedAt: new Date().toISOString(),
    },
  };

  const proposals = configManager.generateProposals(signals);
  return res.json(createSuccessEnvelope(proposals));
});

// POST /api/v1/config/proposals/:id/apply - Apply proposal with mandatory userConfirmed flag
configRouter.post('/proposals/:id/apply', (req, res) => {
  if (!featureFlagRegistry.isEnabled('ENABLE_CONFIG_MANAGER')) {
    return res.status(403).json(
      createErrorEnvelope('FORBIDDEN_OPERATION', 'Adaptive Config Manager is disabled by feature flag.')
    );
  }

  const id = String(req.params.id ?? '').trim();
  const bodyParsed = ConfigApplyBodySchema.safeParse(req.body ?? {});
  if (!id || !bodyParsed.success) {
    return res.status(400).json(
      createErrorEnvelope('INVALID_JSON_INPUT', 'Invalid proposal apply request.')
    );
  }

  const envelope = configManager.applyProposal(id, { userConfirmed: bodyParsed.data.userConfirmed });
  const status = envelope.ok ? 200 : envelope.error.httpStatus ?? 400;
  return res.status(status).json(envelope);
});

// POST /api/v1/config/proposals/:id/dismiss - Dismiss proposal for 90 days
configRouter.post('/proposals/:id/dismiss', (req, res) => {
  if (!featureFlagRegistry.isEnabled('ENABLE_CONFIG_MANAGER')) {
    return res.status(403).json(
      createErrorEnvelope('FORBIDDEN_OPERATION', 'Adaptive Config Manager is disabled by feature flag.')
    );
  }

  const id = String(req.params.id ?? '').trim();
  if (!id) {
    return res.status(400).json(createErrorEnvelope('INVALID_JSON_INPUT', 'Proposal id is required.'));
  }
  configManager.dismissProposal(id);
  return res.json(createSuccessEnvelope({ dismissedId: id, cooldownDays: 90 }));
});

// GET /api/v1/config/audit-log - Retrieve audit log of applied configurations
configRouter.get('/audit-log', (_req, res) => {
  return res.json(createSuccessEnvelope(configManager.getAuditLog()));
});

// GET /api/v1/config/secrets-status - Read-only boolean readiness flags (never exposes values or lengths)
configRouter.get('/secrets-status', (_req, res) => {
  const combinedCatalog = [...SETUP_SECRETS_CATALOG, ...INTERNAL_SERVER_SECRETS_CATALOG];
  const entries: SecretReadinessEntry[] = combinedCatalog.map((item) => {
    const raw = process.env[item.envVar]?.trim();
    const configured =
      item.envVar === 'GEMINI_API_KEY'
        ? isGeminiConfigured(process.env)
        : Boolean(raw && (!item.minLength || raw.length >= item.minLength));
    return {
      envVar: item.envVar,
      configured,
      category: item.category,
      requirement: item.requirement,
      descriptor: item,
    };
  });

  return res.json(createSuccessEnvelope({ entries }));
});
