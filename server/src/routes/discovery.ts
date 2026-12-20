import { Router, type Request, type Response } from 'express';
import * as fflate from 'fflate';
import { z } from 'zod';
import { discoveryEngine } from '../../../shared/discovery/DiscoveryEngine';
import { CURATED_PACKAGES } from '../data/curated-packages';
import { evaluateLeanCompatibility } from '../../../shared/discovery/LeanDependencyResolver';
import {
  evaluatePythonCompatibility,
  extractRequiresPython,
} from '../../../shared/discovery/PythonDependencyResolver';
import {
  validateZipEntries,
  GITHUB_IMPORT_LIMITS,
  type ZipValidationEntry,
} from '../../../shared/archive/zip-validator';
import { TOOLCHAIN_VERSIONS } from '../../../shared/config/toolchain-policy';
import { validateRequest, getValidated } from '../middleware/validate-request';
import { sendProblemCode } from '../middleware/error-handler';
import type {
  DiscoverySearchResult,
  PackageMetadata,
  ToolchainCompatibilityReport,
} from '../../../shared/types/discovery';
import type { Project, ProjectFile } from '../../../shared/types/projects';

const DiscoverySearchQuerySchema = z.object({
  q: z.string().optional().default(''),
  ecosystem: z.enum(['lean4', 'python', 'all']).catch('all').default('all'),
});

const DiscoveryImportBodySchema = z.object({
  owner: z.string().optional(),
  repo: z.string().optional(),
  ref: z.string().optional(),
  repositoryUrl: z.string().optional(),
  token: z.string().optional(),
});

const PackageIdParamSchema = z.object({
  id: z.string().min(1),
});

const DiscoveryInspectBodySchema = z.object({
  ecosystem: z.enum(['lean4', 'python']).optional().default('lean4'),
  files: z.array(
    z.object({
      path: z.string().min(1),
      content: z.string(),
    })
  ),
});

type DiscoverySearchQuery = z.infer<typeof DiscoverySearchQuerySchema>;
type DiscoveryImportBody = z.infer<typeof DiscoveryImportBodySchema>;
type PackageIdParam = z.infer<typeof PackageIdParamSchema>;
type DiscoveryInspectBody = z.infer<typeof DiscoveryInspectBodySchema>;

export const MAX_STREAM_BYTES = GITHUB_IMPORT_LIMITS.MAX_STREAM_BYTES; // 500 MiB (524,288,000 bytes)
export const GITHUB_IMPORT_UNCOMPRESSED_LIMIT = GITHUB_IMPORT_LIMITS.MAX_TOTAL_UNCOMPRESSED_BYTES; // 200 MB

/**
 * Dynamically derives Python toolchain and tag metadata from project files.
 * Replaces hardcoded stubs for Gap 2.
 */
export function derivePythonMetadata(
  files: readonly { readonly path: string; readonly content: string }[],
  repoTopics: readonly string[] = [],
): {
  pythonVersion: string;
  purePython: boolean;
  pyodideCompatible: boolean;
  tags: readonly string[];
  report: ToolchainCompatibilityReport;
} {
  const report = evaluatePythonCompatibility(files);

  // 1. Extract requires-python from pyproject.toml, setup.cfg, or environment.yml
  let pythonVersion = '>=3.11';
  for (const file of files) {
    if (
      file.path === 'pyproject.toml' ||
      file.path.endsWith('/pyproject.toml') ||
      file.path === 'setup.cfg' ||
      file.path.endsWith('/setup.cfg') ||
      file.path === 'environment.yml' ||
      file.path.endsWith('/environment.yml')
    ) {
      const extracted = extractRequiresPython(file.content);
      if (extracted) {
        pythonVersion = extracted;
        break;
      }
    }
  }

  // 2. Evaluate pure Python and Pyodide WASM readiness
  const hasUnsupported = report.pythonAnalysis?.hasUnsupportedCExtensions ?? false;
  const purePython = !hasUnsupported;
  const pyodideCompatible = report.status === 'compatible';

  // 3. Dynamic tag generation
  const tagSet = new Set<string>(['python', 'github-repo', ...repoTopics]);
  if (purePython) {
    tagSet.add('pure-python');
    tagSet.add('wasm-ready');
  } else {
    tagSet.add('c-extension');
    tagSet.add('requires-backend');
  }

  const reqNames = report.pythonAnalysis?.requirements.map((r) => r.name) ?? [];
  if (reqNames.some((n) => ['numpy', 'scipy', 'sympy', 'matplotlib', 'pandas'].includes(n))) {
    tagSet.add('scientific');
    tagSet.add('math');
  }

  return {
    pythonVersion,
    purePython,
    pyodideCompatible,
    tags: Array.from(tagSet),
    report,
  };
}

const SAFE_IDENT_REGEX = /^[a-zA-Z0-9._-]{1,100}$/;
const SAFE_REF_REGEX = /^[a-zA-Z0-9._/-]{1,128}$/;
const ALLOWED_GITHUB_HOSTS = new Set(['github.com', 'www.github.com']);

interface GitHubSearchItem {
  id: number;
  name: string;
  description: string | null;
  stargazers_count: number;
  html_url: string;
  owner?: { login: string };
  license?: { spdx_id?: string };
}

function classifyProjectFileLanguage(filePath: string): ProjectFile['language'] {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.py')) return 'python';
  if (lower.endsWith('.lean')) return 'lean4';
  return 'text';
}

function isLeanProject(files: readonly ProjectFile[]): boolean {
  return files.some(
    (f) =>
      f.path === 'lean-toolchain' ||
      f.path.endsWith('/lean-toolchain') ||
      f.path === 'lakefile.lean' ||
      f.path.endsWith('/lakefile.lean') ||
      f.path.endsWith('.lean'),
  );
}

function extractZipEntriesWithCommonPrefix(
  decompressed: Record<string, Uint8Array>,
): {
  readonly validationEntries: ZipValidationEntry[];
  readonly processedFiles: { path: string; data: Uint8Array }[];
} {
  const rawPaths = Object.keys(decompressed);
  if (rawPaths.length === 0) {
    throw new Error('Empty ZIP archive: no entries found.');
  }

  const firstSlashIdx = rawPaths[0]?.indexOf('/') ?? -1;
  const commonPrefix =
    firstSlashIdx > 0 ? (rawPaths[0]?.substring(0, firstSlashIdx + 1) ?? null) : null;
  const hasUniformPrefix =
    commonPrefix !== null &&
    rawPaths.every((p) => p.startsWith(commonPrefix) || p === commonPrefix.slice(0, -1));

  const validationEntries: ZipValidationEntry[] = [];
  const processedFiles: { path: string; data: Uint8Array }[] = [];

  for (const rawPath of rawPaths) {
    const stripped = hasUniformPrefix && commonPrefix ? rawPath.slice(commonPrefix.length) : rawPath;
    if (!stripped || stripped.endsWith('/')) continue;
    const data = decompressed[rawPath];
    if (!data) continue;
    validationEntries.push({ path: stripped, uncompressedSize: data.byteLength });
    processedFiles.push({ path: stripped, data });
  }

  return { validationEntries, processedFiles };
}

function isGitHubRateLimited(response: globalThis.Response): boolean {
  const remaining = response.headers.get('x-ratelimit-remaining');
  return response.status === 429 || (response.status === 403 && remaining === '0');
}

function sendGitHubRateLimitResponse(res: Response, headers: Headers): void {
  const resetHeader = headers.get('x-ratelimit-reset');
  const resetAt = resetHeader
    ? new Date(Number(resetHeader) * 1000).toISOString()
    : new Date(Date.now() + 60_000).toISOString();
  const retrySeconds = resetHeader
    ? Math.max(1, Math.ceil(Number(resetHeader) - Date.now() / 1000))
    : 60;

  res.setHeader('Retry-After', String(retrySeconds));
  res.status(429).json({
    results: [],
    warning: 'RATE_LIMITED',
    resetAt,
  });
}

function mapGitHubItemToPackage(item: GitHubSearchItem, lang: 'lean' | 'python'): PackageMetadata {
  const pkgEcosystem = lang === 'lean' ? 'lean4' : 'python';
  return {
    id: `gh-${pkgEcosystem}-${item.id}`,
    name: item.name,
    description: item.description ?? `Repository ${item.name} da GitHub`,
    author: item.owner?.login ?? 'github',
    repositoryUrl: item.html_url,
    stars: item.stargazers_count,
    license: item.license?.spdx_id ?? 'Unknown',
    ecosystem: pkgEcosystem,
    version: '1.0.0',
    tags: [pkgEcosystem, 'github-repo'],
    category: pkgEcosystem === 'lean4' ? 'logic' : 'scientific',
    toolchain:
      pkgEcosystem === 'lean4'
        ? { leanVersion: TOOLCHAIN_VERSIONS.kiminaDefault }
        : {
            pythonVersion: '>=3.11',
            purePython: true,
            pyodideCompatible: true,
          },
    files: [
      {
        path: pkgEcosystem === 'lean4' ? `${item.name}.lean` : 'main.py',
        content: `# Repository: ${item.html_url}\nprint("Import ready for ${item.name}")\n`,
        language: pkgEcosystem === 'lean4' ? 'lean4' : 'python',
      },
    ],
  };
}

function matchCuratedPackages(q: string, ecosystem: DiscoverySearchQuery['ecosystem']): PackageMetadata[] {
  const lower = q.toLowerCase();
  return CURATED_PACKAGES.filter((pkg: PackageMetadata) => {
    if (ecosystem !== 'all' && pkg.ecosystem !== ecosystem) return false;
    if (!lower) return true;
    return (
      pkg.name.toLowerCase().includes(lower) ||
      pkg.description.toLowerCase().includes(lower) ||
      pkg.tags.some((t: string) => t.toLowerCase().includes(lower)) ||
      pkg.author.toLowerCase().includes(lower)
    );
  });
}

async function fetchGitHubSearchResults(
  q: string,
  lang: 'lean' | 'python',
  ghTokenHeader: unknown,
): Promise<
  | { readonly kind: 'rate_limited'; readonly headers: Headers }
  | { readonly kind: 'items'; readonly items: GitHubSearchItem[] }
  | { readonly kind: 'error' }
> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const ghHeaders: Record<string, string> = {
      Accept: 'application/vnd.github.v3+json',
      'User-Agent': 'Polyglot-Code-Studio/1.1',
    };
    if (typeof ghTokenHeader === 'string' && ghTokenHeader.trim()) {
      ghHeaders['Authorization'] = `Bearer ${ghTokenHeader.trim()}`;
    }

    const ghRes = await fetch(
      `https://api.github.com/search/repositories?q=${encodeURIComponent(
        q,
      )}+language:${lang}+stars:>0&sort=stars&order=desc&per_page=5`,
      { headers: ghHeaders, signal: controller.signal },
    );

    if (isGitHubRateLimited(ghRes)) {
      return { kind: 'rate_limited', headers: ghRes.headers };
    }
    if (!ghRes.ok) {
      return { kind: 'error' };
    }
    const data = (await ghRes.json()) as { items?: GitHubSearchItem[] };
    return { kind: 'items', items: data.items ?? [] };
  } catch {
    return { kind: 'error' };
  } finally {
    clearTimeout(timer);
  }
}

type ImportTargetResult =
  | {
      readonly ok: true;
      readonly owner: string;
      readonly repo: string;
      readonly ref: string;
      readonly token: string;
    }
  | {
      readonly ok: false;
      readonly error: 'INVALID_REPOSITORY_URL' | 'INVALID_PARAMETERS';
      readonly detail: string;
    };

function resolveImportTarget(
  body: DiscoveryImportBody,
  tokenHeader: unknown,
): ImportTargetResult {
  let owner = typeof body.owner === 'string' ? body.owner.trim() : undefined;
  let repo = typeof body.repo === 'string' ? body.repo.trim() : undefined;
  const ref = typeof body.ref === 'string' && body.ref.trim() ? body.ref.trim() : 'HEAD';
  const token =
    (typeof body.token === 'string' ? body.token.trim() : '') ||
    (typeof tokenHeader === 'string' ? tokenHeader.trim() : '');

  if ((!owner || !repo) && typeof body.repositoryUrl === 'string' && body.repositoryUrl.trim()) {
    try {
      const parsed = new URL(body.repositoryUrl.trim());
      if (parsed.protocol !== 'https:' || !ALLOWED_GITHUB_HOSTS.has(parsed.hostname.toLowerCase())) {
        return {
          ok: false,
          error: 'INVALID_REPOSITORY_URL',
          detail: 'Only HTTPS URLs on github.com are allowed.',
        };
      }
      const segments = parsed.pathname.split('/').filter(Boolean);
      if (segments.length >= 2) {
        owner = segments[0];
        repo = segments[1]?.replace(/\.git$/, '');
      }
    } catch {
      return {
        ok: false,
        error: 'INVALID_REPOSITORY_URL',
        detail: 'Invalid repositoryUrl format.',
      };
    }
  }

  const invalidIdent =
    !owner ||
    !repo ||
    !SAFE_IDENT_REGEX.test(owner) ||
    !SAFE_IDENT_REGEX.test(repo) ||
    owner.includes('..') ||
    repo.includes('..') ||
    !SAFE_REF_REGEX.test(ref) ||
    ref.includes('..');

  if (invalidIdent || !owner || !repo) {
    return {
      ok: false,
      error: 'INVALID_PARAMETERS',
      detail: 'Must provide valid owner, repo, and ref (or valid https://github.com/owner/repo URL).',
    };
  }

  return { ok: true, owner, repo, ref, token };
}

async function readResponseBytesWithLimit(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<
  | { readonly ok: true; readonly buffer: Uint8Array }
  | { readonly ok: false; readonly sizeBytes: number }
> {
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  const reader = body.getReader();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel();
      return { ok: false, sizeBytes: totalBytes };
    }
    chunks.push(value);
  }

  const fullBuffer = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    fullBuffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, buffer: fullBuffer };
}

/**
 * Core ingestion logic for uncompressed or streamed zipball archives.
 */
export function processRepositoryZipBytes(
  zipBytes: Uint8Array,
  repoName: string,
  owner = 'github',
  repoDescription?: string,
  starsCount = 0,
  licenseSpdx = 'Unknown',
): {
  project: Project;
  package: PackageMetadata;
  report: ToolchainCompatibilityReport;
} {
  // 1. Decompress entries using fflate and strip GitHub root wrapper
  const decompressed = fflate.unzipSync(zipBytes);
  const { validationEntries, processedFiles } = extractZipEntriesWithCommonPrefix(decompressed);

  // 2. Validate entries through ZipValidator with the differentiated 200 MB limit
  const validation = validateZipEntries(validationEntries, zipBytes.byteLength, {
    maxTotalUncompressedBytes: GITHUB_IMPORT_UNCOMPRESSED_LIMIT,
  });

  if (!validation.valid) {
    const err: Error & { validationErrors?: readonly string[] } = Object.assign(
      new Error(`Zip validation failed: ${validation.errors.join('; ')}`),
      { validationErrors: validation.errors },
    );
    throw err;
  }

  // 3. Convert valid entries to project files
  const projectFiles: ProjectFile[] = processedFiles.map(({ path: filePath, data }) => ({
    path: filePath,
    content: fflate.strFromU8(data),
    language: classifyProjectFileLanguage(filePath),
    isDirty: false,
  }));

  // 4. Determine ecosystem and evaluate compatibility
  const ecosystem: 'lean4' | 'python' = isLeanProject(projectFiles) ? 'lean4' : 'python';
  let report: ToolchainCompatibilityReport;
  let toolchain: PackageMetadata['toolchain'];
  let tags: readonly string[];

  if (ecosystem === 'python') {
    const derived = derivePythonMetadata(projectFiles);
    report = derived.report;
    toolchain = {
      pythonVersion: derived.pythonVersion,
      purePython: derived.purePython,
      pyodideCompatible: derived.pyodideCompatible,
    };
    tags = derived.tags;
  } else {
    report = evaluateLeanCompatibility(projectFiles);
    const toolchainFile = projectFiles.find((f) => f.path.endsWith('lean-toolchain'));
    const leanVersion = toolchainFile ? toolchainFile.content.trim() : TOOLCHAIN_VERSIONS.kiminaDefault;
    toolchain = { leanVersion };
    tags = ['lean4', 'github-repo', 'formal-verification'];
  }

  const now = new Date().toISOString();
  const projectId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `proj-${Date.now()}`;

  const project: Project = {
    id: projectId,
    name: repoName,
    type: ecosystem,
    files: projectFiles,
    createdAt: now,
    updatedAt: now,
    isPinned: false,
  };

  const pkg: PackageMetadata = {
    id: `gh-${ecosystem}-${owner}-${repoName}`,
    name: repoName,
    description: repoDescription ?? `Repository ${owner}/${repoName} da GitHub`,
    author: owner,
    repositoryUrl: `https://github.com/${owner}/${repoName}`,
    stars: starsCount,
    license: licenseSpdx,
    ecosystem,
    version: '1.0.0',
    tags,
    category: ecosystem === 'lean4' ? 'logic' : 'scientific',
    toolchain,
    files: projectFiles.map((f) => ({
      path: f.path,
      content: f.content,
      language: f.language,
    })),
  };

  return { project, package: pkg, report };
}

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
      const q = query.q.trim();
      const ecosystem = query.ecosystem;

      const cacheKey = `${ecosystem}:${q.toLowerCase()}`;
      const cached = serverCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        res.json(cached.result);
        return;
      }

      const results: PackageMetadata[] = matchCuratedPackages(q, ecosystem);

      if (q) {
        const searchLanguages: ('lean' | 'python')[] = [];
        if (ecosystem === 'lean4' || ecosystem === 'all') searchLanguages.push('lean');
        if (ecosystem === 'python' || ecosystem === 'all') searchLanguages.push('python');

        for (const lang of searchLanguages) {
          const outcome = await fetchGitHubSearchResults(q, lang, req.headers['x-github-token']);
          if (outcome.kind === 'rate_limited') {
            sendGitHubRateLimitResponse(res, outcome.headers);
            return;
          }
          if (outcome.kind === 'items') {
            for (const item of outcome.items) {
              if (!results.some((r) => r.repositoryUrl === item.html_url)) {
                results.push(mapGitHubItemToPackage(item, lang));
              }
            }
          }
        }
      }

      const payload: DiscoverySearchResult = {
        packages: results,
        results,
        total: results.length,
        source: 'reservoir',
      };

      serverCache.set(cacheKey, {
        result: payload,
        expiresAt: Date.now() + CACHE_TTL_MS,
      });

      res.json(payload);
    }
  );

  // POST /api/v1/discovery/import (Gap 1 & Gap 2)
  router.post(
    '/import',
    validateRequest({ body: DiscoveryImportBodySchema }),
    async (req: Request, res: Response): Promise<void> => {
      const { body } = getValidated<Record<string, string>, Record<string, unknown>, DiscoveryImportBody>(res);
      const target = resolveImportTarget(body, req.headers['x-github-token']);
      if (!target.ok) {
        sendProblemCode(req, res, 'INVALID_JSON_INPUT', {
          error: target.error,
          detail: target.detail,
        });
        return;
      }

      const zipballUrl = `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/zipball/${encodeURIComponent(target.ref)}`;
      const headers: Record<string, string> = {
        'User-Agent': 'Polyglot-Code-Studio/1.1',
        Accept: 'application/vnd.github.v3+json',
        ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}),
      };

      const response = await fetch(zipballUrl, { headers, redirect: 'follow' });
      if (isGitHubRateLimited(response)) {
        sendGitHubRateLimitResponse(res, response.headers);
        return;
      }

      if (!response.ok) {
        res.status(response.status).json({
          error: 'GITHUB_FETCH_FAILED',
          status: response.status,
          message: `Failed to download repository: HTTP ${response.status} ${response.statusText}`,
        });
        return;
      }

      const contentLengthHeader = response.headers.get('content-length');
      if (contentLengthHeader && Number(contentLengthHeader) > MAX_STREAM_BYTES) {
        sendProblemCode(req, res, 'REPO_TOO_LARGE', {
          error: 'REPO_TOO_LARGE',
          sizeBytes: Number(contentLengthHeader),
          limitBytes: MAX_STREAM_BYTES,
        });
        return;
      }

      if (!response.body) {
        sendProblemCode(req, res, 'BAD_GATEWAY', {
          error: 'EMPTY_RESPONSE',
          detail: 'No response body from GitHub.',
        });
        return;
      }

      const streamed = await readResponseBytesWithLimit(response.body, MAX_STREAM_BYTES);
      if (!streamed.ok) {
        sendProblemCode(req, res, 'REPO_TOO_LARGE', {
          error: 'REPO_TOO_LARGE',
          sizeBytes: streamed.sizeBytes,
          limitBytes: MAX_STREAM_BYTES,
        });
        return;
      }

      const result = processRepositoryZipBytes(streamed.buffer, target.repo, target.owner);
      res.status(200).json(result);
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
