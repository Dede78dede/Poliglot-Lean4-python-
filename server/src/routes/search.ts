/**
 * Cross-Artifact Search Express Routes (Phase 13, Sprint 13.6, SCH2)
 */

import { Router } from 'express';
import { z } from 'zod';
import {
  crossArtifactSearch,
  type SearchCorpus,
  type SearchDocument,
} from '../../../src/services/search/cross-artifact-search';
import { createSuccessEnvelope, createErrorEnvelope } from '../../../src/shared/contracts/result-envelope';

const SearchDocumentSchema = z.object({
  id: z.string().min(1),
  corpus: z.enum(['files', 'evidence', 'proofs', 'chat', 'notebooks', 'lean4', 'python']),
  title: z.string(),
  content: z.string(),
  path: z.string().optional(),
  filePath: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

function normalizeCorpus(raw: z.infer<typeof SearchDocumentSchema>['corpus']): SearchCorpus {
  if (raw === 'lean4' || raw === 'python') {
    return 'files';
  }
  return raw;
}

const ReindexBodySchema = z.object({
  documents: z.array(SearchDocumentSchema),
});

const SearchCrossQuerySchema = z.object({
  q: z.string().trim().min(1, 'Query parameter q is required.'),
  corpora: z.string().optional(),
  limit: z.coerce.number().int().positive().max(200).optional().default(20),
});

export const searchRouter = Router();

// GET /api/v1/search/cross - Query across artifacts
searchRouter.get('/cross', (req, res) => {
  const parsed = SearchCrossQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json(
      createErrorEnvelope('INVALID_JSON_INPUT', 'Query parameter q is required.')
    );
  }

  const { q: query, corpora, limit } = parsed.data;
  const corporaQuery = corpora ? (corpora.split(',') as SearchCorpus[]) : undefined;

  const start = performance.now();
  const hits = crossArtifactSearch.search(query, {
    corpora: corporaQuery,
    limit,
  });
  const durationMs = performance.now() - start;

  return res.json(
    createSuccessEnvelope({
      query,
      hits,
      totalHits: hits.length,
      durationMs: Number(durationMs.toFixed(2)),
    })
  );
});

// POST /api/v1/search/reindex - Trigger full corpus indexing
searchRouter.post('/reindex', (req, res) => {
  const parsed = ReindexBodySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json(
      createErrorEnvelope('INVALID_JSON_INPUT', 'documents must be an array of SearchDocument.')
    );
  }

  const validatedDocs: readonly SearchDocument[] = parsed.data.documents.map((doc) => {
    const resolvedPath = doc.path ?? doc.filePath;
    const baseMetadata = doc.metadata ?? {};
    const mergedMetadata =
      doc.corpus === 'lean4' || doc.corpus === 'python'
        ? { ...baseMetadata, language: doc.corpus }
        : doc.metadata;

    return {
      id: doc.id,
      corpus: normalizeCorpus(doc.corpus),
      title: doc.title,
      content: doc.content,
      ...(resolvedPath !== undefined ? { path: resolvedPath } : {}),
      ...(mergedMetadata !== undefined ? { metadata: mergedMetadata } : {}),
    };
  });

  crossArtifactSearch.indexBatch(validatedDocs);
  return res.json(
    createSuccessEnvelope({
      indexedCount: crossArtifactSearch.getDocumentCount(),
      message: 'Search corpus reindexed successfully.',
    })
  );
});
