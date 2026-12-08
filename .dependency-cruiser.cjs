/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'Circular dependencies are strictly forbidden across the codebase.',
      from: {},
      to: {
        circular: true,
      },
    },
    {
      name: 'domain-to-presentation',
      severity: 'error',
      comment: 'Core domain services and types must not import presentation components.',
      from: {
        path: '^(src/types|shared/types|src/services/verification|server/src/services/verification)',
      },
      to: {
        path: '^(src/components|src/shared/ui)',
      },
    },
    {
      name: 'domain-to-infrastructure',
      severity: 'error',
      comment: 'Pure verification domain modules must not import heavy infrastructure/server libraries directly.',
      from: {
        path: '^(src/types|shared/types|src/services/verification/verification-formula)',
      },
      to: {
        path: '(express|axios|pg|mongodb)',
      },
    },
    {
      name: 'epistemic-authority-isolation',
      severity: 'error',
      comment: 'Only hybrid-adjudicator and proof-outcome types may reference verification seals.',
      from: {
        pathNot: '^(server/src/services/verification/hybrid-adjudicator|shared/types/proof-outcome|src/contracts|tests/)',
      },
      to: {
        path: 'shared/types/proof-outcome\\.ts$',
      },
    },
    {
      name: 'client-no-server-runtime',
      severity: 'error',
      comment: 'Client browser modules in src/ must never import Node-only server runtime modules or Express/fs APIs.',
      from: {
        path: '^src/',
      },
      to: {
        path: '^(express|ws|node:fs|node:path|node:http|node:child_process|server/src/middleware|server/src/routes|server/src/app|server/src/services/auth|server/src/services/workspace|server/src/services/collaboration/hocuspocus-server|server/src/services/lean-tooling/lspec-ci-template-generator)',
      },
    },
    {
      name: 'shared-is-pure',
      severity: 'error',
      comment: 'Isomorphic shared/ layer must stay pure without src/, server/, tools/, Express, or React imports.',
      from: {
        path: '^shared/',
      },
      to: {
        path: '^(src|server/src|tools|express|ws|react|react-dom)',
      },
    },
    {
      name: 'server-no-ui',
      severity: 'error',
      comment: 'Backend server modules must never import React UI components, hooks, or contexts.',
      from: {
        path: '^server/',
      },
      to: {
        path: '^(src/components|src/hooks|src/context|react|react-dom)',
      },
    },
    {
      name: 'no-tools-in-production',
      severity: 'error',
      comment: 'Production and runtime code (src/, server/src/, shared/) must never import developer tooling from tools/.',
      from: {
        path: '^(src|server/src|shared)',
      },
      to: {
        path: '^tools',
      },
    },
  ],
  options: {
    doNotFollow: {
      path: 'node_modules',
    },
    tsPreCompilationDeps: true,
    tsConfig: {
      fileName: 'tsconfig.json',
    },
  },
};
