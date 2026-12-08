import React from 'react';
import {
  Compass,
  Sparkles,
  Star,
  ExternalLink,
  CheckCircle2,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Download,
  Layers,
} from 'lucide-react';
import type {
  PackageMetadata,
  ToolchainCompatibilityReport,
} from '../../types/discovery';
import { packageTierClassifier } from '../../services/discovery/package-tier-classifier';
import { pyodideBuildService } from '../../services/discovery/pyodide-build-service';

export interface DiscoveryPackageCardProps {
  readonly pkg: PackageMetadata;
  readonly report: ToolchainCompatibilityReport;
  readonly isExpanded: boolean;
  readonly onToggleExpand: () => void;
  readonly onImport: (pkg: PackageMetadata) => void;
  readonly onRequestPyodideBuild: (name: string, version: string) => void;
}

export function DiscoveryPackageCard({
  pkg,
  report,
  isExpanded,
  onToggleExpand,
  onImport,
  onRequestPyodideBuild,
}: DiscoveryPackageCardProps): React.JSX.Element {
  return (
    <div className="rounded-xl bg-[#0e1420] border border-neutral-800 hover:border-neutral-700 transition-all p-4 space-y-3">
      {/* Card Header */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-semibold text-sm text-white">{pkg.name}</span>
            <span className="px-1.5 py-0.5 rounded bg-neutral-800 text-[10px] text-neutral-400 font-mono tabular-nums">
              v{pkg.version}
            </span>

            {pkg.ecosystem === 'lean4' ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-950/70 border border-blue-800/80 text-[10px] text-blue-300 font-medium">
                <Compass className="w-2.5 h-2.5" /> Lean 4
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-950/70 border border-emerald-800/80 text-[10px] text-emerald-300 font-medium">
                <Sparkles className="w-2.5 h-2.5" /> Python 3.14
              </span>
            )}

            <span className="inline-flex items-center gap-1 text-[11px] text-neutral-400 tabular-nums">
              <Star className="w-3 h-3 text-amber-400 fill-amber-400" />
              {(pkg.stars ?? 0).toLocaleString()}
            </span>
          </div>

          <p className="text-xs text-neutral-300 leading-relaxed">{pkg.description}</p>
        </div>

        {/* Actions */}
        <div className="flex items-center gap-2 shrink-0 self-end sm:self-start">
          <a
            href={pkg.repositoryUrl}
            target="_blank"
            rel="noreferrer"
            className="p-1.5 rounded-lg border border-neutral-800 bg-neutral-900/60 text-neutral-400 hover:text-white transition-colors"
            title="Vedi repository sorgente"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
          <button
            type="button"
            onClick={() => onImport(pkg)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium text-xs shadow-md transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Importa Progetto</span>
          </button>
        </div>
      </div>

      {/* Compatibility Badge Preview */}
      <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-neutral-800/60 text-xs">
        {pkg.ecosystem === 'python' ? (() => {
          const toolchain = pkg.toolchain ?? {};
          const tier = toolchain.wasmTier ?? (report.status === 'compatible' ? 'pure-python' : 'incompatible');
          const platformTag = toolchain.platformTag ?? (report.status === 'compatible' ? 'pure-python' : 'incompatible');
          const tierBadge = packageTierClassifier.getTierBadgeInfo(tier, platformTag);
          return (
            <div className="flex items-center gap-2">
              <div className={`flex items-center gap-1.5 px-2 py-0.5 border font-mono text-[11px] ${tierBadge.borderClass} ${tierBadge.colorClass}`}>
                {report.status === 'compatible' ? (
                  <CheckCircle2 className="w-3 h-3" />
                ) : (
                  <AlertTriangle className="w-3 h-3" />
                )}
                <span className="font-semibold">{tierBadge.label}</span>
              </div>
              {tier === 'build-required' && pyodideBuildService.isFeatureEnabled() && (
                <button
                  type="button"
                  onClick={() => onRequestPyodideBuild(pkg.name, pkg.version)}
                  className="px-2 py-0.5 text-[10px] font-mono bg-amber-950/40 border border-amber-700/60 text-amber-300 hover:bg-amber-900/50 transition-colors"
                >
                  Richiedi pyodide-build
                </button>
              )}
            </div>
          );
        })() : report.status === 'compatible' ? (
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-950/50 border border-emerald-800/80 text-emerald-300">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
            <span className="font-medium">
              {`Compatibile (Lean ${report.currentVersion})`}
            </span>
          </div>
        ) : (
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-amber-950/60 border border-amber-800/80 text-amber-300">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
            <span className="font-medium">
              {`Toolchain non allineata (Richiede ${report.requiredVersion}, ambiente attuale ${report.currentVersion})`}
            </span>
          </div>
        )}

        <div className="flex items-center gap-1 text-[11px] text-neutral-500">
          <span>Autore:</span>
          <span className="text-neutral-300 font-mono">{pkg.author}</span>
          <span className="mx-1">•</span>
          <span>Licenza:</span>
          <span className="text-neutral-300 font-mono">{pkg.license}</span>
        </div>

        <button
          type="button"
          onClick={onToggleExpand}
          className="ml-auto flex items-center gap-1 text-[11px] text-blue-400 hover:text-blue-300 transition-colors"
        >
          <span>{isExpanded ? 'Nascondi dettagli' : 'Ispeziona dipendenze'}</span>
          {isExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
        </button>
      </div>

      {/* Expanded Dependency Inspection */}
      {isExpanded && (
        <div className="mt-2 p-3 rounded-lg bg-[#070a10] border border-neutral-800 text-xs space-y-2">
          <div className="font-semibold text-slate-200 flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5 text-blue-400" />
            <span>Analisi Dipendenze e Requisiti Toolchain</span>
          </div>

          {report.warning && (
            <div className="p-2.5 rounded bg-amber-950/40 border border-amber-800/60 text-amber-300 text-[11px] font-mono leading-relaxed">
              {report.warning}
            </div>
          )}

          <div className="space-y-1 text-[11px] text-neutral-300 font-mono">
            {report.notes.map((note, i) => (
              <div key={i} className="flex items-start gap-1.5">
                <span className="text-neutral-500">•</span>
                <span>{note}</span>
              </div>
            ))}
          </div>

          <div className="pt-2 border-t border-neutral-800 flex items-center justify-between text-[11px] text-neutral-400">
            <span>File inclusi nel template:</span>
            <div className="flex gap-2">
              {(pkg.files ?? []).map((f) => (
                <span key={f.path} className="px-1.5 py-0.5 rounded bg-neutral-900 border border-neutral-800 text-neutral-300 font-mono">
                  {f.path}
                </span>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
