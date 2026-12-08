import React from 'react';
import { Badge } from '../../shared/ui/badge';
import { VirtualizedContainer } from '../../shared/ui/virtualized-container';
import { PROOF_STATUS } from '../../constants/navigation';

interface ProofItem {
  readonly id: string;
  readonly theorem: string;
  readonly status: typeof PROOF_STATUS[keyof typeof PROOF_STATUS];
  readonly durationMs: number;
}

const SAMPLE_PROOF_ITEMS: readonly ProofItem[] = Array.from({ length: 150 }, (_, i) => ({
  id: `thm-${i + 1}`,
  theorem: `theorem pythagorean_lattice_${i + 1} (a b c : ℤ) : a^2 + b^2 = c^2`,
  status:
    i % 4 === 0
      ? PROOF_STATUS.FAILED
      : i % 3 === 0
      ? PROOF_STATUS.UNVERIFIED
      : PROOF_STATUS.VERIFIED,
  durationMs: 12 + (i % 20) * 8,
}));

export function ProofLedgerView(): React.JSX.Element {
  return (
    <div className="h-full p-4 sm:p-6 max-w-6xl mx-auto flex flex-col gap-4 w-full overflow-hidden">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-semibold text-slate-100">Formal Proof Ledger</h2>
          <p className="text-xs text-slate-400">
            Virtualized at &gt;100 items using react-window v2.3.0 List ({SAMPLE_PROOF_ITEMS.length} registered claims)
          </p>
        </div>
      </div>

      <div className="flex-1 border border-slate-800 rounded-lg bg-slate-900/40 overflow-hidden">
        <VirtualizedContainer
          items={SAMPLE_PROOF_ITEMS}
          threshold={100}
          rowHeight={48}
          height={550}
          keyExtractor={(item) => item.id}
          renderItem={(item) => (
            <div className="flex items-center justify-between px-3 sm:px-4 py-2 border-b border-slate-800/60 hover:bg-slate-800/40 text-xs min-h-[48px] touch-manipulation">
              <div className="flex items-center gap-2 sm:gap-3 truncate pr-2">
                <span className="font-mono text-slate-400 text-[11px] shrink-0 tabular-nums">{item.id}</span>
                <span className="font-mono text-slate-200 truncate">{item.theorem}</span>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className="text-[11px] text-slate-500 font-mono tabular-nums hidden sm:inline">
                  {item.durationMs}ms
                </span>
                <Badge
                  variant={
                    item.status === PROOF_STATUS.VERIFIED
                      ? 'verified'
                      : item.status === PROOF_STATUS.FAILED
                      ? 'error'
                      : 'warning'
                  }
                >
                  {item.status.toUpperCase()}
                </Badge>
              </div>
            </div>
          )}
        />
      </div>
    </div>
  );
}
