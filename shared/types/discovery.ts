import { z } from 'zod';
import type { ProjectFile } from './projects';

export const DiscoveryEcosystemSchema = z.enum(['lean4', 'python', 'all']);
export type DiscoveryEcosystem = z.infer<typeof DiscoveryEcosystemSchema>;

export const ToolchainStatusSchema = z.enum(['compatible', 'mismatch', 'unknown']);
export type ToolchainStatus = z.infer<typeof ToolchainStatusSchema>;

export type WasmCompatibilityTier =
  | 'wheel-available'
  | 'pyodide-recipe'
  | 'recipe-patched-pure-python'
  | 'pure-python'
  | 'build-required'
  | 'incompatible';

export type AllowedPlatformTag =
  | 'pyemscripten_2026_0_wasm32'
  | 'pure-python'
  | 'incompatible';

export interface WheelArtifactInfo {
  readonly filename: string;
  readonly platformTag: string;
  readonly pythonTag: string;
  readonly abiTag: string;
  readonly uploadTime?: string;
  readonly sizeBytes?: number;
  readonly downloadUrl?: string;
}

export interface PackageClassification {
  readonly packageName: string;
  readonly version: string;
  readonly tier: WasmCompatibilityTier;
  readonly platformTag: AllowedPlatformTag;
  readonly matchedWheel?: WheelArtifactInfo;
  readonly isWasmSupported: boolean;
  readonly pyodideCompatible: boolean;
  readonly requiresBuild: boolean;
  readonly sourceOrigin: 'live-pypi' | 'cached' | 'snapshot-fallback';
  readonly explanation: string;
}

export interface ToolchainRequirement {
  readonly leanVersion?: string;
  readonly mathlibCommit?: string;
  readonly pythonVersion?: string;
  readonly purePython?: boolean;
  readonly pyodideCompatible?: boolean;
  readonly wasmTier?: WasmCompatibilityTier;
  readonly platformTag?: AllowedPlatformTag;
  readonly classificationExplanation?: string;
}

export interface PackageMetadata {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly author: string;
  readonly repositoryUrl: string;
  readonly homepageUrl?: string;
  readonly stars: number;
  readonly license: string;
  readonly ecosystem: 'lean4' | 'python';
  readonly version: string;
  readonly tags: readonly string[];
  readonly category: 'logic' | 'topology' | 'algebra' | 'number-theory' | 'scientific' | 'cas' | 'smt' | 'algorithms';
  readonly toolchain: ToolchainRequirement;
  readonly files: readonly {
    readonly path: string;
    readonly content: string;
    readonly language: ProjectFile['language'];
  }[];
}

export interface LeanDependencyAnalysis {
  readonly toolchainVersion?: string;
  readonly mathlibDependency?: {
    readonly name: string;
    readonly gitUrl: string;
    readonly revision?: string;
  };
  readonly dependencies: readonly {
    readonly name: string;
    readonly gitUrl?: string;
    readonly revision?: string;
  }[];
}

export interface PythonDependencyAnalysis {
  readonly requirements: readonly {
    readonly name: string;
    readonly specifier?: string;
    readonly isWasmSupported: boolean;
    readonly tier?: WasmCompatibilityTier;
    readonly platformTag?: AllowedPlatformTag;
    readonly explanation?: string;
  }[];
  readonly hasUnsupportedCExtensions: boolean;
  readonly unsupportedPackages: readonly string[];
  readonly classifications?: readonly PackageClassification[];
}

export interface ToolchainCompatibilityReport {
  readonly status: ToolchainStatus;
  readonly ecosystem: 'lean4' | 'python';
  readonly requiredVersion: string;
  readonly currentVersion: string;
  readonly verifiedAllowed: boolean;
  readonly warning?: string;
  readonly notes: readonly string[];
  readonly leanAnalysis?: LeanDependencyAnalysis;
  readonly pythonAnalysis?: PythonDependencyAnalysis;
}

export interface DiscoverySearchResult {
  readonly packages: readonly PackageMetadata[];
  readonly results?: readonly PackageMetadata[];
  readonly total: number;
  readonly source: 'reservoir' | 'github' | 'pypi' | 'curated-cache';
  readonly warning?: 'RATE_LIMITED' | 'NETWORK_ERROR';
  readonly resetAt?: string;
}

export interface DiscoveryRateLimitResponse {
  readonly results: readonly PackageMetadata[];
  readonly warning: 'RATE_LIMITED' | 'NETWORK_ERROR';
  readonly resetAt?: string;
}
