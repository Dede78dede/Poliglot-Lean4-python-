import React, { useState } from 'react';
import {
  LSpecRunnerService,
  type LSpecResult,
} from '../../services/lean-tooling/lspec-runner';
import {
  renderLSpecWorkflowTemplate,
  type LSpecCiTemplateResult,
} from '../../../shared/lean-tooling/lspec-ci-template';
import { authorizedFetch } from '../../services/auth/api-client';
import { API_ENDPOINTS } from '../../../shared/config/api-endpoints';
import { TOOLCHAIN_VERSIONS } from '../../../shared/config/toolchain-policy';
import { createLogger } from '../../../shared/logging/logger';
import { getErrorMessage } from '../../../shared/errors/error-utils';
import {
  downloadLSpecWorkflow,
  LSpecCiPreview,
  LSpecHeader,
  LSpecTestSummary,
} from './LSpecPanelParts';

const logger = createLogger('lspec-panel');

export interface LSpecPanelProps {
  readonly projectPath?: string;
  readonly projectName?: string;
  readonly onAddToProject?: (filePath: string, content: string) => void;
}

export function LSpecPanel({
  projectPath = '/workspace/projects/current',
  projectName = 'my-lean-project',
  onAddToProject,
}: LSpecPanelProps): React.JSX.Element {
  const runner = new LSpecRunnerService();
  const [isRunning, setIsRunning] = useState(false);
  const [testResult, setTestResult] = useState<LSpecResult | null>(null);
  const [isGeneratingCi, setIsGeneratingCi] = useState(false);
  const [ciResult, setCiResult] = useState<LSpecCiTemplateResult | null>(null);
  const [copied, setCopied] = useState(false);
  const [applied, setApplied] = useState(false);

  const handleRunTests = async () => {
    setIsRunning(true);
    try {
      const res = await runner.runTests(projectPath);
      setTestResult(res);
    } catch (err: unknown) {
      logger.error('Failed to run LSpec tests', undefined, { error: getErrorMessage(err) });
    } finally {
      setIsRunning(false);
    }
  };

  const handleGenerateCi = async () => {
    setIsGeneratingCi(true);
    try {
      const safeProjectId = projectName.replace(/[^a-zA-Z0-9_-]/g, '_') || 'default';
      try {
        const response = await authorizedFetch(API_ENDPOINTS.projects.lspecCiTemplate(safeProjectId), {
          method: 'POST',
          body: JSON.stringify({
            projectName,
            leanVersion: TOOLCHAIN_VERSIONS.lspecDefault,
            includeCache: true,
          }),
        });
        if (response.ok) {
          const data = (await response.json()) as Partial<LSpecCiTemplateResult>;
          if (typeof data.content === 'string') {
            setCiResult({
              fileName: data.fileName ?? '.github/workflows/lspec.yml',
              content: data.content,
              warnings: Array.isArray(data.warnings) ? data.warnings : [],
            });
            return;
          }
        }
      } catch {
        // Offline / jsdom fallback uses pure browser-safe workflow renderer below
      }
      setCiResult(
        renderLSpecWorkflowTemplate({
          leanVersion: TOOLCHAIN_VERSIONS.lspecDefault,
          includeCache: true,
          warnings: ['LSpec not found in lakefile.toml'],
        })
      );
    } catch (err: unknown) {
      logger.error('Failed to generate LSpec CI template', undefined, { error: getErrorMessage(err) });
    } finally {
      setIsGeneratingCi(false);
    }
  };

  const handleCopy = async () => {
    if (!ciResult) return;
    await navigator.clipboard.writeText(ciResult.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownload = () => {
    if (!ciResult) return;
    downloadLSpecWorkflow(ciResult.content);
  };

  const handleApply = () => {
    if (!ciResult || !onAddToProject) return;
    onAddToProject(ciResult.fileName, ciResult.content);
    setApplied(true);
    setTimeout(() => setApplied(false), 2500);
  };

  return (
    <div className="flex flex-col h-full bg-slate-900 border border-slate-800 rounded-lg overflow-hidden text-slate-100">
      <LSpecHeader
        isRunning={isRunning}
        isGeneratingCi={isGeneratingCi}
        onRunTests={handleRunTests}
        onGenerateCi={handleGenerateCi}
      />

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {testResult && <LSpecTestSummary testResult={testResult} />}
        {ciResult && (
          <LSpecCiPreview
            ciResult={ciResult}
            copied={copied}
            applied={applied}
            showApply={Boolean(onAddToProject)}
            onCopy={handleCopy}
            onDownload={handleDownload}
            onApply={handleApply}
          />
        )}
        {!testResult && !ciResult && (
          <div className="py-16 text-center text-xs text-slate-500">
            Click "Run LSpec Tests" to evaluate test declarations or "Generate LSpec CI" to export a GitHub Actions workflow.
          </div>
        )}
      </div>
    </div>
  );
}
