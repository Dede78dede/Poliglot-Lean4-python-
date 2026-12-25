import { Router, type Request, type Response } from 'express';
import { discoveryEngine } from '../../../shared/discovery/DiscoveryEngine';
import { CURATED_PACKAGES } from '../data/curated-packages';
import { evaluateLeanCompatibility } from '../../../shared/discovery/LeanDependencyResolver';
import { evaluatePythonCompatibility } from '../../../shared/discovery/PythonDependencyResolver';
import { validateRequest, getValidated } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';
import type { DiscoverySearchResult } from '../../../shared/types/discovery';
import {
  DiscoveryImportBodySchema,
  DiscoveryInspectBodySchema,
  DiscoverySearchQuerySchema,
  GITHUB_IMPORT_UNCOMPRESSED_LIMIT,
  MAX_STREAM_BYTES,
  PackageIdParamSchema,
  derivePythonMetadata,
  processRepositoryZipBytes,
  runDiscoveryImport,
  runDiscoverySearch,
  type DiscoveryImportBody,
  type DiscoveryInspectBody,
  type DiscoverySearchQuery,
  type PackageIdParam,
} from './helpers/discovery-helpers';

export {
  MAX_STREAM_BYTES,
  GITHUB_IMPORT_UNCOMPRESSED_LIMIT,
  derivePythonMetadata,
  processRepositoryZipBytes,
};

export function createDiscoveryRouter(): Router {
  const router = Router();
  const serverCache = new Map<string, { result: DiscoverySearchResult; expiresAt: number }>();
  const CACHE_TTL_MS = 10 * 60 * 1000;

  // GET /api/v1/discovery/curated
  router.get('/curated', (_req: Request, res: Response): void => {
    res.json({
      packages: CURATED_PACKAGES,
      total: CURATED_PACKAGES.length,
      source: 'curated-cache',
    });
  });

  // GET /api/v1/discovery/search
  router.get(
    '/search',
    validateRequest({ query: DiscoverySearchQuerySchema }),
    async (req: Request, res: Response): Promise<void> => {
      const { query } = getValidated<Record<string, string>, DiscoverySearchQuery, unknown>(res);
      await runDiscoverySearch(req, res, query, serverCache, CACHE_TTL_MS);
    }
  );

  // POST /api/v1/discovery/import (Gap 1 & Gap 2)
  router.post(
    '/import',
    validateRequest({ body: DiscoveryImportBodySchema }),
    async (req: Request, res: Response): Promise<void> => {
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, DiscoveryImportBody>(res);
      await runDiscoveryImport(req, res, body);
    }
  );

  // GET /api/v1/discovery/package/:id
  router.get(
    '/package/:id',
    validateRequest({ params: PackageIdParamSchema }),
    (req: Request, res: Response) => {
      const { params } = getValidated<PackageIdParam, Record<string, unknown>, unknown>(res);
      const pkg =
        CURATED_PACKAGES.find((p) => p.id === params.id) ??
        discoveryEngine.getPackageById(params.id);
      if (!pkg) {
        sendProblemCode(req, res, 'RESOURCE_NOT_FOUND', {
          detail: `Package ${params.id} not found`,
          error: `Package ${params.id} not found`,
        });
        return;
      }
      res.json(pkg);
    }
  );

  // POST /api/v1/discovery/inspect
  router.post(
    '/inspect',
    validateRequest({ body: DiscoveryInspectBodySchema }),
    (_req: Request, res: Response) => {
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, DiscoveryInspectBody>(res);
      const report =
        body.ecosystem === 'lean4'
          ? evaluateLeanCompatibility(body.files)
          : evaluatePythonCompatibility(body.files);
      res.json(report);
    }
  );

  return router;
}
