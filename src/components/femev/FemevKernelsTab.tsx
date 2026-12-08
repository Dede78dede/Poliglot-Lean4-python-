import React from 'react';
import { TOOLCHAIN_VERSIONS } from '../../../shared/config/toolchain-policy';

interface KernelEntry {
  readonly id: string;
  readonly badge: string;
  readonly badgeClass: string;
  readonly description: string;
  readonly status: string;
}

const KERNEL_MATRIX: readonly KernelEntry[] = [
  {
    id: '1. leanchecker',
    badge: 'Official Sandboxed Kernel',
    badgeClass: 'text-cyan-400',
    description: 'Lean 4 C++ kernel isolated from metaprogramming baggage inside a mandatory sandbox.',
    status: 'Status: Active & Sandboxed',
  },
  {
    id: '2. con-leche',
    badge: 'Proven Consistent (Carneiro)',
    badgeClass: 'text-emerald-400',
    description: 'Written in Lean and formally proven consistent against set theory. 0.69x instructions.',
    status: 'Status: Verified Consistent',
  },
  {
    id: '3. con-ron',
    badge: 'Rust (Aeneas)',
    badgeClass: 'text-amber-400',
    description: 'Rust translation verified with Aeneas. Guarantees diversity against Lean runtime/compiler bugs.',
    status: 'Status: Aeneas Verified',
  },
  {
    id: '4. nanoda',
    badge: 'Haskell Derived',
    badgeClass: 'text-purple-400',
    description: 'Independent external typechecker verifying inductive definitions and universe levels.',
    status: 'Status: External Validated',
  },
  {
    id: '5. lean4lean',
    badge: 'digama0 / Lean',
    badgeClass: 'text-cyan-400',
    description: `Complete external typechecker written in Lean 4, bundled with ${TOOLCHAIN_VERSIONS.femevDefault}.`,
    status: 'Status: Bundled',
  },
  {
    id: '6. leanchecker-hardened',
    badge: 'Hardened Allocator',
    badgeClass: 'text-rose-400',
    description: 'Official kernel compiled with hardened memory allocator; memory corruption yields checked abort.',
    status: 'Status: Memory Guarded',
  },
];

export function FemevKernelsTab(): React.JSX.Element {
  return (
    <div className="space-y-4">
      <div className="p-4 bg-[#070A0F] border border-slate-800 space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-100 font-mono">
            Lean 4.35.0 Multi-Kernel Matrix
          </h3>
          <span className="text-xs font-mono text-emerald-400 border border-emerald-800/80 bg-emerald-950/40 px-2 py-0.5">
            lake check --paranoid
          </span>
        </div>
        <p className="text-xs text-slate-400 leading-relaxed">
          Verification succeeds ONLY when all 6 independent typecheckers achieve complete consensus on the generated development.
        </p>
      </div>

      <div className="space-y-2 text-xs font-mono">
        {KERNEL_MATRIX.map((kernel) => (
          <div key={kernel.id} className="p-3 bg-[#0E131F] border border-slate-800 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-200">{kernel.id}</span>
              <span className={`text-[10px] ${kernel.badgeClass}`}>{kernel.badge}</span>
            </div>
            <p className="text-[11px] text-slate-400">{kernel.description}</p>
            <div className="text-emerald-400 text-[10px]">{kernel.status}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
