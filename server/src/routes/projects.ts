/**
 * Lean Project & VFS Session Routes (`/api/v1/projects`)
 *
 * Manages isolated Lean 4 session files, Lake builds, SSE build logs,
 * pinned session persistence, and LSpec CI workflow template generation.
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import fs from 'fs/promises';
import path from 'path';
import { z } from 'zod';
import {
  type LeanProjectRunner,
  ToolchainNotInstalledError,
} from '../services/lean-project-runner';
import {
  AVAILABLE_LEAN_TOOLCHAINS,
  DEFAULT_LEAN_TOOLCHAIN,
} from '../config/lean-runner-config';
import { sessionManager } from '../services/session-manager';
import { assertPathContained } from '../services/verification/server-provenance';
import { featureFlagRegistry } from '../../../src/services/flags/feature-flag-registry';
import { lspecCiTemplateGenerator, type LSpecCiTemplateOptions } from '../services/lean-tooling/lspec-ci-template-generator';
import { BridgeError } from '../../../src/services/errors/bridge-error';
import { getErrorMessage } from '../../../shared/errors/error-utils';
import { validateRequest, getValidated, extractCorrelationId } from '../middleware/validate-request';
import { sendProblem, sendProblemCode } from '../middleware/error-handler';

const MAX_UPLOAD_FILES = 500;
const MAX_SINGLE_FILE_BYTES = 5 * 1024 * 1024;
const SAFE_PROJECT_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

const UploadRequestSchema = z.object({
  sessionId: z.string().uuid(),
  files: z
    .array(
      z.object({
        path: z.string().min(1),
        content: z.string(),
      }),
    )
    .max(MAX_UPLOAD_FILES),
});

const BuildRequestSchema = z.object({
  sessionId: z.string().uuid(),
  files: z
    .array(
      z.object({
        path: z.string().min(1),
        content: z.string(),
      }),
    )
    .max(MAX_UPLOAD_FILES)
    .optional(),
});

const SessionIdQuerySchema = z.object({
  sessionId: z.string().uuid('Valid sessionId UUID required'),
});

const UuidIdParamSchema = z.object({
  id: z.string().uuid('Valid sessionId UUID required'),
});

const PinSessionBodySchema = z.object({
  pinned: z.boolean().optional(),
});

const SafeProjectIdParamSchema = z.object({
  id: z
    .string()
    .regex(SAFE_PROJECT_ID_REGEX, 'Project ID must match /^[a-zA-Z0-9_-]{1,64}$/ without path separators or traversal.'),
});

const LSpecTemplateOptionsSchema = z.object({
  projectName: z.string().min(1).optional(),
  branch: z.string().min(1).optional(),
  leanVersion: z.string().min(1).optional(),
  includeCache: z.boolean().optional(),
});

const LSpecTemplateBodySchema = LSpecTemplateOptionsSchema.extend({
  options: LSpecTemplateOptionsSchema.optional(),
});

type UploadBody = z.infer<typeof UploadRequestSchema>;
type BuildBody = z.infer<typeof BuildRequestSchema>;
type SessionIdQuery = z.infer<typeof SessionIdQuerySchema>;
type UuidIdParam = z.infer<typeof UuidIdParamSchema>;
type PinSessionBody = z.infer<typeof PinSessionBodySchema>;
type SafeProjectIdParam = z.infer<typeof SafeProjectIdParamSchema>;
type LSpecTemplateBody = z.infer<typeof LSpecTemplateBodySchema>;

function ensureLspecCiEnabled(req: Request, res: Response, next: NextFunction): void {
  if (!featureFlagRegistry.isEnabled('ENABLE_LSPEC_CI_TEMPLATE')) {
    sendProblemCode(req, res, 'LSPEC_CI_TEMPLATE_FAILED', {
      status: 503,
      featureFlag: 'ENABLE_LSPEC_CI_TEMPLATE',
      reason: 'Feature flag ENABLE_LSPEC_CI_TEMPLATE is disabled. Enable in Settings -> Feature Flags.',
    });
    return;
  }
  next();
}

export function createProjectsRouter(runner: LeanProjectRunner): Router {
  const router = Router();

  // GET /api/v1/projects (list sessions)
  router.get('/', async (req: Request, res: Response): Promise<void> => {
    try {
      res.status(200).json({
        success: true,
        message: 'Lean Project Runner Active',
        mode: runner.getConfig().mode,
      });
    } catch (err: unknown) {
      sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', { detail: getErrorMessage(err) });
    }
  });

  // POST /api/v1/projects/lean/upload
  router.post(
    '/lean/upload',
    validateRequest({ body: UploadRequestSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, UploadBody>(res);
      const { sessionId, files } = body;

      try {
        const sessionDir = sessionManager.getSessionPath(sessionId);
        await sessionManager.createOrTouchSession(sessionId);

        let totalBytes = 0;
        const verifiedTargets: { fullPath: string; content: string; byteLen: number }[] = [];

        for (const f of files) {
          const byteLen = Buffer.byteLength(f.content, 'utf-8');
          if (byteLen > MAX_SINGLE_FILE_BYTES) {
            sendProblemCode(req, res, 'PAYLOAD_TOO_LARGE', {
              title: 'File Too Large',
              detail: `File "${f.path}" exceeds 5 MB per-file quota.`,
            });
            return;
          }
          const safePath = assertPathContained(sessionDir, f.path);
          totalBytes += byteLen;
          verifiedTargets.push({ fullPath: safePath, content: f.content, byteLen });
        }

        const withinQuota = await sessionManager.checkQuota(sessionId, totalBytes);
        if (!withinQuota) {
          sendProblemCode(req, res, 'PAYLOAD_TOO_LARGE', {
            type: 'https://polyglot.dev/errors/quota-exceeded',
            title: 'Session Storage Quota Exceeded',
            detail: 'Session or host aggregate storage quota exceeded.',
          });
          return;
        }

        for (const target of verifiedTargets) {
          await fs.mkdir(path.dirname(target.fullPath), { recursive: true });
          await fs.writeFile(target.fullPath, target.content, 'utf-8');
        }

        sessionManager.updateSessionBytes(sessionId, totalBytes, files.length);

        res.status(200).json({
          success: true,
          sessionId,
          fileCount: files.length,
          totalBytes,
        });
      } catch (err: unknown) {
        const msg = getErrorMessage(err);
        if (msg.startsWith('PATH_TRAVERSAL_REJECTED')) {
          sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
            type: 'https://polyglot.dev/errors/invalid-path',
            title: 'Path Traversal Rejected',
            detail: msg,
          });
          return;
        }
        sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', {
          type: 'https://polyglot.dev/errors/upload-failed',
          title: 'Project Upload Failed',
          detail: msg,
        });
      }
    }
  );

  // POST /api/v1/projects/lean/build
  router.post(
    '/lean/build',
    validateRequest({ body: BuildRequestSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, BuildBody>(res);
      const { sessionId, files = [] } = body;

      try {
        const result = await runner.build(sessionId, files);

        if (result.fallback) {
          res.setHeader('X-Lean-Fallback', 'true');
        }

        res.status(200).json(result);
      } catch (err: unknown) {
        if (
          err instanceof ToolchainNotInstalledError ||
          (err && typeof err === 'object' && 'statusCode' in err && (err as { statusCode: number }).statusCode === 409)
        ) {
          const toolchainErr = err as ToolchainNotInstalledError;
          res.status(409).json({
            error: 'TOOLCHAIN_NOT_INSTALLED',
            requested: toolchainErr.requested,
            available: toolchainErr.available,
          });
          return;
        }

        const msg = getErrorMessage(err);
        if (msg.startsWith('PATH_TRAVERSAL_REJECTED')) {
          sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
            type: 'https://polyglot.dev/errors/invalid-path',
            title: 'Path Traversal Rejected',
            detail: msg,
          });
          return;
        }
        if (msg.startsWith('PROJECT_QUOTA_EXCEEDED')) {
          sendProblemCode(req, res, 'PAYLOAD_TOO_LARGE', {
            type: 'https://polyglot.dev/errors/quota-exceeded',
            title: 'Project Quota Exceeded',
            detail: msg,
          });
          return;
        }

        sendProblemCode(req, res, 'BAD_GATEWAY', {
          type: 'https://polyglot.dev/errors/build-failed',
          title: 'Lean 4 Lake Build Failed',
          detail: msg,
        });
      }
    }
  );

  // GET /api/v1/projects/lean/toolchains
  router.get('/lean/toolchains', async (_req: Request, res: Response): Promise<void> => {
    res.status(200).json({
      available: AVAILABLE_LEAN_TOOLCHAINS,
      default: DEFAULT_LEAN_TOOLCHAIN,
    });
  });

  // GET /api/v1/projects/lean/build-stream (SSE streaming build logs)
  router.get(
    '/lean/build-stream',
    validateRequest({ query: SessionIdQuerySchema }),
    async (_req: Request, res: Response): Promise<void> => {
      const { query } = getValidated<Record<string, string>, SessionIdQuery, unknown>(res);
      const sessionId = query.sessionId;

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      res.write(`data: ${JSON.stringify({ type: 'status', message: 'Starting Lake build stream...' })}\n\n`);

      try {
        const isKnownFallback = runner.getConfig().mode === 'simulator';
        if (isKnownFallback) {
          res.write(`event: fallback\ndata: ${JSON.stringify({ fallback: true, notice: 'Running in simulated syntax fallback mode' })}\n\n`);
        }

        const result = await runner.build(sessionId, []);

        if (result.fallback) {
          res.write(`event: fallback\ndata: ${JSON.stringify({ fallback: true, notice: result.fallbackNotice })}\n\n`);
          res.write(`data: ${JSON.stringify({ type: 'fallback', fallback: true, notice: result.fallbackNotice })}\n\n`);
        }

        res.write(`data: ${JSON.stringify({ type: 'log', stdout: result.stdout, stderr: result.stderr })}\n\n`);
        res.write(`data: ${JSON.stringify({ type: 'complete', result })}\n\n`);
      } catch (err: unknown) {
        res.write(`data: ${JSON.stringify({ type: 'error', message: getErrorMessage(err) })}\n\n`);
      } finally {
        res.end();
      }
    }
  );

  // POST /api/v1/projects/lean/session/:id/pin
  router.post(
    '/lean/session/:id/pin',
    validateRequest({ params: UuidIdParamSchema, body: PinSessionBodySchema }),
    async (req: Request, res: Response): Promise<void> => {
      const { params, body } = getValidated<UuidIdParam, Record<string, unknown>, PinSessionBody>(res);
      const sessionId = params.id;
      const pinned = Boolean(body.pinned ?? true);
      const success = sessionManager.setPinned(sessionId, pinned);
      if (!success) {
        sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', {
          detail: `Session ${sessionId} not found`,
          error: `Session ${sessionId} not found`,
        });
        return;
      }
      res.status(200).json({ success: true, sessionId, pinned });
    }
  );

  // GET /api/v1/projects/lean/session/:id
  router.get(
    '/lean/session/:id',
    validateRequest({ params: UuidIdParamSchema }),
    async (req: Request, res: Response): Promise<void> => {
      const { params } = getValidated<UuidIdParam, Record<string, unknown>, unknown>(res);
      const sessionId = params.id;
      const meta = sessionManager.getSessionMeta(sessionId);
      if (!meta) {
        sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', {
          detail: `Session ${sessionId} not found`,
          error: `Session ${sessionId} not found`,
        });
        return;
      }
      res.status(200).json({ success: true, meta });
    }
  );

  // GET /api/v1/projects/lean/files
  router.get(
    '/lean/files',
    validateRequest({ query: SessionIdQuerySchema }),
    async (req: Request, res: Response): Promise<void> => {
      const { query } = getValidated<Record<string, string>, SessionIdQuery, unknown>(res);
      const sessionId = query.sessionId;

      try {
        const sessionDir = sessionManager.getSessionPath(sessionId);
        const files: { path: string; size: number }[] = [];

        async function scanDir(currentDir: string, relativeBase = ''): Promise<void> {
          const entries = await fs.readdir(currentDir, { withFileTypes: true }).catch(() => []);
          for (const entry of entries) {
            const relPath = relativeBase ? `${relativeBase}/${entry.name}` : entry.name;
            if (entry.isDirectory()) {
              await scanDir(path.join(currentDir, entry.name), relPath);
            } else {
              const stats = await fs.stat(path.join(currentDir, entry.name));
              files.push({ path: relPath, size: stats.size });
            }
          }
        }

        await scanDir(sessionDir);
        res.status(200).json({ sessionId, files });
      } catch (err: unknown) {
        sendProblemCode(req, res, 'INTERNAL_SERVER_ERROR', { detail: getErrorMessage(err) });
      }
    }
  );

  // DELETE /api/v1/projects/:id
  router.delete(
    '/:id',
    validateRequest({ params: UuidIdParamSchema }),
    async (_req: Request, res: Response): Promise<void> => {
      const { params } = getValidated<UuidIdParam, Record<string, unknown>, unknown>(res);
      const id = params.id;

      await sessionManager.deleteSession(id);
      res.status(200).json({ success: true, id });
    }
  );

  // POST /api/v1/projects/:id/lspec-ci-template
  router.post(
    '/:id/lspec-ci-template',
    ensureLspecCiEnabled,
    validateRequest({ params: SafeProjectIdParamSchema, body: LSpecTemplateBodySchema }),
    async (req: Request, res: Response): Promise<void> => {
      const correlationId = extractCorrelationId(req);
      const { params, body } = getValidated<SafeProjectIdParam, Record<string, unknown>, LSpecTemplateBody>(res);
      const rawId = params.id;

      const options: LSpecCiTemplateOptions = {
        projectName: body.options?.projectName || body.projectName || rawId,
        branch: body.options?.branch || body.branch,
        leanVersion: body.options?.leanVersion || body.leanVersion,
        includeCache: body.options?.includeCache ?? body.includeCache,
        correlationId,
      };

      const projectsRoot = path.resolve(process.cwd(), 'projects');
      const projectPath = assertPathContained(projectsRoot, rawId);

      try {
        const result = await lspecCiTemplateGenerator.generateTemplate(projectPath, options);
        res.setHeader('X-Correlation-ID', correlationId);
        res.status(200).json(result);
      } catch (err: unknown) {
        if (err instanceof BridgeError) {
          sendProblem(res, err.toProblemDetails());
          return;
        }
        sendProblemCode(req, res, 'LSPEC_CI_TEMPLATE_FAILED', {
          status: 422,
          error: getErrorMessage(err),
        });
      }
    }
  );

  return router;
}
