/**
 * Closed Registry of Application REST API Endpoints (SSOT)
 *
 * Eliminates ad-hoc URL string scattering across frontend services and panels.
 */

export const API_ENDPOINTS = Object.freeze({
  auth: {
    status: '/api/v1/auth/status',
    bootstrap: '/api/v1/auth/bootstrap',
    login: '/api/v1/auth/login',
    logout: '/api/v1/auth/logout',
    me: '/api/v1/auth/me',
    switchRole: '/api/v1/auth/switch-role',
    users: '/api/v1/auth/users',
    userById: (userId: string) => `/api/v1/auth/users/${encodeURIComponent(userId)}`,
    userRole: (userId: string) => `/api/v1/auth/users/${encodeURIComponent(userId)}/role`,
    tokens: '/api/v1/auth/tokens',
    tokenRotate: (tokenId: string) => `/api/v1/auth/tokens/${encodeURIComponent(tokenId)}/rotate`,
    tokenRevoke: (tokenId: string) => `/api/v1/auth/tokens/${encodeURIComponent(tokenId)}/revoke`,
    streamTicket: '/api/v1/auth/stream-ticket',
    githubDeviceCode: '/api/v1/auth/github/device/code',
    githubDeviceToken: '/api/v1/auth/github/device/token',
  },
  settings: {
    root: '/api/v1/settings',
    recover: '/api/v1/settings/recover',
  },
  workspaces: {
    list: '/api/v1/workspaces',
    byId: (id: string) => `/api/v1/workspaces/${encodeURIComponent(id)}`,
    claim: (workspaceId: string) => `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/blueprint/claim`,
    release: (workspaceId: string) => `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/blueprint/release`,
    verify: (workspaceId: string) => `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/blueprint/verify`,
  },
  proof: {
    duper: '/api/v1/proof/duper',
    disprove: '/api/v1/proof/disprove',
    extractStates: '/api/v1/proof/extract-states',
    simplify: '/api/v1/proof/simplify',
    blueprintSync: '/api/v1/proof/blueprint/sync',
    probe: '/api/v1/proof/probe',
    proposalLoop: '/api/v1/proof/proposal-loop',
  },
  interact: {
    leanStep: '/api/v1/interact/lean-step',
  },
  chat: {
    completions: '/api/v1/chat/completions',
  },
  discovery: {
    search: (query: string, ecosystem: string) =>
      `/api/v1/discovery/search?q=${encodeURIComponent(query)}&ecosystem=${encodeURIComponent(ecosystem)}`,
  },
  autocorrect: {
    deterministic: '/api/v1/autocorrect/deterministic',
    pythonFeedback: '/api/v1/autocorrect/python-feedback',
    feedbackLoop: '/api/v1/autocorrect/feedback-loop',
    pythonSpecialized: '/api/v1/autocorrect/python-specialized',
    specialized: '/api/v1/autocorrect/specialized',
    cloud: '/api/v1/autocorrect/cloud',
    certifiedCas: '/api/v1/autocorrect/certified-cas',
    casFactor: '/api/v1/autocorrect/cas/factor',
    casCoefficients: '/api/v1/autocorrect/cas/coefficients',
  },
  femev: {
    paperproof: (id: string) => `/api/v1/femev/${encodeURIComponent(id)}/paperproof`,
    verifyNumeric: '/api/v1/femev/verify-numeric',
  },
  contracts: {
    parityCheck: '/api/v1/contracts/parity-check',
    bridge: (bridgeName: string, action: string) =>
      `/api/v1/contracts/bridge/${encodeURIComponent(bridgeName)}/${encodeURIComponent(action)}`,
  },
  translation: {
    lp2: '/api/v1/translation/lp2',
    fidelityCheck: '/api/v1/translation/fidelity-check',
  },
  notebook: {
    session: '/api/v1/notebook/sessions',
    sessions: '/api/v1/notebook/sessions',
  },
  projects: {
    lspecCiTemplate: (projectId: string) =>
      `/api/v1/projects/${encodeURIComponent(projectId)}/lspec-ci-template`,
    leanUpload: '/api/v1/projects/lean/upload',
    leanSessionPin: (projectId: string) =>
      `/api/v1/projects/lean/session/${encodeURIComponent(projectId)}/pin`,
  },
  lean: {
    execute: '/api/v1/lean/execute',
    consensus: '/api/v1/lean/consensus',
  },
  debug: {
    logs: '/api/v1/debug/logs',
    stream: '/api/v1/debug/stream',
    clear: '/api/v1/debug/logs',
    download: (format: 'json' | 'ndjson' | 'txt') => `/api/v1/debug/logs?format=${format}`,
  },
  config: {
    secretsStatus: '/api/v1/config/secrets-status',
  },
  health: {
    live: '/healthz',
    ready: '/readyz',
  },
} as const);

export type ApiEndpointGroup = keyof typeof API_ENDPOINTS;
