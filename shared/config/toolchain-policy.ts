/**
 * Canonical Unified Lean 4 Toolchain Policy (Isomorphic SSOT)
 *
 * Formal specification of the 12 Lean 4 toolchains supported across
 * Polyglot Code Studio client panels, server runners, and formal bridges.
 */

export interface ToolchainBinding {
  readonly toolchain: string; // e.g., "v4.35.0"
  readonly owner: string; // e.g., "femev-runner"
  readonly purpose: string; // e.g., "6-kernel paranoid check"
  readonly stability: 'stable' | 'rc' | 'fork';
  readonly pinnedCommit?: string;
}

export const TOOLCHAIN_POLICY = {
  'v4.28.0': {
    toolchain: 'v4.28.0',
    owner: 'kimina',
    purpose: 'Kimina legacy support',
    stability: 'stable',
  },
  'v4.31.0': {
    toolchain: 'v4.31.0',
    owner: 'kimina',
    purpose: 'Kimina legacy support',
    stability: 'stable',
  },
  'v4.31.0-rc2': {
    toolchain: 'v4.31.0-rc2',
    owner: 'pastalean-runner',
    purpose: 'PastaLean (upstream pin)',
    stability: 'rc',
    pinnedCommit: 'a8f9c12b4e87d10c81d3ef16e53c457d192e42a9',
  },
  'v4.32.0': {
    toolchain: 'v4.32.0',
    owner: 'leancert-runner',
    purpose: 'LeanCert certificate checkers',
    stability: 'stable',
  },
  'v4.32.2': {
    toolchain: 'v4.32.2',
    owner: 'femev-runner',
    purpose: 'LeanInteract v0.11.5',
    stability: 'stable',
  },
  'v4.33.0': {
    toolchain: 'v4.33.0',
    owner: 'leanflow-runner',
    purpose: 'Verso Blueprint v4.33.0',
    stability: 'stable',
  },
  'v4.33.1': {
    toolchain: 'v4.33.1',
    owner: 'pantograph',
    purpose: 'Pantograph v0.3.19',
    stability: 'stable',
  },
  'v4.34.0-rc1': {
    toolchain: 'v4.34.0-rc1',
    owner: 'femev-runner',
    purpose: 'lean-beam validated',
    stability: 'rc',
  },
  'v4.34.1': {
    toolchain: 'v4.34.1',
    owner: 'femev-runner',
    purpose: 'Lungo v1.86.160',
    stability: 'stable',
  },
  'v4.35.0-rc2': {
    toolchain: 'v4.35.0-rc2',
    owner: 'leanflow-runner',
    purpose: 'doc-gen4 v4.35.0-rc2',
    stability: 'rc',
  },
  'v4.35.0-rc4': {
    toolchain: 'v4.35.0-rc4',
    owner: 'kimina',
    purpose: 'Kimina latest RC',
    stability: 'rc',
  },
  'v4.35.0': {
    toolchain: 'v4.35.0',
    owner: 'femev-runner',
    purpose: '6-kernel paranoid check, Veriphy, LeanFlow default',
    stability: 'stable',
  },
} as const satisfies Record<string, ToolchainBinding>;

export type SupportedToolchain = keyof typeof TOOLCHAIN_POLICY;

export const AVAILABLE_LEAN_TOOLCHAINS = Object.freeze([
  'v4.28.0',
  'v4.31.0',
  'v4.31.0-rc2',
  'v4.32.2',
  'v4.33.1',
  'v4.34.1',
  'v4.35.0-rc4',
  'v4.35.0',
] as const satisfies readonly SupportedToolchain[]);

export type AvailableLeanToolchain = (typeof AVAILABLE_LEAN_TOOLCHAINS)[number];

export const DEFAULT_LEAN_TOOLCHAIN: AvailableLeanToolchain = 'v4.35.0-rc4';

export const TOOLCHAIN_VERSIONS = Object.freeze({
  femevDefault: 'v4.35.0' as SupportedToolchain,
  kiminaDefault: 'v4.35.0-rc4' as SupportedToolchain,
  leancert: 'v4.32.0' as SupportedToolchain,
  leanInteract: 'v4.32.2' as SupportedToolchain,
  lungo: 'v4.34.1' as SupportedToolchain,
  pantograph: 'v4.33.1' as SupportedToolchain,
  nerodiaMinimum: 'v4.33.0' as SupportedToolchain,
  nerodiaDefault: 'v4.33.1' as SupportedToolchain,
  lspecDefault: 'v4.35.0' as SupportedToolchain,
  leanflowDefault: 'v4.35.0' as SupportedToolchain,
  archiveDefault: 'v4.34.0-rc1' as SupportedToolchain,
  preflightDefault: 'v4.34.0',
} as const);

export function formatElanToolchain(version: string): string {
  return version.startsWith('leanprover/lean4:') ? version : `leanprover/lean4:${version}`;
}

export function getToolchainBinding(toolchain: string): ToolchainBinding | undefined {
  return (TOOLCHAIN_POLICY as Record<string, ToolchainBinding>)[toolchain];
}

export function listSupportedToolchains(): readonly ToolchainBinding[] {
  return Object.values(TOOLCHAIN_POLICY);
}

export function isToolchainSupported(toolchain: string): toolchain is SupportedToolchain {
  return toolchain in TOOLCHAIN_POLICY;
}
