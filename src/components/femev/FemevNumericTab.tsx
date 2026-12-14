import React from 'react';
import { ShieldCheck, Play } from 'lucide-react';
import { TOOLCHAIN_VERSIONS } from '../../../shared/config/toolchain-policy';
import type { LeanCertVerifyResult } from '../../../server/src/services/leancert/leancert-bridge';

export type NumericVerificationMethod = 'interval' | 'taylor-model' | 'solver';

export interface FemevNumericTabProps {
  readonly numericClaim: string;
  readonly onNumericClaimChange: (claim: string) => void;
  readonly numericMethod: NumericVerificationMethod;
  readonly onNumericMethodChange: (method: NumericVerificationMethod) => void;
  readonly isVerifyingNumeric: boolean;
  readonly numericResult: LeanCertVerifyResult | null;
  readonly onVerifyNumeric: () => Promise<void>;
}

const NUMERIC_METHODS: readonly NumericVerificationMethod[] = ['interval', 'taylor-model', 'solver'];

export function FemevNumericTab({
  numericClaim,
  onNumericClaimChange,
  numericMethod,
  onNumericMethodChange,
  isVerifyingNumeric,
  numericResult,
  onVerifyNumeric,
}: FemevNumericTabProps): React.JSX.Element {
  return (
    <div className="space-y-4">
      <div className="p-4 bg-[#070A0F] border border-slate-800 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-100 font-mono flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              LeanCert Numerical Verification
            </h3>
            <p className="text-[11px] text-slate-400">
              Certified interval bounds & Taylor models (Lean {TOOLCHAIN_VERSIONS.leancert} & SDK v0.3.2)
            </p>
          </div>
          <button
            type="button"
            onClick={() => void onVerifyNumeric()}
            disabled={isVerifyingNumeric}
            className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-black font-semibold text-xs font-mono flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            <Play className="w-3 h-3" />
            <span>{isVerifyingNumeric ? 'Verifying...' : 'Verify Bounds'}</span>
          </button>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
            <span className="uppercase">Mathematical Claim:</span>
            <span className="text-[10px] text-cyan-400">Toolchain: Lean {TOOLCHAIN_VERSIONS.leancert}</span>
          </div>
          <input
            type="text"
            value={numericClaim}
            onChange={(e) => onNumericClaimChange(e.target.value)}
            className="w-full p-2 bg-[#03060A] border border-slate-800 text-xs font-mono text-slate-200 focus:outline-none focus:border-cyan-500"
            placeholder="e.g. sin(x) < 1 for all x in [0, 2]"
          />

          <div className="flex items-center gap-4 text-xs font-mono pt-1">
            <span className="text-slate-400 text-[11px]">Method:</span>
            {NUMERIC_METHODS.map((m) => (
              <label key={m} className="flex items-center gap-1.5 cursor-pointer text-slate-300">
                <input
                  type="radio"
                  name="numericMethod"
                  value={m}
                  checked={numericMethod === m}
                  onChange={() => onNumericMethodChange(m)}
                  className="accent-cyan-500"
                />
                <span className="text-[11px] capitalize">{m}</span>
              </label>
            ))}
          </div>
        </div>
      </div>

      {numericResult && (
        <div className="p-4 bg-[#070A0F] border border-slate-800 space-y-3 font-mono text-xs">
          <div className="flex items-center justify-between">
            <span className="text-slate-300 font-bold uppercase">Certificate Inspection:</span>
            <span
              className={`text-[10px] px-2 py-0.5 border ${
                numericResult.outcome.kind === 'numeric-certificate'
                  ? 'border-amber-800 bg-amber-950/40 text-amber-400 font-bold'
                  : 'border-rose-800 bg-rose-950/40 text-rose-400'
              }`}
            >
              {numericResult.outcome.kind === 'numeric-certificate' ? 'NUMERIC CERTIFICATE (UNVERIFIED)' : 'CALCULATION FAILED'}
            </span>
          </div>

          {numericResult.bounds && (
            <div className="p-3 bg-[#03060A] border border-slate-800 grid grid-cols-2 gap-2 text-center">
              <div>
                <div className="text-[10px] text-slate-400 uppercase">Lower Bound</div>
                <div className="text-sm font-bold text-cyan-300 tabular-nums">
                  {numericResult.bounds.lower.toFixed(4)}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400 uppercase">Upper Bound</div>
                <div className="text-sm font-bold text-emerald-300 tabular-nums">
                  {numericResult.bounds.upper.toFixed(4)}
                </div>
              </div>
            </div>
          )}

          {numericResult.certificate && (
            <div className="space-y-1">
              <div className="text-[10px] text-slate-400 uppercase">Certificate Fingerprint (SHA-256):</div>
              <div className="p-2 bg-[#03060A] border border-slate-800/80 text-[10px] text-slate-400 break-all select-all">
                {numericResult.certificate}
              </div>
            </div>
          )}

          {numericResult.error && (
            <div className="p-2 bg-rose-950/20 border border-rose-900/60 text-rose-400 text-[11px]">
              {numericResult.error}
            </div>
          )}

          <div className="p-2 bg-[#0E1420] border border-slate-800 text-[10px] text-slate-400 leading-relaxed">
            <strong>ADR-0027 Authority Model:</strong> Python SDK computes candidate interval bounds;
            Lean {TOOLCHAIN_VERSIONS.leancert} kernel certificate checkers verify the proof certificates.
          </div>
        </div>
      )}
    </div>
  );
}
