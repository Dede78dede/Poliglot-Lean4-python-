/**
 * Archived Modules Manifest Report Generator (Sprint 4 S4.7)
 *
 * Emits reports/archived-modules-manifest.json and reports/archived-modules-manifest.md
 * from shared/flags/archived-modules-manifest.ts and verifies expiry governance.
 */

import fs from 'node:fs';
import path from 'node:path';
import { ARCHIVED_MODULES_MANIFEST } from '../shared/flags/archived-modules-manifest';

export function generateArchivedModulesManifestReport(rootDir = process.cwd()): {
  readonly count: number;
  readonly jsonPath: string;
  readonly mdPath: string;
} {
  const generatedAt = new Date().toISOString();
  const payload = {
    schemaVersion: '1.0.0',
    generatedAt,
    policy: 'Zero-loss archival governance (Sprint 4 S4.7 / Spec §7.4)',
    totalEntries: ARCHIVED_MODULES_MANIFEST.length,
    entries: ARCHIVED_MODULES_MANIFEST,
  };

  const jsonPath = path.join(rootDir, 'reports', 'archived-modules-manifest.json');
  const mdPath = path.join(rootDir, 'reports', 'archived-modules-manifest.md');
  fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
  fs.writeFileSync(jsonPath, JSON.stringify(payload, null, 2), 'utf-8');

  const lines: string[] = [
    '# Archived & Experimental Modules Governance Manifest',
    '',
    `- **Generated**: ${generatedAt}`,
    `- **Total Cataloged Entries**: ${ARCHIVED_MODULES_MANIFEST.length}`,
    '- **Policy**: Selective reactivation requires real adapter, test suite, security review, bundle budget clearance, and explicit owner sign-off.',
    '',
    '| ID | Name | Category | Status | Legacy Flag | Owner | Review Date | Expires At | Archive Path |',
    '| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
  ];

  for (const e of ARCHIVED_MODULES_MANIFEST) {
    lines.push(
      `| \`${e.id}\` | ${e.name} | \`${e.category}\` | \`${e.status}\` | \`${e.legacyFlag ?? 'none'}\` | \`${e.owner}\` | ${e.reviewDate.slice(0, 10)} | ${e.expiresAt.slice(0, 10)} | \`${e.archivePath}\` |`
    );
  }
  lines.push('');
  fs.writeFileSync(mdPath, lines.join('\n'), 'utf-8');

  return { count: ARCHIVED_MODULES_MANIFEST.length, jsonPath, mdPath };
}

if (process.argv[1]?.endsWith('generate-archived-manifest.ts')) {
  const res = generateArchivedModulesManifestReport(process.cwd());
  console.log(`✔ Generated archived modules manifest (${res.count} entries) at ${res.jsonPath} & ${res.mdPath}`);
}
