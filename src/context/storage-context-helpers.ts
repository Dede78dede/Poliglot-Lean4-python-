import type {
  StorageTarget,
  SyncStatus,
  FileDiffSummary,
  GitHubDeviceCodeResponse,
} from '../types/storage';
import type { Project } from '../types/projects';
import { localFsProvider } from '../services/storage/local-fs-provider';
import {
  githubProvider,
  type GitHubUserProfile,
  type GitHubRepoSummary,
} from '../services/storage/github-provider';
import { tokenVault } from '../services/storage/webcrypto-keystore';

export interface SyncStatusResolution {
  readonly status: SyncStatus;
  readonly diffs?: readonly FileDiffSummary[];
  readonly message: string | null;
}

export function buildGitHubStorageTarget(owner: string, repo: string, branch: string): StorageTarget {
  return {
    type: 'github',
    owner,
    repo,
    branch,
    repoUrl: `https://github.com/${owner}/${repo}/tree/${branch}`,
  };
}

export async function fetchGitHubProfileAndRepos(token: string): Promise<{
  readonly user: GitHubUserProfile | null;
  readonly repos?: readonly GitHubRepoSummary[];
}> {
  const userRes = await githubProvider.getUserProfile(token);
  if (!userRes.success) {
    return { user: null };
  }
  const reposRes = await githubProvider.listRepositories(token);
  return {
    user: userRes.data,
    repos: reposRes.success ? reposRes.data : undefined,
  };
}

export async function resolveProjectSyncStatus(
  currentProject: Project | null,
  target: StorageTarget
): Promise<SyncStatusResolution> {
  if (!currentProject) {
    return { status: 'synced', diffs: [], message: null };
  }
  if (target.type === 'local') {
    const res = await localFsProvider.checkSyncStatus(currentProject);
    return { status: res.status, diffs: res.diffs, message: res.message || null };
  }
  if (target.type === 'github') {
    const token = tokenVault.getActiveToken();
    if (!token) {
      return { status: 'disconnected', message: 'GitHub token not available in vault' };
    }
    const res = await githubProvider.checkSyncStatus(
      currentProject,
      target.owner,
      target.repo,
      target.branch,
      token
    );
    return { status: res.status, diffs: res.diffs, message: res.message || null };
  }
  return {
    status: 'synced',
    diffs: [],
    message: 'Saved locally in browser database',
  };
}

export type DeviceFlowPollOutcome =
  | { readonly kind: 'pending' }
  | { readonly kind: 'expired' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'authenticated'; readonly token: string };

export async function pollGitHubDeviceTokenOnce(
  deviceData: GitHubDeviceCodeResponse,
  expiresAt: number,
  clientId?: string
): Promise<DeviceFlowPollOutcome> {
  if (Date.now() > expiresAt) {
    return { kind: 'expired' };
  }
  const pollRes = await githubProvider.pollDeviceToken(deviceData.device_code, clientId);
  if (!pollRes.success) {
    return { kind: 'pending' };
  }
  if (pollRes.data.access_token) {
    return { kind: 'authenticated', token: pollRes.data.access_token };
  }
  const err = pollRes.data.error;
  if (!err || err === 'authorization_pending' || err === 'slow_down') {
    return { kind: 'pending' };
  }
  return {
    kind: 'error',
    message: pollRes.data.error_description || 'GitHub authorization failed',
  };
}
