import type { Project } from '../../types/projects';
import type {
  StorageResult,
  SyncStatusResult,
  GitHubDeviceCodeResponse,
  GitHubTokenResponse,
  GitHubCommitResult,
  GitHubCommitPayload,
} from '../../types/storage';
import { API_ENDPOINTS } from '../../../shared/config/api-endpoints';
import { authorizedFetch } from '../auth/api-client';
import { randomHex, randomInt } from '../../../shared/utils/csprng';
import {
  checkGitHubSyncStatus,
  commitAndPushGitHub,
  pullGitHubProject,
} from './github-git-ops';

const GITHUB_API_BASE = 'https://api.github.com';

export interface GitHubRepoSummary {
  readonly id: number;
  readonly name: string;
  readonly fullName: string;
  readonly defaultBranch: string;
  readonly isPrivate: boolean;
  readonly htmlUrl: string;
}

export interface GitHubUserProfile {
  readonly login: string;
  readonly name: string | null;
  readonly avatarUrl: string;
}

export class GitHubProvider {
  readonly id = 'github';
  readonly name = 'GitHub';

  /**
   * Initiates the OAuth 2.0 Device Authorization Flow (RFC 8628).
   * Proxied via backend to avoid browser CORS restrictions.
   */
  async initiateDeviceFlow(clientId?: string): Promise<StorageResult<GitHubDeviceCodeResponse>> {
    try {
      const res = await authorizedFetch(API_ENDPOINTS.auth.githubDeviceCode, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId }),
      });

      const data = await res.json();
      if (!res.ok) {
        return {
          success: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: data.message || data.detail || 'Failed to initiate GitHub Device Flow',
            details: data,
          },
        };
      }

      if (
        typeof data !== 'object' ||
        data === null ||
        typeof (data as Record<string, unknown>).device_code !== 'string' ||
        typeof (data as Record<string, unknown>).user_code !== 'string' ||
        typeof (data as Record<string, unknown>).verification_uri !== 'string' ||
        typeof (data as Record<string, unknown>).expires_in !== 'number'
      ) {
        throw new Error('Invalid GitHub device code response');
      }
      const d = data as Record<string, unknown>;
      const parsed: GitHubDeviceCodeResponse = {
        device_code: d.device_code as string,
        user_code: d.user_code as string,
        verification_uri: d.verification_uri as string,
        expires_in: d.expires_in as number,
        interval: typeof d.interval === 'number' ? d.interval : 5,
      };
      return { success: true, data: parsed };
    } catch (err: unknown) {
      return {
        success: false,
        error: {
          code: 'NETWORK_ERROR',
          message: err instanceof Error ? err.message : 'Network error starting device flow',
        },
      };
    }
  }

  /**
   * Polls the device authorization token endpoint.
   */
  async pollDeviceToken(
    deviceCode: string,
    clientId?: string,
  ): Promise<StorageResult<GitHubTokenResponse>> {
    try {
      const res = await authorizedFetch(API_ENDPOINTS.auth.githubDeviceToken, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceCode, clientId }),
      });

      const data = await res.json();
      if (typeof data !== 'object' || data === null) {
        throw new Error('Invalid GitHub token response');
      }
      const d = data as Record<string, unknown>;
      const parsed: GitHubTokenResponse = {
        ...(typeof d.access_token === 'string' ? { access_token: d.access_token } : {}),
        ...(typeof d.token_type === 'string' ? { token_type: d.token_type } : {}),
        ...(typeof d.scope === 'string' ? { scope: d.scope } : {}),
        ...(typeof d.error === 'string' ? { error: d.error } : {}),
        ...(typeof d.error_description === 'string' ? { error_description: d.error_description } : {}),
        ...(typeof d.error_uri === 'string' ? { error_uri: d.error_uri } : {}),
      };
      return { success: true, data: parsed };
    } catch (err: unknown) {
      return {
        success: false,
        error: {
          code: 'NETWORK_ERROR',
          message: err instanceof Error ? err.message : 'Error polling GitHub token',
        },
      };
    }
  }

  /**
   * Helper to perform authenticated GitHub REST requests with exponential backoff and jitter.
   */
  async request<T>(
    endpoint: string,
    token: string,
    options: RequestInit = {},
    maxRetries = 3,
  ): Promise<StorageResult<T>> {
    let attempt = 0;

    while (attempt <= maxRetries) {
      try {
        const url = endpoint.startsWith('http') ? endpoint : `${GITHUB_API_BASE}${endpoint}`;
        const res = await fetch(url, {
          ...options,
          headers: {
            Accept: 'application/vnd.github.v3+json',
            Authorization: `Bearer ${token}`,
            'X-GitHub-Api-Version': '2022-11-28',
            ...(options.headers || {}),
          },
        });

        const remaining = res.headers.get('x-ratelimit-remaining');
        const resetHeader = res.headers.get('x-ratelimit-reset');

        if (res.status === 429 || (res.status === 403 && remaining === '0')) {
          if (attempt < maxRetries) {
            attempt += 1;
            const jitterMs = randomInt(250);
            const backoffMs = Math.min(500 * Math.pow(2, attempt) + jitterMs, 5000);
            await new Promise((resolve) => setTimeout(resolve, backoffMs));
            continue;
          }

          return {
            success: false,
            error: {
              code: 'RATE_LIMITED',
              message: 'GitHub API rate limit exceeded after retries',
              details: { resetTime: resetHeader, attempts: attempt },
            },
          };
        }

        if (res.status === 401) {
          return {
            success: false,
            error: { code: 'UNAUTHORIZED', message: 'GitHub token is invalid or expired' },
          };
        }

        if (res.status === 403) {
          return {
            success: false,
            error: {
              code: 'RATE_LIMITED',
              message: 'GitHub API rate limit exceeded or insufficient permissions',
              details: { resetTime: resetHeader },
            },
          };
        }

        if (res.status === 404) {
          return {
            success: false,
            error: { code: 'NOT_FOUND', message: 'Requested repository or resource was not found' },
          };
        }

        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          return {
            success: false,
            error: {
              code: 'INTERNAL_ERROR',
              message: errJson.message || `GitHub API error: HTTP ${res.status}`,
              details: errJson,
            },
          };
        }

        const data = (await res.json()) as T;
        return { success: true, data };
      } catch (err: unknown) {
        if (attempt < maxRetries) {
          attempt += 1;
          const jitterMs = randomInt(200);
          await new Promise((resolve) => setTimeout(resolve, 300 * Math.pow(2, attempt) + jitterMs));
          continue;
        }

        return {
          success: false,
          error: {
            code: 'NETWORK_ERROR',
            message: err instanceof Error ? err.message : 'Network error reaching GitHub API',
          },
        };
      }
    }

    return {
      success: false,
      error: { code: 'RATE_LIMITED', message: 'Max retries exceeded' },
    };
  }

  /**
   * Validates access token and returns authenticated user profile.
   */
  async getUserProfile(token: string): Promise<StorageResult<GitHubUserProfile>> {
    const res = await this.request<{ login: string; name: string | null; avatar_url: string }>(
      '/user',
      token,
    );
    if (!res.success) return res;
    return {
      success: true,
      data: {
        login: res.data.login,
        name: res.data.name,
        avatarUrl: res.data.avatar_url,
      },
    };
  }

  /**
   * Lists repositories accessible to the authenticated user.
   */
  async listRepositories(token: string): Promise<StorageResult<readonly GitHubRepoSummary[]>> {
    const res = await this.request<
      Array<{
        id: number;
        name: string;
        full_name: string;
        default_branch: string;
        private: boolean;
        html_url: string;
      }>
    >('/user/repos?sort=updated&per_page=100', token);

    if (!res.success) return res;

    return {
      success: true,
      data: res.data.map((r) => ({
        id: r.id,
        name: r.name,
        fullName: r.full_name,
        defaultBranch: r.default_branch || 'main',
        isPrivate: r.private,
        htmlUrl: r.html_url,
      })),
    };
  }

  /**
   * Creates a new GitHub repository for the authenticated user.
   */
  async createRepository(
    name: string,
    isPrivate: boolean,
    token: string,
  ): Promise<StorageResult<GitHubRepoSummary>> {
    const res = await this.request<{
      id: number;
      name: string;
      full_name: string;
      default_branch: string;
      private: boolean;
      html_url: string;
    }>('/user/repos', token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, private: isPrivate, auto_init: true }),
    });

    if (!res.success) return res;
    return {
      success: true,
      data: {
        id: res.data.id,
        name: res.data.name,
        fullName: res.data.full_name,
        defaultBranch: res.data.default_branch || 'main',
        isPrivate: res.data.private,
        htmlUrl: res.data.html_url,
      },
    };
  }

  /**
   * Lists branch names for a repository.
   */
  async listBranches(
    owner: string,
    repo: string,
    token: string,
  ): Promise<StorageResult<readonly string[]>> {
    const res = await this.request<Array<{ name: string }>>(
      `/repos/${owner}/${repo}/branches?per_page=100`,
      token,
    );
    if (!res.success) return res;
    return { success: true, data: res.data.map((b) => b.name) };
  }

  async pullProject(
    owner: string,
    repo: string,
    branch: string,
    token: string,
  ): Promise<StorageResult<Project>> {
    return pullGitHubProject(this.request.bind(this), owner, repo, branch, token);
  }

  async commitAndPush(
    owner: string,
    repo: string,
    branch: string,
    payload: GitHubCommitPayload,
    token: string,
  ): Promise<StorageResult<GitHubCommitResult>> {
    return commitAndPushGitHub(this.request.bind(this), owner, repo, branch, payload, token);
  }

  async createConflictBranch(
    owner: string,
    repo: string,
    _baseBranch: string,
    payload: GitHubCommitPayload,
    token: string,
  ): Promise<StorageResult<GitHubCommitResult>> {
    const timestamp = Date.now();
    const randomUUID =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : randomHex(8);
    const safeBranchName = `sync-conflict-${timestamp}-${randomUUID}`;
    return this.commitAndPush(owner, repo, safeBranchName, payload, token);
  }

  async checkSyncStatus(
    project: Project,
    owner: string,
    repo: string,
    branch: string,
    token: string,
    lastKnownRemoteSha?: string,
  ): Promise<SyncStatusResult> {
    return checkGitHubSyncStatus(
      this.request.bind(this),
      project,
      owner,
      repo,
      branch,
      token,
      lastKnownRemoteSha,
    );
  }
}

export const githubProvider = new GitHubProvider();
