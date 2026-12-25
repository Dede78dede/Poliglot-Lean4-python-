/**
 * Express Application Factory
 *
 * Centralizes middleware, RBAC auth enforcement, OpenTelemetry trace correlation,
 * health/readiness probes, and all 27 backend routers so both server.ts and
 * Supertest integration suites execute identical routing behavior.
 */

import express, { type Express } from 'express';
import { proofReuseRouter } from './routes/proof-reuse';
import { proposalLoopRouter } from './routes/proposal-loop';
import { translationRouter } from './routes/translation';
import { contractsRouter } from './routes/contracts';
import { notebookRouter } from './routes/notebook';
import { configRouter } from './routes/config';
import { searchRouter } from './routes/search';
import { diffRouter } from './routes/diff';
import { createMcpServerRouter } from './routes/mcp-server-router';
import { createLeanRouter } from './routes/lean';
import { createProjectsRouter } from './routes/projects';
import { createTelemetryRouter } from './routes/telemetry';
import { createProofAutomationRouter } from './routes/proof-automation';
import { createPublicAuthRouter, createProtectedAuthRouter } from './routes/auth';
import { createAiRouter } from './routes/ai';
import { createDebugRouter } from './routes/debug';
import { createAutoCorrectRouter } from './routes/autocorrect';
import { createAutomationRouter, exportProjectBundleHandler } from './routes/automation';
import { createBlueprintRouter } from './routes/blueprint';
import { createChatRouter } from './routes/chat';
import { createDiscoveryRouter } from './routes/discovery';
import { createFemevRouter } from './routes/femev';
import { createFilesRouter } from './routes/files';
import { createGitHubAuthRouter } from './routes/github-auth';
import { createHealthRouter, createReadinessRouter } from './routes/health';
import { createInteractRouter } from './routes/interact';
import { createSettingsRouter } from './routes/settings';
import { createWorkspaceArchiveRouter } from './routes/workspace';
import { createWorkspacesRouter } from './routes/workspaces';
import { mcpOriginMiddleware, requireRole } from './middleware/auth';
import { APP_ROLES } from '../../shared/auth/roles';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { centralErrorHandler } from './middleware/error-handler';
import { createSecurityHeadersMiddleware } from './middleware/security-headers';
import {
  buildApiHealthPayload,
  createAppDependencies,
  createReadyzHandler,
  otelTraceMiddleware,
  requireRoleForWrites,
  sendProtectedResourceMetadata,
  strictCorsMiddleware,
  type CreateAppOptions,
} from './app-helpers';

export type { CreateAppOptions } from './app-helpers';

export function createApp(options: CreateAppOptions = {}): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(createSecurityHeadersMiddleware());

  if (process.env.ENABLE_YJS_COLLABORATION === 'true') {
    featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);
  }

  app.use(express.json({ limit: '10mb' }));
  app.use(strictCorsMiddleware);
  app.use(otelTraceMiddleware);

  const deps = createAppDependencies(options);

  // Public Health, Liveness, and Readiness Endpoints
  app.get('/healthz', (_req, res) => {
    res.status(200).json({ status: 'ok', timestamp: new Date().toISOString() });
  });
  app.get('/readyz', createReadyzHandler(deps));
  app.get('/api/health', (_req, res) => {
    res.json(buildApiHealthPayload());
  });
  app.get('/api/v1/health', createHealthRouter(deps.kiminaProxy));
  app.get('/api/v1/ready', createReadinessRouter());

  // Public RFC 9728 OAuth 2.0 Protected Resource Metadata for MCP Discovery
  app.get('/.well-known/oauth-protected-resource', sendProtectedResourceMetadata('/mcp'));
  app.get('/.well-known/oauth-protected-resource/mcp', sendProtectedResourceMetadata('/mcp'));
  app.get('/.well-known/oauth-protected-resource/api/v1/mcp', sendProtectedResourceMetadata('/api/v1/mcp'));

  // MCP 2026-07-28 Endpoint (Strict Origin + Rate limit + Bearer/Token auth)
  const mcpRouter = createMcpServerRouter();
  app.use('/mcp', deps.appMcpRateLimiter, mcpOriginMiddleware, deps.activeMcpAuthMiddleware, mcpRouter);
  app.use('/api/v1/mcp', deps.appMcpRateLimiter, mcpOriginMiddleware, deps.activeMcpAuthMiddleware, mcpRouter);

  // Public Authentication Entry Points (/status, /bootstrap, /login)
  app.use('/api/v1/auth', deps.appStandardRateLimiter, createPublicAuthRouter(deps.activeUserStore, deps.activeTokenVault));

  // Authenticated /api/v1 Gate (Standard rate limit + Bearer Token / RBAC Middleware)
  app.use('/api/v1', deps.appStandardRateLimiter, deps.activeAuthMiddleware);
  app.use('/api/v1/auth', createProtectedAuthRouter(deps.activeUserStore, deps.activeTokenVault));

  const verifyGuard = requireRoleForWrites(APP_ROLES.ADMIN, APP_ROLES.VERIFIER);
  const contributeGuard = requireRoleForWrites(APP_ROLES.ADMIN, APP_ROLES.VERIFIER, APP_ROLES.COLLABORATOR);

  // Core Kernel & Project Routers
  app.use('/api/v1/lean', verifyGuard, createLeanRouter(deps.kiminaProxy, deps.leanRunner));
  app.post(
    '/api/v1/projects/:id/export-bundle',
    requireRole(APP_ROLES.ADMIN, APP_ROLES.VERIFIER),
    exportProjectBundleHandler,
  );
  app.use('/api/v1/projects', contributeGuard, createProjectsRouter(deps.leanRunner));

  // Proof, Translation, Contracts, Notebook, Config, Search, Diff
  app.use('/api/v1/proof/reuse', contributeGuard, proofReuseRouter);
  app.use('/api/v1/proof/proposal-loop', contributeGuard, proposalLoopRouter);
  app.use('/api/v1/translation', contributeGuard, translationRouter);
  app.use('/api/v1/contracts', contributeGuard, contractsRouter);
  app.use('/api/v1/notebook', contributeGuard, notebookRouter);
  app.use('/api/v1/config', requireRoleForWrites(APP_ROLES.ADMIN), configRouter);
  app.use('/api/v1/search', contributeGuard, searchRouter);
  app.use('/api/v1/diff', contributeGuard, diffRouter);
  app.use(
    '/api/v1/proof',
    contributeGuard,
    createProofAutomationRouter(deps.proofCoordinator, deps.axleService, deps.blueprintSync, deps.workspaceStore),
  );
  app.use('/api/v1/telemetry', contributeGuard, createTelemetryRouter());
  app.use('/api/v1/debug', requireRole(APP_ROLES.ADMIN), createDebugRouter());

  // Workbench Routers (Sprint 2 Full Backend Exposure)
  app.use('/api/v1/ai', contributeGuard, createAiRouter());
  app.use('/api/v1/autocorrect', contributeGuard, createAutoCorrectRouter());
  app.use('/api/v1/automation', verifyGuard, createAutomationRouter());
  app.use('/api/v1/blueprint', contributeGuard, createBlueprintRouter(deps.workspaceStore));
  app.use(
    '/api/v1/chat',
    contributeGuard,
    createChatRouter({ storagePath: options.chatStoragePath, persistence: deps.persistence }),
  );
  app.use('/api/v1/discovery', contributeGuard, createDiscoveryRouter());
  app.use('/api/v1/femev', contributeGuard, createFemevRouter());
  app.use('/api/v1/files', contributeGuard, createFilesRouter());
  app.use('/api/v1/auth/github', contributeGuard, createGitHubAuthRouter());
  app.use(
    '/api/v1/settings',
    createSettingsRouter({ storagePath: options.settingsStoragePath, persistence: deps.persistence }),
  );
  app.use('/api/v1/workspace', verifyGuard, createWorkspaceArchiveRouter());
  app.post(
    '/api/v1/workspaces/:id/blueprint/verify',
    requireRole(APP_ROLES.ADMIN, APP_ROLES.VERIFIER),
  );
  app.use('/api/v1/workspaces', contributeGuard, createWorkspacesRouter(deps.workspaceStore));
  app.use('/api/v1', contributeGuard, createInteractRouter(deps.kiminaProxy));

  app.use(centralErrorHandler);

  return app;
}
