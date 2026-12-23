import { describe, it, expect, vi, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { z } from 'zod';
import {
  convertZodToJsonSchema,
  exportJsonSchema,
  exportAllBoundarySchemas,
} from '../../src/services/contracts/json-schema-exporter';
import { sha256SyncHex } from '../../shared/utils/sha256-sync';
import {
  sendProblem,
  sendProblemCode,
  centralErrorHandler,
} from '../../server/src/middleware/error-handler';
import { BridgeError } from '../../shared/errors/bridge-error';
import { ERROR_REGISTRY, createProblemDetails } from '../../shared/errors/error-registry';
import { bridgeAdapters, MIGRATED_BRIDGES } from '../../server/src/services/contracts/bridge-envelope-registry';
import { searchRouter } from '../../server/src/routes/search';
import { DefaultProofReuseService } from '../../src/services/proof/reuse/proof-reuse-service';
import { DiscoveryEngine } from '../../src/services/discovery/DiscoveryEngine';
import type { PackageMetadata } from '../../src/types/discovery';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import { configRouter } from '../../server/src/routes/config';
import { translationRouter } from '../../server/src/routes/translation';
import { translationFidelityGate } from '../../src/services/translation/fidelity-gate';
import { lp2Adapter } from '../../src/services/translation/lp2-adapter';
import { extractBlueprintDAG } from '../../shared/collaboration/blueprint-extractor';
import { parseWhenClause, WhenTokenizer, WhenParser } from '../../src/services/when/when-parser';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import * as fflate from 'fflate';
import { KiminaClientProxy } from '../../server/src/services/kimina-client-proxy';
import { ENGINE_MODES } from '../../shared/types/verification-ui';
import { Tier1AstCache } from '../../src/services/memory/tier1-ast-cache';
import {
  WorkspaceArchiveService,
  exportWorkspace,
  inspectArchive,
  restoreWorkspace,
} from '../../server/src/services/workspace/workspace-archive-service';
import {
  LeanProjectRunner,
  ToolchainNotInstalledError,
  LakeProcessExecutionError,
} from '../../server/src/services/lean-project-runner';
import { DEFAULT_LEAN_TOOLCHAIN } from '../../server/src/config/lean-runner-config';
import { LSpecRunnerService } from '../../src/services/lean-tooling/lspec-runner';
import { createProofAutomationRouter } from '../../server/src/routes/proof-automation';
import { defaultLeanBeamClient } from '../../src/services/mcp/lean-beam-client';
import { ProofCoordinator } from '../../server/src/services/proof/proof-coordinator';
import { AxleAdvancedService } from '../../server/src/services/proof/axle-advanced';
import { BlueprintSyncService } from '../../server/src/services/proof/blueprint-sync';
import { WorkspaceStore } from '../../server/src/services/collaboration/workspace-store';
import { DocGenService } from '../../src/services/lean-tooling/docgen';
import { SchemaMigrationManager } from '../../src/services/storage/schema-migration';
import { DefaultAutomationMetrics } from '../../src/services/proof/metrics/automation-metrics';
import { routeDataType } from '../../src/services/memory/MemoryTierRouter';
import { LSpecCiTemplateGenerator } from '../../server/src/services/lean-tooling/lspec-ci-template-generator';
import {
  StructuredLogger,
  redactSensitiveData,
  runWithTraceContext,
} from '../../shared/logging/logger';

describe('Sprint 7 Tail Branch Coverage (Contracts, SHA-256, Error Handler, Bridge Registry, Search, ProofReuse, Discovery, Config, Translation, LP2, Blueprint, When)', () => {
  afterEach(() => {
    featureFlagRegistry.reset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('json-schema-exporter', () => {
    it('exports all Zod v4 boundary schemas and supports openapi-3.1 target & nullable unions', () => {
      const catalog = exportAllBoundarySchemas();
      expect(Object.keys(catalog).length).toBeGreaterThanOrEqual(16);
      expect(catalog.LeanExecuteRequest).toHaveProperty('type', 'object');

      const discUnion = z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('a'), val: z.string() }),
        z.object({ kind: z.literal('b'), count: z.number() }),
      ]);
      const openApiWithDisc = exportJsonSchema(discUnion, { target: 'openapi-3.1', emitDiscriminators: true });
      expect(openApiWithDisc).not.toHaveProperty('$schema');
      expect(openApiWithDisc).toHaveProperty('discriminator', { propertyName: 'kind' });

      const openApiNoDisc = exportJsonSchema(discUnion, { target: 'openapi-3.1', emitDiscriminators: false });
      expect(openApiNoDisc).not.toHaveProperty('discriminator');

      const draftDisc = exportJsonSchema(discUnion, { target: 'draft-2020-12', emitDiscriminators: true });
      expect(draftDisc).toHaveProperty('$schema');
      expect(draftDisc).toHaveProperty('discriminator', { propertyName: 'kind' });

      const nullablePrimitiveUnion = z.union([z.string(), z.number()]).nullable();
      const nullUnionOut = exportJsonSchema(nullablePrimitiveUnion);
      expect(nullUnionOut).toHaveProperty('anyOf');

      const nullableScalar = z.string().nullable();
      expect(exportJsonSchema(nullableScalar)).toBeDefined();

      const objUnion = z.union([z.object({ a: z.string() }), z.object({ b: z.number() })]);
      expect(exportJsonSchema(objUnion)).toHaveProperty('anyOf');

      const primitiveUnion = z.union([z.string(), z.boolean()]);
      expect(exportJsonSchema(primitiveUnion)).toHaveProperty('anyOf');

      const wrappedOpt = z.object({
        items: z.array(z.union([z.string(), z.number()])),
        discItems: z.array(discUnion),
        optDisc: discUnion.optional().default({ kind: 'a', val: 'x' }),
        flag: z.boolean().default(true),
        extra: z.record(z.string(), z.unknown()),
      });
      const wrappedOut = exportJsonSchema(wrappedOpt, { target: 'openapi-3.1', emitDiscriminators: true });
      expect(wrappedOut).toHaveProperty('properties');
    });

    it('handles all legacy synthetic Zod-like AST shapes safely (both PascalCase and lowercase Zod v4 defs)', () => {
      expect(convertZodToJsonSchema(null)).toEqual({});
      expect(convertZodToJsonSchema({})).toEqual({});

      expect(
        convertZodToJsonSchema({
          _def: {
            typeName: 'ZodString',
            checks: [
              { kind: 'min', value: 2 },
              { kind: 'maxLength', value: 10 },
            ],
          },
        }),
      ).toEqual({ type: 'string', minLength: 2, maxLength: 10 });

      expect(
        convertZodToJsonSchema({
          def: {
            type: 'string',
            checks: [
              { kind: 'minLength', value: 1 },
              { kind: 'max', value: 5 },
            ],
          },
        }),
      ).toEqual({ type: 'string', minLength: 1, maxLength: 5 });

      expect(convertZodToJsonSchema({ def: { type: 'string' } })).toEqual({ type: 'string' });
      expect(convertZodToJsonSchema({ def: { type: 'number' } })).toEqual({ type: 'number' });

      expect(
        convertZodToJsonSchema({
          def: {
            type: 'number',
            checks: [
              { kind: 'int' },
              { kind: 'min', value: 1 },
              { kind: 'max', value: 9 },
              { kind: 'nonnegative' },
            ],
          },
        }),
      ).toEqual({ type: 'integer', minimum: 0, maximum: 9 });

      expect(convertZodToJsonSchema({ _def: { typeName: 'ZodBoolean' } })).toEqual({ type: 'boolean' });
      expect(convertZodToJsonSchema({ def: { type: 'boolean' } })).toEqual({ type: 'boolean' });
      expect(convertZodToJsonSchema({ _def: { typeName: 'ZodLiteral', values: ['ok'] } })).toEqual({ const: 'ok' });
      expect(convertZodToJsonSchema({ def: { type: 'literal', value: 'yes' } })).toEqual({ const: 'yes' });
      expect(convertZodToJsonSchema({ def: { type: 'literal' }, value: 42 })).toEqual({ const: 42 });
      expect(convertZodToJsonSchema({ _def: { typeName: 'ZodEnum', entries: { A: 'a', B: 'b' } } })).toEqual({
        type: 'string',
        enum: ['a', 'b'],
      });
      expect(convertZodToJsonSchema({ def: { type: 'enum', values: ['x', 'y'] } })).toEqual({
        type: 'string',
        enum: ['x', 'y'],
      });
      expect(convertZodToJsonSchema({ _def: { typeName: 'ZodEnum' } })).toEqual({ type: 'string', enum: [] });

      expect(
        convertZodToJsonSchema({
          _def: { typeName: 'ZodArray', element: { _def: { typeName: 'ZodBoolean' } } },
        }),
      ).toEqual({ type: 'array', items: { type: 'boolean' } });

      expect(
        convertZodToJsonSchema({
          def: { type: 'array', element: { def: { type: 'string' } } },
        }),
      ).toEqual({ type: 'array', items: { type: 'string' } });

      expect(
        convertZodToJsonSchema({
          def: { type: 'array' },
        }),
      ).toEqual({ type: 'array', items: {} });

      expect(
        convertZodToJsonSchema({
          _def: { typeName: 'ZodOptional', innerType: { _def: { typeName: 'ZodBoolean' } } },
        }),
      ).toEqual({ type: 'boolean' });
      expect(
        convertZodToJsonSchema({
          def: { type: 'optional', innerType: { def: { type: 'string' } } },
        }),
      ).toEqual({ type: 'string' });

      expect(
        convertZodToJsonSchema({
          _def: { typeName: 'ZodNullable', innerType: { _def: { typeName: 'ZodBoolean' } } },
        }),
      ).toEqual({ type: ['boolean', 'null'] });
      expect(
        convertZodToJsonSchema({
          def: { type: 'nullable', innerType: { def: { type: 'boolean' } } },
        }),
      ).toEqual({ type: ['boolean', 'null'] });

      expect(
        convertZodToJsonSchema({
          _def: {
            typeName: 'ZodNullable',
            innerType: { _def: { typeName: 'ZodUnion', options: [{ _def: { typeName: 'ZodString' } }] } },
          },
        }),
      ).toEqual({ anyOf: [{ anyOf: [{ type: 'string' }] }, { type: 'null' }] });

      expect(
        convertZodToJsonSchema({
          _def: {
            typeName: 'ZodDefault',
            innerType: { _def: { typeName: 'ZodBoolean' } },
            defaultValue: () => true,
          },
        }),
      ).toEqual({ type: 'boolean', default: true });

      expect(
        convertZodToJsonSchema({
          def: {
            type: 'default',
            innerType: { def: { type: 'boolean' } },
            defaultValue: false,
          },
        }),
      ).toEqual({ type: 'boolean', default: false });

      const objOut = convertZodToJsonSchema({
        _def: {
          typeName: 'ZodObject',
          shape: () => ({
            req: { _def: { typeName: 'ZodString' } },
            opt: { _def: { typeName: 'ZodOptional', innerType: { _def: { typeName: 'ZodBoolean' } } } },
            defField: { def: { type: 'default', innerType: { def: { type: 'boolean' } }, defaultValue: true } },
          }),
        },
      });
      expect(objOut.required).toEqual(['req']);

      const plainObjOut = convertZodToJsonSchema({
        def: {
          type: 'object',
          shape: {
            onlyOpt: { def: { type: 'optional', innerType: { def: { type: 'string' } } } },
          },
        },
      });
      expect(plainObjOut).not.toHaveProperty('required');

      expect(convertZodToJsonSchema({ def: { type: 'object' } })).toEqual({
        type: 'object',
        properties: {},
        additionalProperties: false,
      });

      const optsMap = new Map<string, unknown>([
        ['a', { _def: { typeName: 'ZodLiteral', value: 'a' } }],
      ]);
      const discOut = convertZodToJsonSchema(
        { _def: { typeName: 'ZodDiscriminatedUnion', discriminator: 'kind', optionsMap: optsMap } },
        { emitDiscriminators: true },
      );
      expect(discOut).toHaveProperty('discriminator', { propertyName: 'kind' });
      const discHidden = convertZodToJsonSchema(
        { def: { type: 'discriminatedUnion', discriminator: 'kind', options: [{ def: { type: 'literal', value: 'a' } }] } },
        { emitDiscriminators: false },
      );
      expect(discHidden).not.toHaveProperty('discriminator');
      expect(
        convertZodToJsonSchema({
          def: { type: 'union', options: [{ def: { type: 'string' } }] },
        }),
      ).toEqual({ anyOf: [{ type: 'string' }] });
      expect(convertZodToJsonSchema({ def: { type: 'union' } })).toEqual({ anyOf: [] });

      expect(convertZodToJsonSchema({ def: { type: 'record' } })).toEqual({ type: 'object' });
      expect(convertZodToJsonSchema({ def: { type: 'any' } })).toEqual({ type: 'object' });
      expect(convertZodToJsonSchema({ def: { type: 'unknown' } })).toEqual({ type: 'object' });
      expect(convertZodToJsonSchema({ _def: { typeName: 'ZodRecord' } })).toEqual({ type: 'object' });
      expect(convertZodToJsonSchema({ _def: { typeName: 'ZodAny' } })).toEqual({ type: 'object' });
      expect(convertZodToJsonSchema({ _def: { typeName: 'ZodUnknown' } })).toEqual({ type: 'object' });
      expect(convertZodToJsonSchema({ _def: { typeName: 'UnknownCustomType' } })).toEqual({ type: 'object' });
    });
  });

  describe('sha256SyncHex pure TypeScript FIPS 180-4 fallback', () => {
    it('computes exact SHA-256 digests through pureSha256Hex when getBuiltinModule is absent or throws', () => {
      const nodeHex = sha256SyncHex('abc');
      expect(nodeHex).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');

      const proc = process as unknown as { getBuiltinModule?: (id: string) => unknown };
      const origGetBuiltin = proc.getBuiltinModule;
      try {
        proc.getBuiltinModule = () => {
          throw new Error('restricted');
        };
        expect(sha256SyncHex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
        expect(sha256SyncHex('abc')).toBe(nodeHex);

        proc.getBuiltinModule = undefined;
        const longInput = 'polyglot-lean4-python-contract-verification-'.repeat(5);
        const pureLong = sha256SyncHex(longInput);
        proc.getBuiltinModule = origGetBuiltin;
        expect(pureLong).toBe(sha256SyncHex(longInput));
      } finally {
        proc.getBuiltinModule = origGetBuiltin;
      }
    });
  });

  describe('centralErrorHandler & RFC 9457 ProblemDetails helpers', () => {
    function makeMockRes(headersSent = false) {
      const headers: Record<string, string> = {};
      let statusCode = 200;
      let body: unknown = null;
      const res = {
        headersSent,
        setHeader(k: string, v: string) {
          headers[k] = v;
        },
        status(code: number) {
          statusCode = code;
          return res;
        },
        json(payload: unknown) {
          body = payload;
          return res;
        },
      };
      return {
        res: res as unknown as express.Response,
        getStatus: () => statusCode,
        getHeaders: () => headers,
        getBody: () => body,
      };
    }

    it('covers sendProblem, sendProblemCode, and all centralErrorHandler error branches', () => {
      const req = {
        method: 'POST',
        originalUrl: '/api/v1/test',
        headers: { 'x-correlation-id': 'corr-s7-1' },
      } as unknown as express.Request;

      const r1 = makeMockRes();
      sendProblem(r1.res, createProblemDetails(ERROR_REGISTRY.INVALID_JSON_INPUT, 'corr-s7-1'), {
        'Retry-After': '30',
      });
      expect(r1.getHeaders()['Retry-After']).toBe('30');
      expect(r1.getStatus()).toBe(400);

      const r2 = makeMockRes();
      sendProblemCode(req, r2.res, 'INTERNAL_SERVER_ERROR', { detail: 'custom' }, { 'X-Extra': '1' });
      expect(r2.getHeaders()['X-Extra']).toBe('1');
      expect(r2.getStatus()).toBe(500);

      const next = vi.fn();
      const rSent = makeMockRes(true);
      centralErrorHandler(new Error('already sent'), req, rSent.res, next);
      expect(next).toHaveBeenCalledTimes(1);

      const rBridge = makeMockRes();
      centralErrorHandler(new BridgeError('GATEWAY_UNAVAILABLE', 'offline', 'corr-b'), req, rBridge.res, next);
      expect(rBridge.getStatus()).toBe(503);

      const rZod = makeMockRes();
      const zodRes = z.object({ a: z.number() }).safeParse({ a: 'bad' });
      if (!zodRes.success) {
        centralErrorHandler(zodRes.error, req, rZod.res, next);
      }
      expect(rZod.getStatus()).toBe(400);

      const syntaxErr = Object.assign(new SyntaxError('Unexpected token'), { type: 'entity.parse.failed', status: 400 });
      const rSyntax = makeMockRes();
      centralErrorHandler(syntaxErr, req, rSyntax.res, next);
      expect(rSyntax.getStatus()).toBe(400);

      const tooLargeErr = { type: 'entity.too.large', statusCode: 413 };
      const rLarge = makeMockRes();
      centralErrorHandler(tooLargeErr, req, rLarge.res, next);
      expect(rLarge.getStatus()).toBe(413);

      const rGeneric = makeMockRes();
      centralErrorHandler('', req, rGeneric.res, next);
      expect(rGeneric.getStatus()).toBe(500);
    });
  });

  describe('bridgeAdapters ResultEnvelope registry (all 12 active adapters)', () => {
    it('executes envelope-wrapped adapter calls with correlationId propagation', async () => {
      expect(MIGRATED_BRIDGES).toHaveLength(12);

      const results = await Promise.all([
        bridgeAdapters.pastaLean.translate({ pythonCode: 'def f(x): return x', target: 'command' }),
        bridgeAdapters.pastaLean.attemptProof('theorem t : True := trivial', 't'),
        bridgeAdapters.pastaLean.generateTwoFileBundle({ pythonCode: 'def f(x): return x', target: 'command' }),
        bridgeAdapters.leanCert.verifyNumeric({ claim: 'sin(x) < 1 for all x in [0, 2]', method: 'interval' }),
        bridgeAdapters.provepy.verifyFunction({ functionName: 'f', pythonSource: 'def f(x: int) -> int:\n  return x' }),
        bridgeAdapters.span.extractEnvironments('\\begin{theorem}1=1\\end{theorem}'),
        bridgeAdapters.span.generateSpanLedger('paper', []),
        bridgeAdapters.span.translateLatexToSympy('x^2 + 1'),
        bridgeAdapters.span.parseNablaOperator('\\nabla f', ['x']),
        bridgeAdapters.leanBlueprint.exportToLatexBlueprint([], []),
        bridgeAdapters.leanBlueprint.renderGraph({ nodes: [], edges: [] }),
        bridgeAdapters.leanArchitect.extractBlueprintFromLean('theorem a : True := trivial', 'main.lean'),
        bridgeAdapters.leanArchitect.syncWithBlueprintDag({ nodes: [], edges: [] }, []),
        bridgeAdapters.proofReuse.search({ goal: 'theorem a : 1 = 1', leanToolchain: 'v4.8.0' }),
        bridgeAdapters.proposalLoop.run('thm1', '1 = 1', { config: { maxIterations: 1 } }),
        bridgeAdapters.translationFidelity.check({ source: 'def f(x): return x', target: 'def f (x : Nat) := x', direction: 'py2lean' }),
        bridgeAdapters.lp2.pyToLean('def f(x: int) -> int:\n  return x'),
        bridgeAdapters.lp2.leanToPy('def f (x : Nat) : Nat := x'),
        bridgeAdapters.mathesis.formalize({ naturalLanguagePrompt: 'prove 1 + 1 = 2' }),
        bridgeAdapters.treeThink.treeSearch({ goal: 'True', declarationName: 't', maxDepth: 2 }),
      ]);

      expect(results.length).toBe(20);
      for (const env of results) {
        expect(typeof env.ok).toBe('boolean');
        expect(typeof env.correlationId).toBe('string');
      }
    });
  });

  describe('server searchRouter', () => {
    it('validates query/body inputs and normalizes lean4/python corpora on reindex', async () => {
      const app = express();
      app.use(express.json());
      app.use('/api/v1/search', searchRouter);

      const badQuery = await request(app).get('/api/v1/search/cross');
      expect(badQuery.status).toBe(400);

      const badReindex = await request(app).post('/api/v1/search/reindex').send({ documents: 'invalid' });
      expect(badReindex.status).toBe(400);

      const okReindex = await request(app)
        .post('/api/v1/search/reindex')
        .send({
          documents: [
            { id: 'd1', corpus: 'lean4', title: 'Main Lean', content: 'theorem add_comm : True := trivial', filePath: 'main.lean' },
            { id: 'd2', corpus: 'python', title: 'Scratch Py', content: 'def add_comm(): return True', path: 'scratch.py', metadata: { tag: 'math' } },
            { id: 'd3', corpus: 'evidence', title: 'Evidence', content: 'kernel verified omega' },
          ],
        });
      expect(okReindex.status).toBe(200);
      expect(okReindex.body.ok).toBe(true);

      const okQuery = await request(app).get('/api/v1/search/cross?q=add_comm&corpora=files,evidence&limit=5');
      expect(okQuery.status).toBe(200);
      expect(okQuery.body.value.totalHits).toBeGreaterThanOrEqual(1);
    });
  });

  describe('DefaultProofReuseService edge branches', () => {
    it('handles empty text, short tokens, mismatched embeddings, sorry/admit guard, toolchain mismatch, and metrics lifecycle', async () => {
      const svc = new DefaultProofReuseService();
      expect(svc.computeDenseEmbedding('')).toHaveLength(384);
      expect(svc.computeDenseEmbedding('x ab')).toHaveLength(384);
      expect(svc.cosineSimilarity([], [1])).toBe(0);
      expect(svc.cosineSimilarity([], [])).toBe(0);
      expect(svc.cosineSimilarity([0, 0, 0], [0, 0, 0])).toBe(0);
      expect(svc.cosineSimilarity([1, 2], [3, 4])).toBe(1);

      await svc.index('empty-cert', {
        goal: 'theorem c : True',
        proof: 'trivial',
        certificateSha256: '',
        leanToolchain: 'v4.8.0',
        verified: true,
      });
      await svc.index('unverified-thm', {
        goal: 'theorem u : True',
        proof: 'trivial',
        certificateSha256: 'abc',
        leanToolchain: 'v4.8.0',
        verified: false,
      });
      await svc.index('sorry-thm', {
        goal: 'theorem s : True',
        proof: 'by sorry',
        certificateSha256: 'abc',
        leanToolchain: 'v4.8.0',
        verified: true,
      });
      await svc.index('admit-thm', {
        goal: 'theorem ad : True',
        proof: 'by admit',
        certificateSha256: 'abc',
        leanToolchain: 'v4.8.0',
        verified: true,
      });
      expect((await svc.search({ goal: 'theorem u : True', leanToolchain: 'v4.8.0' })).length).toBe(0);

      await svc.index('verified-thm', {
        goal: 'theorem add_zero (n : Nat) : n + 0 = n',
        proof: 'by simp',
        dependencies: ['Nat.add_zero'],
        certificateSha256: 'sha-123',
        leanToolchain: 'v4.8.0',
        verified: true,
      });
      await svc.index('verified-thm-2', {
        goal: 'theorem add_zero_left (n : Nat) : 0 + n = n',
        proof: 'by simp',
        certificateSha256: 'sha-456',
        leanToolchain: 'v4.8.0',
        verified: true,
      });
      await svc.index('other-toolchain-thm', {
        goal: 'theorem distinct_other (k : Int) : k * 1 = k',
        proof: 'by omega',
        certificateSha256: 'sha-789',
        leanToolchain: 'v4.9.0',
        verified: true,
      });

      const exact = await svc.search({ goal: 'theorem add_zero (n : Nat) : n + 0 = n', leanToolchain: 'v4.8.0' });
      expect(exact[0]?.similarity).toBe(1);

      const exactByHash = await svc.search({
        goal: 'different text',
        goalHash: exact[0]!.goalHash,
        leanToolchain: 'v4.8.0',
      });
      expect(exactByHash[0]?.similarity).toBe(1);

      const mismatch = await svc.search({ goal: 'theorem add_zero (n : Nat) : n + 0 = n', leanToolchain: 'v4.12.0' });
      expect(mismatch[0]?.warning).toContain('Toolchain mismatch');

      // Inject a synthetic record without embedding to cover diceSim fallback in semantic search
      const recordsMap = (svc as unknown as { records: Map<string, Record<string, unknown>> }).records;
      recordsMap.set('no-embed-thm', {
        declarationId: 'no-embed-thm',
        goal: 'theorem zero_nat_identity (n : Nat) : n + 0 = n',
        canonicalGoal: 'zero_nat_identity (n : Nat) : n + 0 = n',
        goalHash: 'custom-no-embed-hash',
        proof: 'by simp',
        dependencies: [],
        certificateSha256: 'sha-no-emb',
        leanToolchain: 'v4.8.0',
        createdAt: new Date().toISOString(),
        tokens: ['zero_nat_identity', 'nat'],
      });

      const semantic = await svc.search({
        goal: 'theorem zero_nat_identity (n : Nat) : n + 0 = n',
        leanToolchain: 'v4.8.0',
        minSimilarity: 0.2,
        maxResults: 2,
      });
      expect(semantic.length).toBeGreaterThanOrEqual(1);

      const noMatchHighThresh = await svc.search({
        goal: 'theorem completely_unrelated_proposition_xyz : False',
        leanToolchain: 'v4.8.0',
        minSimilarity: 0.99,
      });
      expect(noMatchHighThresh).toHaveLength(0);

      svc.recordReVerification(true, 25);
      svc.recordReVerification(false);
      const m = await svc.metrics();
      expect(m.reVerificationSuccesses).toBe(1);
      expect(m.reVerificationFailures).toBe(1);
      expect(m.timeSavedMs).toBe(25);
      svc.clear();
      expect((await svc.metrics()).lookups).toBe(0);
    });
  });

  describe('DiscoveryEngine remote normalization & compatibility fallback branches', () => {
    it('normalizes partial and full remote packages, handles non-ok/empty proxy responses, and evaluates compatibility', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              packages: [
                {},
                {
                  id: 'lean-mathlib4',
                  name: 'mathlib4',
                  summary: 'Math library summary fallback',
                  author: 'leanprover-community',
                  repositoryUrl: 'https://github.com/leanprover-community/mathlib4',
                  homepageUrl: 'https://leanprover-community.github.io',
                  stars: 4200,
                  license: 'Apache-2.0',
                  ecosystem: 'lean4',
                  version: '4.8.0',
                  tags: ['algebra', 'analysis'],
                  category: 'formal-math',
                  toolchain: { leanVersion: 'v4.8.0' },
                  files: [{ path: 'lean-toolchain', content: 'leanprover/lean4:v4.8.0', language: 'text' }],
                },
              ],
              total: 42,
              source: 'reservoir',
              warning: 'partial index',
              resetAt: '2026-12-31T00:00:00Z',
            }),
            { status: 200 },
          ),
        )
        .mockResolvedValueOnce(new Response(JSON.stringify({ packages: [{ name: 'only-name' }] }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ packages: [] }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'down' }), { status: 503 }));

      vi.stubGlobal('fetch', fetchMock);
      const engine = new DiscoveryEngine();

      const r1 = await engine.search('mathlib', 'lean4');
      expect(r1.source).toBe('reservoir');
      expect(r1.total).toBe(42);
      expect(r1.packages[0]?.name).toBe('unknown-package');
      expect(r1.packages[1]?.description).toBe('Math library summary fallback');
      expect(engine.evaluatePackageCompatibility(r1.packages[1]!)).toBeDefined();
      expect(
        engine.evaluatePackageCompatibility({
          ...r1.packages[0]!,
          ecosystem: 'lean4',
          files: undefined as unknown as PackageMetadata['files'],
        }),
      ).toBeDefined();

      const r2 = await engine.search('only', 'python');
      expect(r2.total).toBe(1);
      expect(r2.source).toBe('pypi');

      // Empty remote packages -> falls through to curated library (author & empty query match)
      const r3 = await engine.search('', 'all');
      expect(r3.source).toBe('curated-cache');
      expect(r3.total).toBeGreaterThan(0);

      // Non-ok response -> curated cache fallback matching author / tag / description
      const r4 = await engine.search('numpy', 'python');
      expect(r4.source).toBe('curated-cache');
      if (r4.packages[0]) {
        expect(engine.getPackageById(r4.packages[0].id)).toBeDefined();
      }
    });
  });

  describe('server configRouter & translationRouter edge branches', () => {
    it('covers ENABLE_CONFIG_MANAGER gates, query/body validation, apply error propagation, dismiss, and audit-log', async () => {
      const app = express();
      app.use(express.json());
      app.use('/api/v1/config', configRouter);

      featureFlagRegistry.set('ENABLE_CONFIG_MANAGER', false);
      expect((await request(app).get('/api/v1/config/proposals')).status).toBe(403);
      expect((await request(app).post('/api/v1/config/proposals/p1/apply').send({ userConfirmed: true })).status).toBe(403);
      expect((await request(app).post('/api/v1/config/proposals/p1/dismiss')).status).toBe(403);

      featureFlagRegistry.set('ENABLE_CONFIG_MANAGER', true);
      expect((await request(app).get('/api/v1/config/proposals?memoryGb=notanumber')).status).toBe(400);

      const propsRes = await request(app).get('/api/v1/config/proposals?memoryGb=16');
      expect(propsRes.status).toBe(200);
      const firstId = (propsRes.body?.value?.[0]?.id as string | undefined) ?? 'prop-missing';

      expect((await request(app).post('/api/v1/config/proposals/p1/apply').send({ userConfirmed: 'bad' })).status).toBe(400);
      expect((await request(app).post('/api/v1/config/proposals/%20/apply').send({ userConfirmed: true })).status).toBe(400);
      expect((await request(app).post(`/api/v1/config/proposals/${firstId}/apply`).send({ userConfirmed: false })).status).toBe(409);
      expect((await request(app).post(`/api/v1/config/proposals/${firstId}/apply`).send({ userConfirmed: true })).status).toBeGreaterThanOrEqual(200);

      expect((await request(app).post('/api/v1/config/proposals/%20/dismiss')).status).toBe(400);
      expect((await request(app).post(`/api/v1/config/proposals/${firstId}/dismiss`)).status).toBe(200);
      expect((await request(app).get('/api/v1/config/audit-log')).status).toBe(200);
    });

    it('covers fidelity-check direction/sourceLanguage normalization and lp2 error propagation branches', async () => {
      const app = express();
      app.use(express.json());
      app.use('/api/v1/translation', translationRouter);

      featureFlagRegistry.set('ENABLE_LP2', false);
      expect(
        (await request(app).post('/api/v1/translation/lp2').send({ direction: 'py2lean', source: 'def f(x): return x' })).status,
      ).toBe(503);

      const r1 = await request(app).post('/api/v1/translation/fidelity-check').send({
        direction: 'py2lean',
        source: 'def f(x: int) -> int:\n  return x',
        target: 'def f (x : Int) : Int := x',
      });
      expect(r1.status).toBe(200);

      const r2 = await request(app).post('/api/v1/translation/fidelity-check').send({
        direction: 'lean2py',
        source: 'def f (x : Int) : Int := x',
        target: 'def f(x: int) -> int:\n  return x',
        tests: [{ input: 1, expectedOutput: 1 }],
        assuranceData: { claims: ['eq'], assumptions: [] },
      });
      expect(r2.status).toBe(200);

      const r3 = await request(app).post('/api/v1/translation/fidelity-check').send({
        direction: 'lean-to-python',
        sourceLanguage: 'lean4',
        source: 'def g (x : Nat) : Nat := x',
        target: 'def g(x: int) -> int: return x',
      });
      expect(r3.status).toBe(200);

      vi.spyOn(translationFidelityGate, 'check').mockRejectedValueOnce(new Error('Fidelity gate crashed'));
      const rErr = await request(app).post('/api/v1/translation/fidelity-check').send({
        direction: 'python-to-lean',
        source: 'x',
        target: 'y',
      });
      expect(rErr.status).toBe(500);

      featureFlagRegistry.set('ENABLE_LP2', true);
      vi.spyOn(lp2Adapter, 'pyToLean').mockRejectedValueOnce(new BridgeError('GATEWAY_UNAVAILABLE', 'lp2 bridge down'));
      expect(
        (await request(app).post('/api/v1/translation/lp2').send({ direction: 'py2lean', source: 'def a(): pass' })).status,
      ).toBe(503);

      vi.spyOn(lp2Adapter, 'pyToLean').mockRejectedValueOnce(
        Object.assign(new Error('custom http err'), { httpStatus: 422, code: 'CUSTOM_LP2_ERR' }),
      );
      expect(
        (await request(app).post('/api/v1/translation/lp2').send({ direction: 'py2lean', source: 'def a(): pass' })).status,
      ).toBe(422);

      vi.spyOn(lp2Adapter, 'leanToPy').mockRejectedValueOnce(new Error('unexpected crash'));
      expect(
        (await request(app).post('/api/v1/translation/lp2').send({ direction: 'lean2py', source: 'def a : Nat := 1' })).status,
      ).toBe(500);
    });
  });

  describe('LP2Adapter, blueprint-extractor, and WhenTokenizer/WhenParser edge branches', () => {
    it('exercises LP2 Python <-> Lean AST/statement edge constructs', async () => {
      featureFlagRegistry.set('ENABLE_LP2', true);

      const pyRes = await lp2Adapter.pyToLean([
        '# header comment',
        'import math',
        'from typing import List',
        '',
        'def add_inline(a, b: int = 0) -> int: return a + b',
        '',
        'def choose(x: int) -> str:',
        '  y = "hi\\"there"',
        '  z = 1.5 <= 2.0 and not (x == 0 or False)',
        '  if x > 0:',
        '    return "pos" if x > 1 else "one"',
        '  return',
        '',
        'bare_stmt = 42',
        'unrecognized(1, 2)',
      ].join('\n'));
      expect(pyRes.translated).toContain('def add_inline');
      expect(pyRes.unsupportedConstructs).toContain('dynamic_import');

      const leanRes = await lp2Adapter.leanToPy([
        '-- comment',
        'theorem t_unverified : True := by sorry',
        '',
        'def f (a : Nat) (b : Int) : Int :=',
        '  let c : Bool := true',
        '  if a ≤ b then a + 1 else if a ≥ 0 then a else b',
        '',
        'def inline_fn : Nat := 7',
        '',
        '1 + 2',
      ].join('\n'));
      expect(leanRes.translated).toContain('def f(');
      expect(leanRes.unsupportedConstructs).toContain('lean_proof_or_monadic_construct');
    });

    it('exercises blueprint-extractor comments, namespaces, sorry, axioms, cycles, and ignored extensions', () => {
      const res = extractBlueprintDAG([
        { path: 'README.txt', content: 'ignored text file' },
        {
          path: 'Cycles.lean',
          content: [
            '-- preceding comment',
            'axiom BaseAx : Prop',
            '',
            'def helper_def (n : Nat) : Nat := n + 1',
            '',
            'theorem Namespaced.thm_a : True := by',
            '  have h := Namespaced.thm_b',
            '  sorry',
            '',
            'theorem Namespaced.thm_b : True := by',
            '  exact Namespaced.thm_a',
            '',
            'theorem thm_specializes : BaseAx := by',
            '  exact helper_def 1',
          ].join('\n'),
        },
        {
          path: 'witnesses.py',
          content: [
            'def verify_base_prop(x):',
            '    # validates: Namespaced.thm_a',
            '    return True',
            '',
            'def helper_not_witness():',
            '    return 1',
          ].join('\n'),
        },
      ]);

      expect(res.nodes.length).toBeGreaterThanOrEqual(5);
      expect(res.acyclic).toBe(false);
    });

    it('exercises WhenTokenizer escape/regex/float/not-in branches and WhenParser error guards', () => {
      const ast1 = parseWhenClause("title == 'ab\\'cd' && path =~ /foo\\/bar/imsux && ratio >= 1.5 && role not in 'guest' && not isGuest");
      expect(ast1.type).toBe('binary');

      const unterminated = new WhenTokenizer("'unterminated\\").tokenize();
      expect(unterminated.length).toBeGreaterThanOrEqual(2);

      const regexUnterminated = new WhenTokenizer('a =~ /abc\\').tokenize();
      expect(regexUnterminated.some((t) => t.type === 'REGEX')).toBe(true);

      expect(() => new WhenParser([]).parse()).toThrow();
      expect(() => parseWhenClause('(a == 1')).toThrow();
      expect(() => parseWhenClause('a == 1 )')).toThrow();
    });
  });

  describe('KiminaClientProxy normalization, single/batch shapes, axioms & simulator evidence', () => {
    it('covers single & batch response shapes, sorries, axioms, imageDigest, and simulated evidence', async () => {
      let sentCorrelationId = '';
      const fetchMock = vi
        .fn()
        // 1. Single object shape with messages (error, warning, info), sorries, axioms, imageDigest, exitCode
        .mockImplementationOnce(async (_url, init) => {
          const body = JSON.parse(String(init?.body ?? '{}')) as { id?: string };
          sentCorrelationId = body.id ?? '';
          return new Response(
            JSON.stringify({
              custom_id: sentCorrelationId,
              error: null,
              exitCode: 0,
              axioms: ['propext'],
              imageDigest: 'sha256:img-single',
              messages: [
                { severity: 'error', data: 'type mismatch', line: 2, column: 4 },
                { severity: 'warning', message: 'unused variable', line: 3, column: 1 },
                { severity: 'info', data: 'does not depend on any axioms' },
              ],
              sorries: [{ line: 5, column: 2, goal: 'True', proof: 'sorry' }],
            }),
            { status: 200 },
          );
        })
        // 2. Batch shape with single legacy item + messages + axioms + imageDigest (echoing correlation ID)
        .mockImplementationOnce(async (_url, init) => {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as {
            id?: string;
            codes?: Array<{ custom_id?: string; id?: string }>;
          };
          const sentId = parsed.id ?? parsed.codes?.[0]?.custom_id ?? parsed.codes?.[0]?.id ?? 'legacy-1';
          return new Response(
            JSON.stringify({
              results: [
                {
                  id: sentId,
                  error: null,
                  imageDigest: 'sha256:img-batch',
                  response: {
                    axioms: ['Quot.sound'],
                    messages: [{ severity: 'info', message: 'all ok' }],
                    sorries: [{ line: 1 }],
                  },
                },
              ],
            }),
            { status: 200 },
          );
        })
        // 3. Batch shape with empty results -> itemResult undefined fallback
        .mockResolvedValueOnce(new Response(JSON.stringify({ results: [] }), { status: 200 }));

      vi.stubGlobal('fetch', fetchMock);

      const proxy = new KiminaClientProxy({
        mode: ENGINE_MODES.REAL,
        baseUrl: 'http://kimina.local:8000',
        authToken: 'secret-tok',
        timeoutMs: 3000,
      });

      const singleRes = await proxy.verify('theorem a : True := by sorry', 3000);
      expect(singleRes.verified).toBe(false);
      expect(singleRes.imageDigest).toBe('sha256:img-single');
      expect(singleRes.sorries).toHaveLength(1);

      const batchRes = await proxy.verify('theorem b : True := trivial', 3000);
      expect(batchRes.imageDigest).toBe('sha256:img-batch');

      const emptyRes = await proxy.verify('theorem c : True := trivial', 3000);
      expect(emptyRes.exitCode).toBe(1);
      expect(emptyRes.stderr).toContain('No verification result');

      // toEngineEvidence: simulated with manifestDigest + diagnostic 'does not depend on any axioms'
      const simEv = proxy.toEngineEvidence(
        {
          contractVersion: 'verification-request.v1',
          requestId: 'req-sim',
          code: 'theorem x : True := trivial',
          sourceDigest: 'sha-src',
          environment: { leanToolchain: 'v4.8.0', manifestDigest: 'sha-manifest' },
          targetIds: ['x'],
        } as never,
        {
          stdout: '',
          stderr: '',
          exitCode: 0,
          durationMs: 5,
          verified: false,
          simulated: true,
          diagnostics: [{ severity: 'info', message: 'clean', line: 1, column: 2 }],
        },
      );
      expect(simEv.outcome).toBe('simulated');

      const noAxiomDiagEv = proxy.toEngineEvidence(
        {
          contractVersion: 'verification-request.v1',
          requestId: 'req-noax',
          code: 'theorem x : True := trivial',
          sourceDigest: 'sha-src',
          environment: { leanToolchain: 'v4.8.0', manifestDigest: 'sha-manifest' },
        } as never,
        {
          stdout: '',
          stderr: '',
          exitCode: 0,
          durationMs: 5,
          verified: true,
          simulated: false,
          diagnostics: [{ severity: 'info', message: "'x' does not depend on any axioms" }],
        },
      );
      expect(noAxiomDiagEv.outcome).toBe('accepted');

      // checkReady simulator & invalid mode switch guard
      const simProxy = new KiminaClientProxy({ mode: ENGINE_MODES.SIMULATOR, timeoutMs: 1000 });
      expect(await simProxy.checkReady()).toBe(false);
    });
  });

  describe('Tier1AstCache byte estimation, overwrite, eviction & stats', () => {
    it('covers Uint8Array, undefined, circular JSON fallback, overwrite, LRU eviction & delete miss', () => {
      const cache = new Tier1AstCache(20);
      expect(cache.getStats().hitRate).toBe(0);

      cache.set('u8', new Uint8Array([1, 2, 3, 4]));
      cache.set('u8', new Uint8Array([5, 6]));
      expect(cache.has('u8')).toBe(true);

      cache.set('undef', undefined);

      const circ: Record<string, unknown> = {};
      circ.self = circ;
      cache.set('circ', circ);

      const tiny = new Tier1AstCache(10);
      tiny.set('a', '1234');
      tiny.set('b', '1234');
      expect(tiny.has('a')).toBe(false);
      expect(tiny.has('b')).toBe(true);
      expect(tiny.delete('missing')).toBe(false);
      expect(tiny.delete('b')).toBe(true);

      tiny.set('c', 42);
      expect(tiny.get('c')).toBe(42);
      expect(tiny.get('nonexistent')).toBeUndefined();
      expect(tiny.getStats().hitRate).toBeGreaterThan(0);
    });
  });

  describe('WorkspaceArchiveService & exported archive helpers error/conflict paths', () => {
    it('covers corrupted zips, missing manifest/SHA256SUMS, checksum mismatch, schema version, rename conflicts & fs helpers', async () => {
      const svc = new WorkspaceArchiveService();

      const badZipInspect = svc.inspectArchive(new Uint8Array([1, 2, 3, 4]));
      expect(badZipInspect.valid).toBe(false);
      expect(badZipInspect.errors[0]).toContain('Invalid ZIP');

      const noManifestZip = fflate.zipSync({ 'README.txt': fflate.strToU8('hi') });
      expect(svc.inspectArchive(noManifestZip).errors).toContain('Missing manifest.json in archive root');

      const badManifestZip = fflate.zipSync({ 'manifest.json': fflate.strToU8('{not-json') });
      expect(svc.inspectArchive(badManifestZip).errors[0]).toContain('Failed to parse manifest.json');

      const missingSumsZip = fflate.zipSync({
        'manifest.json': fflate.strToU8(
          JSON.stringify({ schemaVersion: '99.0.0', workspaceId: 'w1', files: [] }),
        ),
      });
      const resFuture = svc.inspectArchive(missingSumsZip);
      expect(resFuture.valid).toBe(false);
      expect(resFuture.errors.some((e) => e.includes('newer than supported'))).toBe(true);
      expect(resFuture.errors).toContain('Missing SHA256SUMS checksum file');

      expect(() => svc.restoreWorkspace({ dryRun: true }, missingSumsZip)).toThrow(/schema version is newer/i);

      // Checksum mismatch and missing file in SHA256SUMS
      const badSumsZip = fflate.zipSync({
        'manifest.json': fflate.strToU8(
          JSON.stringify({ schemaVersion: '1.0.0', workspaceId: 'w2', files: [] }),
        ),
        'vfs/a.lean': fflate.strToU8('theorem t : True := trivial'),
        SHA256SUMS: fflate.strToU8('0000  vfs/a.lean\n1111  vfs/missing.lean\n'),
      });
      expect(() => svc.restoreWorkspace({ dryRun: true }, badSumsZip)).toThrow(/checksum/i);

      expect(() => svc.restoreWorkspace({ dryRun: true }, noManifestZip)).toThrow(/malformed or corrupted/i);

      // End-to-end export + inspect + restore rename + standalone helpers
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-ws-s7-'));
      try {
        const srcDir = path.join(tmpRoot, 'src');
        fs.mkdirSync(path.join(srcDir, 'Sub'), { recursive: true });
        fs.writeFileSync(path.join(srcDir, 'Main.lean'), 'def x := 1\n');
        fs.writeFileSync(path.join(srcDir, 'Sub', 'Helper.py'), 'print(1)\n');

        const exportedBuf = await exportWorkspace({
          sourceDirectory: srcDir,
          workspaceId: 'ws-s7',
          leanToolchain: 'v4.8.0',
        });

        const inspected = await inspectArchive(exportedBuf);
        expect(inspected.valid).toBe(true);
        expect(inspected.files.some((f) => f.path === 'lean-toolchain')).toBe(true);

        const tooBig = await inspectArchive({ length: 101 * 1024 * 1024 } as unknown as Uint8Array);
        expect(tooBig.valid).toBe(false);

        const invalidInsp = await inspectArchive(new Uint8Array([9, 8, 7]));
        expect(invalidInsp.valid).toBe(false);

        // Pre-populate dest for rename conflict policy
        const destTarget = path.join(tmpRoot, 'ws-s7');
        fs.mkdirSync(destTarget, { recursive: true });
        fs.writeFileSync(path.join(destTarget, 'Main.lean'), 'old');

        expect(() =>
          svc.restoreWorkspace({ dryRun: false, conflictPolicy: 'fail' }, new Uint8Array(exportedBuf), tmpRoot),
        ).toThrow(/conflict/i);

        const renamedRes = svc.restoreWorkspace(
          { dryRun: false, conflictPolicy: 'rename' },
          new Uint8Array(exportedBuf),
          tmpRoot,
        );
        expect(renamedRes.applied).toBe(true);
        expect(fs.existsSync(path.join(destTarget, 'Main.lean.bak'))).toBe(true);

        // Standalone restoreWorkspace checks
        await expect(
          restoreWorkspace({ length: 101 * 1024 * 1024 } as unknown as Uint8Array, { destinationDirectory: destTarget }),
        ).rejects.toThrow();

        await expect(
          restoreWorkspace(new Uint8Array([5, 6, 7]), { destinationDirectory: destTarget }),
        ).rejects.toThrow();

        const traversalZip = fflate.zipSync({ '../evil.txt': fflate.strToU8('bad') });
        await expect(
          restoreWorkspace(traversalZip, { destinationDirectory: destTarget }),
        ).rejects.toThrow();

        await expect(
          restoreWorkspace(exportedBuf, { destinationDirectory: destTarget, conflictPolicy: 'fail' }),
        ).rejects.toThrow(/conflict/i);

        const dryRes = await restoreWorkspace(exportedBuf, {
          destinationDirectory: path.join(tmpRoot, 'clean-dry'),
          dryRun: true,
        });
        expect(dryRes.dryRun).toBe(true);

        const liveDest = path.join(tmpRoot, 'clean-live');
        const liveRes = await restoreWorkspace(exportedBuf, {
          destinationDirectory: liveDest,
          dryRun: false,
          conflictPolicy: 'overwrite',
        });
        expect(liveRes.success).toBe(true);
        expect(fs.existsSync(path.join(liveDest, 'Sub', 'Helper.py'))).toBe(true);
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    });
  });

  describe('LeanProjectRunner real/auto/simulator/toolchain/evidence branches', () => {
    it('covers unsupported toolchain, buildReal HTTP & missing exitCode errors, buildAuto fallback & toEngineEvidence', async () => {
      const runner = new LeanProjectRunner({
        mode: 'real',
        runnerUrl: 'http://lake.local:8080',
        timeoutMs: 2000,
        authToken: 'tok-123',
      });

      await expect(
        runner.build('11111111-1111-4111-8111-111111111101', [{ path: 'lean-toolchain', content: 'leanprover/lean4:v9.99.0' }]),
      ).rejects.toThrow(ToolchainNotInstalledError);

      // 1. checkReady true, false HTTP, false throw
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ status: 'ready', smokeBuildPassed: true }), { status: 200 }),
        )
        .mockResolvedValueOnce(new Response('nope', { status: 503 }))
        .mockRejectedValueOnce(new Error('conn refused'))
        // buildReal success with full telemetry + axioms
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              stdout: 'Build succeeded',
              stderr: '',
              exitCode: 0,
              durationMs: 12,
              memoryBytes: 1024,
              toolchain: DEFAULT_LEAN_TOOLCHAIN,
              toolchains: [DEFAULT_LEAN_TOOLCHAIN],
              imageDigest: 'sha256:lake-img',
              axioms: ['propext'],
            }),
            { status: 200 },
          ),
        )
        // buildReal missing exitCode -> throws LakeProcessExecutionError
        .mockResolvedValueOnce(new Response(JSON.stringify({ stdout: 'hi' }), { status: 200 }))
        // buildReal HTTP 500 -> throws Error (caught in buildAuto)
        .mockResolvedValueOnce(new Response('boom', { status: 500 }));

      vi.stubGlobal('fetch', fetchMock);

      expect(await runner.checkReady()).toBe(true);
      expect(await runner.checkReady()).toBe(false);
      expect(await runner.checkReady()).toBe(false);

      const okRes = await runner.build('11111111-1111-4111-8111-111111111102', [
        { path: 'lean-toolchain', content: `leanprover/lean4:${DEFAULT_LEAN_TOOLCHAIN}` },
        { path: 'Main.lean', content: 'theorem ok : True := trivial\n' },
      ]);
      expect(okRes.status).toBe('success');
      expect(okRes.imageDigest).toBe('sha256:lake-img');

      await expect(
        runner.build('11111111-1111-4111-8111-111111111103', [{ path: 'Main.lean', content: 'theorem a : True := trivial\n' }]),
      ).rejects.toThrow(LakeProcessExecutionError);

      const autoRunner = new LeanProjectRunner({
        mode: 'auto',
        runnerUrl: 'http://lake.local:8080',
        timeoutMs: 2000,
      });
      const fallbackRes = await autoRunner.build('11111111-1111-4111-8111-111111111104', [
        { path: 'Main.lean', content: 'theorem b : True := trivial\n' },
      ]);
      expect(fallbackRes.fallback).toBe(true);
      expect(fallbackRes.exitCode).toBe(0);

      // Simulator with syntax error (empty/invalid file check)
      const simRunner = new LeanProjectRunner({
        mode: 'simulator',
        runnerUrl: 'http://lake.local:8080',
        timeoutMs: 2000,
      });
      expect(await simRunner.checkReady()).toBe(false);
      const simFail = await simRunner.build('11111111-1111-4111-8111-111111111105', [
        { path: 'Main.lean', content: 'def broken (x : Nat := x' },
      ]);
      expect(simFail.status).toBe('error');
      expect(simFail.exitCode).toBe(1);

      const baseReq = {
        contractVersion: 'verification-request.v1' as const,
        requestId: 'req-lake-1',
        code: 'theorem ok : True := trivial',
        sourceDigest: 'sha-src',
        contextDigest: 'sha-ctx',
        targetIds: ['ok'],
        environment: { leanToolchain: DEFAULT_LEAN_TOOLCHAIN, manifestDigest: 'sha-man' },
      };

      const simEv = runner.toEngineEvidence(baseReq as never, fallbackRes);
      expect(simEv.outcome).toBe('simulated');

      const inconclusiveEv = runner.toEngineEvidence(baseReq as never, {
        status: 'success',
        stdout: 'does not depend on any axioms',
        stderr: '',
        exitCode: 0,
        durationMs: 10,
        verified: false,
        fallback: false,
      });
      expect(inconclusiveEv.outcome).toBe('inconclusive');
    });
  });

  describe('LSpecRunnerService & ProofAutomationRouter tail branches', () => {
    it('covers LSpec availability toggle & proof automation speculative/paperproof tail branches', async () => {
      const lspec = new LSpecRunnerService();
      lspec.setAvailable(false);
      await expect(lspec.runTests('/tmp/proj')).rejects.toThrow('LSPEC_UNAVAILABLE');
      lspec.setAvailable(true);
      const runOut = await lspec.runTests('/tmp/proj');
      expect(runOut.exitCode).toBe(0);

      featureFlagRegistry.set('ENABLE_LEAN_BEAM', true);

      const app = express();
      app.use(express.json());
      app.use(
        '/api/v1/proof',
        createProofAutomationRouter(
          new ProofCoordinator(),
          new AxleAdvancedService(),
          new BlueprintSyncService(),
          new WorkspaceStore(),
        ),
      );
      app.use(centralErrorHandler);

      vi.spyOn(defaultLeanBeamClient, 'runAt')
        // 1. text fallback speculative -> ok
        .mockResolvedValueOnce({
          valid: true,
          goalsBefore: ['⊢ True'],
          goalsAfter: [],
          errors: [],
          durationMs: 3,
        })
        // 2. unsupported toolchain error WITH toProblemDetails -> fatalToolchainErr catch branch
        .mockRejectedValueOnce({
          code: 'LEAN_BEAM_TOOLCHAIN_UNSUPPORTED',
          message: 'bad tc',
          toProblemDetails: () => ({
            type: 'about:blank',
            title: 'Unsupported Toolchain',
            status: 409,
            detail: 'bad tc',
            code: 'LEAN_BEAM_TOOLCHAIN_UNSUPPORTED',
            correlationId: 'corr-tc-1',
          }),
        })
        // 3. unsupported toolchain error WITHOUT toProblemDetails
        .mockRejectedValueOnce({
          code: 'LEAN_BEAM_TOOLCHAIN_UNSUPPORTED',
          message: 'bad tc plain',
        })
        // 4. unavailable error WITHOUT toProblemDetails
        .mockRejectedValueOnce({
          code: 'LEAN_BEAM_UNAVAILABLE',
          message: 'beam down',
        });

      const r1 = await request(app).post('/api/v1/proof/speculative').send({
        path: 'Main.lean',
        version: 1,
        line: 1,
        character: 0,
        text: 'trivial',
      });
      expect(r1.status).toBe(200);
      expect(r1.body.candidates).toHaveLength(1);

      const r2 = await request(app).post('/api/v1/proof/speculative').send({
        path: 'Main.lean',
        version: 1,
        line: 1,
        character: 0,
        tactics: ['simp'],
      });
      expect(r2.status).toBe(409);

      const r3 = await request(app).post('/api/v1/proof/speculative').send({
        path: 'Main.lean',
        version: 1,
        line: 1,
        character: 0,
        tactics: ['simp'],
      });
      expect(r3.status).toBe(422);

      const r4 = await request(app).post('/api/v1/proof/speculative').send({
        path: 'Main.lean',
        version: 1,
        line: 1,
        character: 0,
        tactics: ['simp'],
      });
      expect(r4.status).toBe(503);

      const prevEnv = process.env.NODE_ENV;
      const prevPp = process.env.ENABLE_PAPERPROOF_PLAYBACK;
      try {
        process.env.NODE_ENV = 'production';
        process.env.ENABLE_PAPERPROOF_PLAYBACK = 'false';
        const rPp = await request(app).post('/api/v1/proof/paperproof').send({
          path: 'Main.lean',
          theoremName: 't1',
        });
        expect(rPp.status).toBe(503);
      } finally {
        process.env.NODE_ENV = prevEnv;
        if (prevPp === undefined) {
          delete process.env.ENABLE_PAPERPROOF_PLAYBACK;
        } else {
          process.env.ENABLE_PAPERPROOF_PLAYBACK = prevPp;
        }
      }
    });
  });

  describe('DocGenService, SchemaMigrationManager, DefaultAutomationMetrics, MemoryTierRouter, LSpecCiTemplateGenerator & StructuredLogger', () => {
    it('closes all remaining branches across utility & tooling services', async () => {
      // 1. DocGenService
      const docGen = new DocGenService();
      docGen.setAvailable(false);
      await expect(docGen.generateDocs({ projectId: 'p1', moduleName: 'Main' })).rejects.toThrow('DOCGEN_UNAVAILABLE');
      docGen.setAvailable(true);
      expect((await docGen.generateDocs({ projectId: 'p1', moduleName: 'Main' })).generatedHtmlPath).toBe('./build/doc/Main.html');
      expect(docGen.generateDocbuildLakefile('Demo')).toContain('name = "Demo"');

      // 2. SchemaMigrationManager
      const mig = new SchemaMigrationManager();
      expect(() =>
        mig.registerStep({
          dbName: 'polyglot-vfs-db',
          fromVersion: 1,
          toVersion: 3,
          description: 'bad',
          apply: () => {},
        }),
      ).toThrow(/must increment by 1/);

      mig.registerStep({
        dbName: 'polyglot-vfs-db',
        fromVersion: 1,
        toVersion: 2,
        description: 'ok step',
        apply: () => {},
        rollback: () => {},
      });
      mig.registerStep({
        dbName: 'polyglot-vfs-db',
        fromVersion: 2,
        toVersion: 3,
        description: 'failing step',
        apply: () => {
          throw 'raw failure';
        },
      });
      expect(mig.getTargetVersion('unknown-db' as never)).toBe(1);
      expect(() => mig.applyPendingSteps({ name: 'polyglot-vfs-db' } as IDBDatabase, 1, 3)).toThrow(
        /INDEXEDDB_MIGRATION_FAILED.*raw failure/,
      );
      expect(mig.getAppliedHistory()).toHaveLength(1);
      const steps = mig.getStepsForDatabase('polyglot-vfs-db');
      mig.rollbackStep({ name: 'polyglot-vfs-db' } as IDBDatabase, steps[0]!);
      expect(() => mig.rollbackStep({ name: 'polyglot-vfs-db' } as IDBDatabase, steps[1]!)).toThrow(/no rollback/);

      // 3. DefaultAutomationMetrics
      const metrics = new DefaultAutomationMetrics();
      metrics.clear();
      const emptyMetrics = metrics.getMetrics();
      expect(emptyMetrics.proofReuseRate).toBe(0);
      expect(emptyMetrics.proposalLoopSuccessRate).toBe(0);
      expect(emptyMetrics.translationFidelityRate).toBe(0);
      expect(emptyMetrics.costPerProvenTheorem).toBe(0);

      metrics.recordReuse(false);
      metrics.recordReuse(true, 100);
      metrics.recordProposal(false, 0.1);
      metrics.recordProposal(true, 0.2);
      metrics.recordTranslation(false);
      metrics.recordTranslation(true);
      expect(metrics.getMetrics().totalProved).toBe(1);

      // 4. MemoryTierRouter
      expect(routeDataType('AST_DIAGNOSTICS')).toBe('Tier1_AST');
      expect(() => routeDataType('INVALID_TYPE' as never)).toThrow(/Unassigned DataType/);

      // 5. LSpecCiTemplateGenerator
      const gen = new LSpecCiTemplateGenerator();
      const tmpCiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lspec-ci-s7-'));
      try {
        await expect(gen.generateTemplate(tmpCiDir, { projectName: 'empty' })).rejects.toThrow(/Failed to synthesize/);

        fs.writeFileSync(path.join(tmpCiDir, 'lean-toolchain'), 'leanprover/lean4:v4.8.0\n');
        fs.writeFileSync(path.join(tmpCiDir, 'lakefile.lean'), 'require lspec from git "https://example.com"');
        const resLean = await gen.generateTemplate(tmpCiDir, { projectName: 'with-lean' });
        expect(resLean.warnings).toHaveLength(0);

        fs.rmSync(path.join(tmpCiDir, 'lakefile.lean'));
        fs.writeFileSync(path.join(tmpCiDir, 'lakefile.toml'), 'name = "empty"\n');
        const resToml = await gen.generateTemplate(tmpCiDir, { projectName: 'with-toml', includeCache: false });
        expect(resToml.warnings).toContain('LSpec not found in lakefile.toml');
      } finally {
        fs.rmSync(tmpCiDir, { recursive: true, force: true });
      }

      // 6. StructuredLogger & redactSensitiveData
      const circ: Record<string, unknown> = { url: 'https://example.com/cb?token=secret123&ok=1', bearer: 'Bearer abc.def' };
      circ.self = circ;
      const redacted = redactSensitiveData([null, undefined, 42, circ]) as unknown[];
      expect(redacted).toHaveLength(4);

      expect(StructuredLogger.parseTraceParent('bad')).toBeUndefined();
      expect(StructuredLogger.parseTraceParent('00-00000000000000000000000000000000-1111111111111111-01')).toBeUndefined();
      expect(StructuredLogger.parseTraceParent('00-11111111111111111111111111111111-0000000000000000-01')).toBeUndefined();
      expect(StructuredLogger.parseTraceParent('00-11111111111111111111111111111111-2222222222222222-01')?.traceFlags).toBe(1);

      const sLogger = new StructuredLogger('s7-test');
      runWithTraceContext(
        {
          traceId: StructuredLogger.generateTraceId(),
          spanId: StructuredLogger.generateSpanId(),
          parentSpanId: 'aaaa1111bbbb2222',
        },
        () => {
          for (let i = 0; i < 103; i++) {
            sLogger.debug(`dbg-${i}`);
          }
        },
      );
      expect(sLogger.getRecentLogs()).toHaveLength(100);
    });
  });

  describe('AutoformalizationRouter & SettingsStore strict branch coverage', () => {
    it('covers Python parameter type branches and multi-provider fallback routing', async () => {
      const { AutoformalizationRouter } = await import('../../src/services/formalization/autoformalization-router');
      featureFlagRegistry.set('ENABLE_PASTALEAN', true);
      const router = new AutoformalizationRouter();

      const resTyped = await router.routeFormalization({
        inputType: 'python',
        sourceCode: 'def calc(a: int, b: bool, c: float, d: str, : int):\n    return 1',
      });
      expect(resTyped.providerUsed).toBe('pastalean');
      expect(resTyped.generatedLeanCode).toContain('(a : Int)');
      expect(resTyped.generatedLeanCode).toContain('(b : Bool)');
      expect(resTyped.generatedLeanCode).toContain('(c : Float)');

      const resNoDef = await router.routeFormalization({
        inputType: 'python',
        sourceCode: 'x = 1 + 2',
      });
      expect(resNoDef.declarations).toContain('generated_lean_program');

      // Fallback when primary throws & secondary succeeds
      const fallbackRouter = new AutoformalizationRouter();
      fallbackRouter.registerProvider({
        name: 'pastalean',
        isAvailable: () => true,
        canHandle: (t) => t === 'latex',
        formalize: async () => {
          throw new Error('Primary latex crash');
        },
      });
      fallbackRouter.registerProvider({
        name: 'mathesis',
        isAvailable: () => true,
        canHandle: (t) => t === 'latex',
        formalize: async () => ({
          providerUsed: 'fallback',
          generatedLeanCode: 'theorem f : True := trivial',
          declarations: ['f'],
          executionDurationMs: 1,
        }),
      });
      const fbRes = await fallbackRouter.routeFormalization({ inputType: 'latex', sourceCode: '1=1' });
      expect(fbRes.providerUsed).toBe('fallback');

      // Rethrow when only 1 eligible provider fails
      const singleFailRouter = new AutoformalizationRouter();
      singleFailRouter.registerProvider({
        name: 'pastalean',
        isAvailable: () => true,
        canHandle: (t) => t === 'latex',
        formalize: async () => {
          throw new Error('Solo failure');
        },
      });
      await expect(singleFailRouter.routeFormalization({ inputType: 'latex', sourceCode: '1=1' })).rejects.toThrow(
        'Solo failure',
      );
    });

    it('covers SettingsStore strict schema parser errors, undo, reset sections, applyServerSettings & theme system resolution', async () => {
      const { SettingsStore, DEFAULT_SETTINGS } = await import('../../src/services/settings/settings-store');
      const store = new SettingsStore();
      const base = () => JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as Record<string, Record<string, unknown>>;

      // Invalid sections exercising parsePolyglotSettingsStrict branches
      const badRoot = store.importJson(JSON.stringify({ ...base(), extra: 1 }));
      expect(badRoot.success).toBe(false);

      const badAppearance = base();
      badAppearance.appearance.theme = 'invalid-theme';
      expect(store.importJson(JSON.stringify(badAppearance)).success).toBe(false);

      const badRuntime = base();
      badRuntime.runtime.memoryLimitMb = 32;
      expect(store.importJson(JSON.stringify(badRuntime)).success).toBe(false);

      const badProvidersObj = base();
      badProvidersObj.providers = 'bad' as unknown as Record<string, unknown>;
      expect(store.importJson(JSON.stringify(badProvidersObj)).success).toBe(false);

      const badProviderEntry = base();
      badProviderEntry.providers = { p1: { id: 123 } };
      expect(store.importJson(JSON.stringify(badProviderEntry)).success).toBe(false);

      const badFlagsObj = base();
      badFlagsObj.flags = 'bad' as unknown as Record<string, unknown>;
      expect(store.importJson(JSON.stringify(badFlagsObj)).success).toBe(false);

      const badFlagVal = base();
      badFlagVal.flags = { f1: 'yes' };
      expect(store.importJson(JSON.stringify(badFlagVal)).success).toBe(false);

      const badMcp = base();
      badMcp.mcp.gateway = 'unknown-gw';
      expect(store.importJson(JSON.stringify(badMcp)).success).toBe(false);

      const badChat = base();
      badChat.chat.maxToolCalls = 9999;
      expect(store.importJson(JSON.stringify(badChat)).success).toBe(false);

      const badPrivacy = base();
      badPrivacy.privacy.telemetryEnabled = 'true';
      expect(store.importJson(JSON.stringify(badPrivacy)).success).toBe(false);

      const badAdvanced = base();
      badAdvanced.advanced.logLevel = 'trace';
      expect(store.importJson(JSON.stringify(badAdvanced)).success).toBe(false);

      // Non-Error throw branch in importJson & undo/reset flows
      expect(store.importJson('not json')).toEqual(expect.objectContaining({ success: false }));
      expect(store.undoLastChange()).toBe(false);

      store.updateSettings('editor', { fontSize: 18 });
      expect(store.undoLastChange()).toBe(true);

      store.resetSectionToDefaults('appearance');
      store.resetSectionToDefaults('runtime');
      store.resetSectionToDefaults('mcp');
      store.resetSectionToDefaults('chat');
      store.resetSectionToDefaults('privacy');
      store.resetSectionToDefaults('advanced');

      const remoteValid = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
      remoteValid.appearance.theme = 'system';
      remoteValid.appearance.sidePanelPosition = 'right';
      remoteValid.appearance.workspaceMode = 'lab';
      remoteValid.editor.wordWrap = 'wordWrapColumn';
      remoteValid.editor.lineNumbers = 'relative';
      remoteValid.editor.renderWhitespace = 'all';
      remoteValid.mcp.gateway = 'litellm';
      remoteValid.advanced.logLevel = 'warn';
      store.applyServerSettings(remoteValid);
      expect(store.getSnapshot().settings.appearance.workspaceMode).toBe('lab');

      store.applyServerSettings({ invalid: true } as never);
      store.resetAllToDefaults();
    });
  });
});





