/**
 * LSpec GitHub Action CI Template Generator (Server Filesystem Implementation)
 *
 * Reads lean-toolchain / lakefile.toml / lakefile.lean from disk on the backend
 * and delegates pure YAML workflow rendering to shared/lean-tooling/lspec-ci-template.ts.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  renderLSpecWorkflowTemplate,
  validateYamlSyntax,
  type LSpecCiTemplateOptions,
  type LSpecCiTemplateResult,
} from '../../../../shared/lean-tooling/lspec-ci-template';
import { BridgeError } from '../../../../src/services/errors/bridge-error';
import { createLogger, StructuredLogger } from '../../../../src/services/logging/logger';

export {
  validateYamlSyntax,
  type LSpecCiTemplateOptions,
  type LSpecCiTemplateResult,
};

export class LSpecCiTemplateGenerator {
  private readonly logger = createLogger('LSpecCiTemplateGenerator');

  public async generateTemplate(
    projectPath: string,
    options: LSpecCiTemplateOptions
  ): Promise<LSpecCiTemplateResult> {
    const correlationId = options.correlationId ?? StructuredLogger.generateCorrelationId();
    this.logger.info(`Generating LSpec CI template for project ${options.projectName}`, correlationId);

    const warnings: string[] = [];

    let resolvedLeanVersion = options.leanVersion;
    if (!resolvedLeanVersion) {
      const toolchainPath = path.join(projectPath, 'lean-toolchain');
      if (fs.existsSync(toolchainPath)) {
        try {
          const raw = fs.readFileSync(toolchainPath, 'utf8').trim();
          resolvedLeanVersion = raw.replace(/^leanprover\/lean4:/, '');
        } catch {
          // Ignore and continue check below
        }
      }
    }

    if (!resolvedLeanVersion) {
      this.logger.error('No lean-toolchain file found and leanVersion not specified', correlationId);
      throw new BridgeError('LSPEC_CI_TEMPLATE_FAILED', correlationId, {
        projectPath,
        reason: 'Missing lean-toolchain: could not resolve Lean version for GitHub Action.',
      });
    }

    const lakefileTomlPath = path.join(projectPath, 'lakefile.toml');
    const lakefileLeanPath = path.join(projectPath, 'lakefile.lean');
    let hasLSpecDep = false;

    if (fs.existsSync(lakefileTomlPath)) {
      try {
        const tomlContent = fs.readFileSync(lakefileTomlPath, 'utf8');
        hasLSpecDep = tomlContent.toLowerCase().includes('lspec');
      } catch {
        // ignore
      }
    } else if (fs.existsSync(lakefileLeanPath)) {
      try {
        const leanContent = fs.readFileSync(lakefileLeanPath, 'utf8');
        hasLSpecDep = leanContent.toLowerCase().includes('lspec');
      } catch {
        // ignore
      }
    }

    if (!hasLSpecDep) {
      warnings.push('LSpec not found in lakefile.toml');
      this.logger.warn('LSpec dependency not declared in project lakefile', correlationId);
    }

    try {
      return renderLSpecWorkflowTemplate({
        leanVersion: resolvedLeanVersion,
        branch: options.branch,
        includeCache: options.includeCache,
        warnings,
      });
    } catch (err) {
      throw new BridgeError('LSPEC_CI_TEMPLATE_FAILED', correlationId, {
        reason: `Generated YAML validation failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }
}

export const lspecCiTemplateGenerator = new LSpecCiTemplateGenerator();
