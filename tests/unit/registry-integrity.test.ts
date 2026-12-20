import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXECUTION_ERROR_CODES } from '../../src/types/execution';
import {
  EXECUTION_ERROR_HINTS,
  getExecutionErrorHint,
} from '../../src/registries/execution-error-hints';
import { ERROR_REGISTRY } from '../../shared/errors/error-registry';
import { FEATURE_FLAGS, featureFlagRegistry } from '../../shared/flags/feature-flag-registry';
import {
  AVAILABLE_LEAN_TOOLCHAINS,
  DEFAULT_LEAN_TOOLCHAIN,
  TOOLCHAIN_POLICY,
  TOOLCHAIN_VERSIONS,
  formatElanToolchain,
  isToolchainSupported,
} from '../../shared/config/toolchain-policy';
import { API_ENDPOINTS } from '../../shared/config/api-endpoints';
import { CommandRegistry } from '../../src/services/navigation/command-registry';

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTsFiles(fullPath));
    } else if (
      entry.isFile() &&
      (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) &&
      !entry.name.endsWith('.d.ts')
    ) {
      out.push(fullPath);
    }
  }
  return out;
}

describe('Registry & Boundary Integrity (Sprint 2)', () => {
  it('links every ExecutionErrorCode cleanly to EXECUTION_ERROR_HINTS and canonical ERROR_REGISTRY', () => {
    for (const code of EXECUTION_ERROR_CODES) {
      expect(EXECUTION_ERROR_HINTS[code]).toBeDefined();
      const hint = getExecutionErrorHint(code);
      expect(hint.title.length).toBeGreaterThan(0);
      expect(hint.recovery.length).toBeGreaterThan(0);
      expect(hint.errorCode in ERROR_REGISTRY).toBe(true);
      expect(hint.rfcStatus).toBe(ERROR_REGISTRY[hint.errorCode].httpStatus);
      expect(hint.rfcProblemType).toBe(ERROR_REGISTRY[hint.errorCode].problemType);
    }
  });

  it('validates governance metadata for all 50 FEATURE_FLAGS entries', () => {
    const entries = Object.entries(FEATURE_FLAGS);
    expect(entries.length).toBeGreaterThanOrEqual(50);
    const now = Date.now();
    const listedNames = new Set<string>(featureFlagRegistry.list().map((f) => f.name));

    for (const [key, flag] of entries) {
      expect(listedNames.has(key)).toBe(true);
      expect(flag.owner.trim().length).toBeGreaterThan(0);
      expect(flag.phase.trim().length).toBeGreaterThan(0);
      expect(flag.description.trim().length).toBeGreaterThan(0);
      expect(Date.parse(flag.expiresAt)).toBeGreaterThan(now);
    }
  });

  it('aligns TOOLCHAIN_POLICY, AVAILABLE_LEAN_TOOLCHAINS, DEFAULT_LEAN_TOOLCHAIN, and TOOLCHAIN_VERSIONS', () => {
    expect(Object.keys(TOOLCHAIN_POLICY)).toHaveLength(12);
    expect(isToolchainSupported(DEFAULT_LEAN_TOOLCHAIN)).toBe(true);

    for (const tc of AVAILABLE_LEAN_TOOLCHAINS) {
      expect(isToolchainSupported(tc)).toBe(true);
      expect(formatElanToolchain(tc)).toBe(`leanprover/lean4:${tc}`);
    }

    expect(formatElanToolchain('leanprover/lean4:v4.35.0')).toBe('leanprover/lean4:v4.35.0');

    for (const [alias, version] of Object.entries(TOOLCHAIN_VERSIONS)) {
      if (alias === 'preflightDefault') {
        expect(version).toBe('v4.34.0');
      } else {
        expect(isToolchainSupported(version)).toBe(true);
      }
    }
  });

  it('enforces API_ENDPOINTS prefix invariants and URI-encoding on parameterized builders', () => {
    const checkStaticPath = (urlPath: string) => {
      if (urlPath === '/healthz' || urlPath === '/readyz') {
        return;
      }
      expect(urlPath.startsWith('/api/v1/')).toBe(true);
      expect(urlPath.length).toBeGreaterThan('/api/v1/'.length);
    };

    for (const group of Object.values(API_ENDPOINTS)) {
      for (const endpoint of Object.values(group)) {
        if (typeof endpoint === 'string') {
          checkStaticPath(endpoint);
        }
      }
    }

    expect(API_ENDPOINTS.auth.userById('a/b c')).toBe('/api/v1/auth/users/a%2Fb%20c');
    expect(API_ENDPOINTS.workspaces.verify('ws?1#2')).toBe('/api/v1/workspaces/ws%3F1%232/blueprint/verify');
    expect(API_ENDPOINTS.discovery.search('lean mathlib', 'lean4')).toBe(
      '/api/v1/discovery/search?q=lean%20mathlib&ecosystem=lean4'
    );
    expect(API_ENDPOINTS.projects.lspecCiTemplate('proj/1')).toBe(
      '/api/v1/projects/proj%2F1/lspec-ci-template'
    );
  });

  it('supports typed executeCommand overloads on CommandRegistry', async () => {
    const registry = new CommandRegistry();
    let openedId: string | undefined;
    const d = registry.registerCommand({
      id: 'file.openProject',
      title: 'Open Project',
      category: 'File',
      handler: (...args) => {
        openedId = typeof args[0] === 'string' ? args[0] : undefined;
        return openedId ?? null;
      },
    });

    const result = await registry.executeCommand('file.openProject', 'proj-42');
    expect(result).toBe('proj-42');
    expect(openedId).toBe('proj-42');

    d.dispose();
    registry.destroy();
  });

  it('prevents accidental module basename collisions across src/services, server/src/services, src/registries, and shared', () => {
    const root = process.cwd();
    const dirs = ['src/services', 'server/src/services', 'src/registries', 'shared'];
    const byBasename = new Map<string, string[]>();

    for (const dir of dirs) {
      for (const fullPath of walkTsFiles(path.join(root, dir))) {
        const rel = path.relative(root, fullPath).replace(/\\/g, '/');
        const base = path.basename(fullPath);
        const list = byBasename.get(base) ?? [];
        list.push(rel);
        byBasename.set(base, list);
      }
    }

    const intentionalArchitecturalPairs = new Set([
      'session-manager.ts',
      'verification-formula.ts',
      'bridge-envelope-registry.ts',
      'mcp-server.ts',
      'streamable-http.ts',
    ]);
    const canonicalSharedShims = new Set([
      'policy.ts',
      'proof-search-validator.ts',
      'python-deterministic-fixer.ts',
      'settings-schema.ts',
      'settings-types.ts',
      'mcp-client-types.ts',
      'mcp-discover.ts',
      'mcp-rate-limiter.ts',
      'mcp-server-registry.ts',
      'mcp-transports.ts',
      'tool-search.ts',
      'virtual-tools.ts',
      'automation-metrics.ts',
      'otel-backend.ts',
      'otel-types.ts',
      'provider-capabilities.ts',
      'structural-diff.ts',
      'health-service.ts',
      'bibliography.ts',
      'ro-crate.ts',
      'scaffold-templates.ts',
      'blueprint-stub-generator.ts',
      'config-manager.ts',
      'cross-artifact-search.ts',
      'archive-service.ts',
      'trash-service.ts',
      'preview-service.ts',
      'paperproof-http-client.ts',
      'proof-reuse-service.ts',
      'fidelity-gate.ts',
      'hash-utils.ts',
      'when-operators.ts',
      'when-parser.ts',
      'when-evaluator.ts',
      'when-clause.ts',
      'context-key-service.ts',
      'command-registry.ts',
      'project-export-bundle.ts',
      'ai-provider-registry.ts',
      'pypi-snapshot-registry.ts',
      'pypi-wheel-query.ts',
      'package-tier-classifier.ts',
      'LeanDependencyResolver.ts',
      'PythonDependencyResolver.ts',
      'DiscoveryEngine.ts',
      'retrieval-memory.ts',
      'proposal-loop.ts',
      'lp2-adapter.ts',
      'mathesis-provider.ts',
      'treethink-provider.ts',
      'lean-beam-client.ts',
      'paperproof-mcp-client.ts',
    ]);
    const unexpectedCollisions: Record<string, string[]> = {};

    for (const [base, files] of byBasename.entries()) {
      if (files.length <= 1 || intentionalArchitecturalPairs.has(base)) {
        continue;
      }
      if (base === 'index.ts' && files.every((f) => f.startsWith('shared/'))) {
        continue;
      }
      if (canonicalSharedShims.has(base)) {
        const shimFile = files.find(
          (f) => f.startsWith('src/services/') || f.startsWith('server/src/services/')
        );
        if (shimFile) {
          const content = fs.readFileSync(path.join(root, shimFile), 'utf-8');
          expect(content).toMatch(/export \* from ['"].*shared\//);
          continue;
        }
      }
      unexpectedCollisions[base] = files;
    }

    expect(unexpectedCollisions).toEqual({});
  });
});
