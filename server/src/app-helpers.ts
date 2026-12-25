/**
 * Middleware, health/readiness handlers, and dependency wiring helpers
 * for the Express application factory (`server/src/app.ts`).
 */

import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { MOUNTED_DOMAIN_ROUTES_COUNT, ROUTE_MANIFEST } from './routes/route-manifest';
import { KiminaClientProxy } from './services/kimina-client-proxy';
import { resolveKiminaConfig } from './config/kimina-config';
import { LeanProjectRunner } from './services/lean-project-runner';
import { resolveLeanRunnerConfig } from './config/lean-runner-config';
import { ProofCoordinator } from './services/proof/proof-coordinator';
import { AxleAdvancedService } from './services/proof/axle-advanced';
import { BlueprintSyncService } from './services/proof/blueprint-sync';
import { WorkspaceStore } from './services/collaboration/workspace-store';
import { ConsensusExecutionOrchestrator } from './services/verification/consensus-orchestrator';
import {
  createAuthMiddleware,
  createMcpAuthMiddleware,
  requireRole,
  resolveIsolationMode,
} from './middleware/auth';
import { createRateLimitMiddleware } from './middleware/rate-limit';
import type { AppRole } from '../../shared/auth/roles';
import { TokenVault, tokenVault } from './services/auth/token-vault';
import { backendOtelEngine } from '../../shared/observability/otel-backend';
import { runWithTraceContext } from '../../shared/logging/logger';
import {
  buildOAuthProtectedResourceMetadata,
  isAllowedOrigin,
  resolveCanonicalBaseUrl,
} from '../../shared/security/mcp-origin';
import type { PersistenceHealth, PersistenceStore } from './persistence/persistence-types';
import { createPersistenceStoreSync } from './persistence/persistence-factory';
import { UserStore, userStore } from './services/auth/user-store';
import { getErrorMessage } from '../../shared/errors/error-utils';

export interface CreateAppOptions {
  readonly kiminaProxy?: KiminaClientProxy;
  readonly leanRunner?: LeanProjectRunner;
  readonly workspaceStore?: WorkspaceStore;
  readonly persistence?: PersistenceStore;
  readonly tokenVault?: TokenVault;
  readonly userStore?: UserStore;
  readonly settingsStoragePath?: string;
  readonly chatStoragePath?: string;
}

export function requireRoleForWrites(...roles: AppRole[]): RequestHandler {
  const guard = requireRole(...roles);
  return function writeGuard(req: Request, res: Response, next: NextFunction): void {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      next();
      return;
    }
    guard(req, res, next);
  };
}

/**
 * Strict CORS Origin Middleware (never emits Access-Control-Allow-Origin: * on /api/v1/*)
 */
export function strictCorsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  if (origin && isAllowedOrigin(origin, req.headers.host)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-Polyglot-Test-Secret, X-GitHub-Token, X-Session-Id, X-Tenant-Id, Mcp-Method, Mcp-Name, X-Mcp-Token, X-Correlation-ID, traceparent, tracestate',
  );
  if (req.method === 'OPTIONS') {
    if (origin && !isAllowedOrigin(origin, req.headers.host)) {
      res.sendStatus(403);
      return;
    }
    res.sendStatus(204);
    return;
  }
  next();
}

/**
 * Conditional OpenTelemetry Trace Correlation Middleware
 */
export function otelTraceMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (!backendOtelEngine.isEnabled()) {
    next();
    return;
  }
  const startTime = Date.now();
  const rawTraceparent = typeof req.headers.traceparent === 'string' ? req.headers.traceparent : '';
  const rawTracestate = typeof req.headers.tracestate === 'string' ? req.headers.tracestate : undefined;
  const parentCtx = rawTraceparent ? backendOtelEngine.parseTraceparent(rawTraceparent) : null;
  const serverSpanCtx = backendOtelEngine.createChildSpanContext(parentCtx, rawTracestate);

  res.setHeader('X-Trace-ID', serverSpanCtx.traceId);
  res.on('finish', () => {
    const endTime = Date.now();
    backendOtelEngine.recordSpan({
      spanId: serverSpanCtx.spanId,
      traceId: serverSpanCtx.traceId,
      ...(serverSpanCtx.parentSpanId ? { parentSpanId: serverSpanCtx.parentSpanId } : {}),
      name: `http_${req.method}_${req.path}`,
      startTime,
      endTime,
      durationMs: endTime - startTime,
      attributes: {
        'http.method': req.method,
        'http.status_code': res.statusCode,
      },
      status: { code: res.statusCode >= 500 ? 'ERROR' : 'OK' },
      events: [],
    });
  });

  runWithTraceContext(serverSpanCtx, () => next());
}

export function buildApiHealthPayload(): Record<string, unknown> {
  return {
    status: 'healthy',
    phase: '15.2',
    compiler: 'annotation',
    virtualization: 'react-window-v2',
    wcag: '2.2-AA',
    proofReuse: true,
    proposalLoop: true,
    translationFidelity: true,
    resultEnvelope: true,
    contractParity: true,
    nativeNotebook: true,
    configManager: true,
    crossArtifactSearch: true,
    structuralDiff: true,
    tokenVault: true,
    securityObservability: true,
    kiminaMounted: true,
    projectsMounted: true,
    telemetryMounted: true,
    proofAutomationMounted: true,
    authMounted: true,
    rbacEnabled: true,
    allRoutersMounted: true,
    mountedRoutesCount: MOUNTED_DOMAIN_ROUTES_COUNT,
    routeManifestEntries: ROUTE_MANIFEST.length,
  };
}

export function sendProtectedResourceMetadata(resourcePath: string): RequestHandler {
  return (req: Request, res: Response): void => {
    const baseUrl = resolveCanonicalBaseUrl(req.headers);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.status(200).json(buildOAuthProtectedResourceMetadata(baseUrl, resourcePath));
  };
}

export function createAppDependencies(options: CreateAppOptions) {
  const configuredDialect = process.env.POLYGLOT_DB_DIALECT?.trim().toLowerCase();
  const persistence =
    options.persistence ??
    (configuredDialect === 'sqlite' || configuredDialect === 'memory'
      ? createPersistenceStoreSync()
      : undefined);

  const activeTokenVault =
    options.tokenVault ?? (persistence ? new TokenVault({ persistence }) : tokenVault);
  activeTokenVault.ensureEnvBootstrapToken();

  const activeUserStore =
    options.userStore ?? (persistence ? new UserStore({ persistence }) : userStore);

  const kiminaConfig = resolveKiminaConfig();
  const kiminaProxy = options.kiminaProxy ?? new KiminaClientProxy(kiminaConfig);
  const leanRunnerConfig = resolveLeanRunnerConfig();
  const leanRunner = options.leanRunner ?? new LeanProjectRunner(leanRunnerConfig);
  const proofCoordinator = new ProofCoordinator();
  const axleService = new AxleAdvancedService();
  const blueprintSync = new BlueprintSyncService();
  const consensusOrchestrator = new ConsensusExecutionOrchestrator(kiminaProxy, leanRunner);
  const workspaceStore =
    options.workspaceStore ??
    new WorkspaceStore({
      orchestrator: consensusOrchestrator,
      persistence,
    });

  const isolationMode = resolveIsolationMode(persistence?.dialect);
  const activeAuthMiddleware = createAuthMiddleware(activeTokenVault, isolationMode);
  const activeMcpAuthMiddleware = createMcpAuthMiddleware(activeTokenVault, isolationMode);
  const appStandardRateLimiter = createRateLimitMiddleware({
    windowMs: 60_000,
    maxRequests: 100,
    envMaxVar: 'RATE_LIMIT_MAX',
  });
  const appMcpRateLimiter = createRateLimitMiddleware({
    windowMs: 60_000,
    maxRequests: 30,
    keyPrefix: 'mcp',
  });

  return {
    persistence,
    activeTokenVault,
    activeUserStore,
    kiminaConfig,
    kiminaProxy,
    leanRunnerConfig,
    leanRunner,
    proofCoordinator,
    axleService,
    blueprintSync,
    workspaceStore,
    activeAuthMiddleware,
    activeMcpAuthMiddleware,
    appStandardRateLimiter,
    appMcpRateLimiter,
  };
}

export function createReadyzHandler(deps: ReturnType<typeof createAppDependencies>): RequestHandler {
  return async (_req: Request, res: Response): Promise<void> => {
    const checkPersistence = async (): Promise<PersistenceHealth | null> => {
      if (!deps.persistence) return null;
      try {
        return await deps.persistence.healthcheck();
      } catch (err) {
        return {
          dialect: deps.persistence.dialect,
          ok: false,
          latencyMs: 0,
          tenantCount: 0,
          error: getErrorMessage(err),
        };
      }
    };

    const [kiminaReady, runnerReady, persistHealth] = await Promise.all([
      deps.kiminaConfig.mode === 'real' ? deps.kiminaProxy.checkReady() : Promise.resolve(false),
      deps.leanRunnerConfig.mode === 'real' ? deps.leanRunner.checkReady() : Promise.resolve(false),
      checkPersistence(),
    ]);

    const persistenceReady = !persistHealth || persistHealth.ok;
    const isReady =
      persistenceReady &&
      (deps.kiminaConfig.mode !== 'real' || (Boolean(deps.kiminaConfig.baseUrl) && kiminaReady)) &&
      (deps.leanRunnerConfig.mode !== 'real' || (Boolean(deps.leanRunnerConfig.runnerUrl) && runnerReady));

    if (isReady) {
      res.status(200).json({
        status: 'ready',
        timestamp: new Date().toISOString(),
        kimina: { mode: deps.kiminaConfig.mode, reachable: kiminaReady },
        runner: { mode: deps.leanRunnerConfig.mode, reachable: runnerReady },
        ...(persistHealth ? { persistence: persistHealth } : {}),
      });
      return;
    }

    res.status(503).json({
      status: 'not_ready',
      error: !persistenceReady
        ? `Persistence readiness check failed: ${persistHealth?.error ?? 'unavailable'}`
        : 'Kimina or Lake runner service unconfigured or unreachable in real mode',
      kimina: { mode: deps.kiminaConfig.mode, reachable: kiminaReady },
      runner: { mode: deps.leanRunnerConfig.mode, reachable: runnerReady },
      ...(persistHealth ? { persistence: persistHealth } : {}),
    });
  };
}
