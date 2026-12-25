import type { Project, ProjectFile } from '../../types/projects';
import type {
  StorageResult,
  SyncStatusResult,
  FileDiffSummary,
  GitHubCommitResult,
  GitHubCommitPayload,
} from '../../types/storage';
import { computeSha256 } from './hash-utils';
import { ZIP_EXPORT_EXCLUSIONS } from '../../../shared/archive/zip-validator';

export type GitHubRequester = <T>(
  endpoint: string,
  token: string,
  options?: RequestInit,
  maxRetries?: number,
) => Promise<StorageResult<T>>;

function decodeBlobContent(content: string, encoding: string): string {
  if (encoding !== 'base64') return content;
  const cleaned = content.replace(/\s/g, '');
  try {
    return decodeURIComponent(
      atob(cleaned)
        .split('')
        .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join(''),
    );
  } catch {
    return atob(cleaned);
  }
}

function inferProjectFileLanguage(filePath: string): ProjectFile['language'] {
  if (filePath.endsWith('.py')) return 'python';
  if (filePath.endsWith('.lean')) return 'lean4';
  if (filePath.endsWith('.md')) return 'markdown';
  if (filePath.endsWith('.json')) return 'json';
  if (filePath.endsWith('.toml')) return 'toml';
  return 'text';
}

export async function pullGitHubProject(
  request: GitHubRequester,
  owner: string,
  repo: string,
  branch: string,
  token: string,
): Promise<StorageResult<Project>> {
  const treeRes = await request<{
    sha: string;
    tree: Array<{ path: string; mode: string; type: string; sha: string; size?: number }>;
    truncated: boolean;
  }>(`/repos/${owner}/${repo}/git/trees/${branch}?recursive=1`, token);

  if (!treeRes.success) return treeRes;

  const filesToFetch = treeRes.data.tree.filter(
    (item) => item.type === 'blob' && !ZIP_EXPORT_EXCLUSIONS.some((exc) => item.path.includes(exc)),
  );

  const projectFiles: ProjectFile[] = [];
  let hasLean = false;
  let hasPy = false;

  const batchSize = 10;
  for (let i = 0; i < filesToFetch.length; i += batchSize) {
    const batch = filesToFetch.slice(i, i + batchSize);
    const fetchedBatch = await Promise.all(
      batch.map(async (item): Promise<ProjectFile | null> => {
        const blobRes = await request<{ content: string; encoding: string }>(
          `/repos/${owner}/${repo}/git/blobs/${item.sha}`,
          token,
        );
        if (!blobRes.success) return null;

        return {
          path: item.path,
          content: decodeBlobContent(blobRes.data.content, blobRes.data.encoding),
          language: inferProjectFileLanguage(item.path),
          isDirty: false,
        };
      }),
    );

    for (const f of fetchedBatch) {
      if (!f) continue;
      projectFiles.push(f);
      if (f.language === 'lean4' || f.path === 'lakefile.lean') hasLean = true;
      if (f.language === 'python') hasPy = true;
    }
  }

  return {
    success: true,
    data: {
      id: crypto.randomUUID(),
      name: repo,
      type: hasLean && hasPy ? 'mixed' : hasLean ? 'lean4' : 'python',
      files: projectFiles,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  };
}

export async function commitAndPushGitHub(
  request: GitHubRequester,
  owner: string,
  repo: string,
  branch: string,
  payload: GitHubCommitPayload,
  token: string,
): Promise<StorageResult<GitHubCommitResult>> {
  try {
    const refRes = await request<{ object: { sha: string } }>(
      `/repos/${owner}/${repo}/git/ref/heads/${branch}`,
      token,
    );

    let headCommitSha: string | null = null;
    let baseTreeSha: string | null = null;

    if (refRes.success) {
      headCommitSha = refRes.data.object.sha;
      const commitRes = await request<{ tree: { sha: string } }>(
        `/repos/${owner}/${repo}/git/commits/${headCommitSha}`,
        token,
      );
      if (commitRes.success) {
        baseTreeSha = commitRes.data.tree.sha;
      }
    }

    const eligibleFiles = payload.files.filter(
      (f) => !ZIP_EXPORT_EXCLUSIONS.some((exc) => f.path.includes(exc)),
    );

    const treeEntries = await Promise.all(
      eligibleFiles.map(async (file) => {
        const createBlobRes = await request<{ sha: string }>(
          `/repos/${owner}/${repo}/git/blobs`,
          token,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: file.content, encoding: 'utf-8' }),
          },
        );

        if (!createBlobRes.success) {
          throw new Error(`Failed to create blob for ${file.path}: ${createBlobRes.error.message}`);
        }

        return {
          path: file.path.replace(/\\/g, '/').replace(/^\/+/, ''),
          mode: '100644',
          type: 'blob' as const,
          sha: createBlobRes.data.sha,
        };
      }),
    );

    const treeBody: Record<string, unknown> = {
      tree: treeEntries,
      ...(baseTreeSha ? { base_tree: baseTreeSha } : {}),
    };

    const createTreeRes = await request<{ sha: string }>(
      `/repos/${owner}/${repo}/git/trees`,
      token,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(treeBody),
      },
    );
    if (!createTreeRes.success) return createTreeRes;

    const createCommitRes = await request<{ sha: string; html_url?: string }>(
      `/repos/${owner}/${repo}/git/commits`,
      token,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: payload.message || `Update ${eligibleFiles.length} files from Polyglot Code Studio`,
          tree: createTreeRes.data.sha,
          parents: headCommitSha ? [headCommitSha] : [],
        }),
      },
    );
    if (!createCommitRes.success) return createCommitRes;
    const newCommitSha = createCommitRes.data.sha;

    if (headCommitSha) {
      const updateRefRes = await request<{ object: { sha: string } }>(
        `/repos/${owner}/${repo}/git/refs/heads/${branch}`,
        token,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sha: newCommitSha, force: false }),
        },
      );
      if (!updateRefRes.success) return updateRefRes;
    } else {
      const createRefRes = await request<{ object: { sha: string } }>(
        `/repos/${owner}/${repo}/git/refs`,
        token,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: newCommitSha }),
        },
      );
      if (!createRefRes.success) return createRefRes;
    }

    return {
      success: true,
      data: {
        commitSha: newCommitSha,
        commitUrl: `https://github.com/${owner}/${repo}/commit/${newCommitSha}`,
        branch,
        filesCommitted: eligibleFiles.length,
      },
    };
  } catch (err: unknown) {
    return {
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : 'Error committing to GitHub',
      },
    };
  }
}

export async function checkGitHubSyncStatus(
  request: GitHubRequester,
  project: Project,
  owner: string,
  repo: string,
  branch: string,
  token: string,
  lastKnownRemoteSha?: string,
): Promise<SyncStatusResult> {
  const treeRes = await request<{
    sha: string;
    tree: Array<{ path: string; sha: string; type: string }>;
  }>(`/repos/${owner}/${repo}/git/trees/${branch}?recursive=1`, token);

  if (!treeRes.success) {
    return {
      status: 'error',
      diffs: [],
      message: `Could not verify remote repository branch ${branch}`,
    };
  }

  if (lastKnownRemoteSha && treeRes.data.sha !== lastKnownRemoteSha) {
    return {
      status: 'conflict',
      diffs: [],
      message: `Conflitto rilevato: il branch remoto "${branch}" è stato modificato (SHA remoto: ${treeRes.data.sha.slice(0, 7)}, atteso: ${lastKnownRemoteSha.slice(0, 7)}). Utilizzare sync-conflict-\${Date.now()}-\${randomUUID} per evitare sovrascritture.`,
    };
  }

  const remoteTreeMap = new Map<string, string>();
  for (const item of treeRes.data.tree) {
    if (item.type === 'blob') {
      remoteTreeMap.set(item.path, item.sha);
    }
  }

  const diffs: FileDiffSummary[] = [];
  let hasChanges = false;

  for (const file of project.files) {
    const localHash = await computeSha256(file.content);
    const remoteSha = remoteTreeMap.get(file.path);

    if (!remoteSha) {
      diffs.push({ path: file.path, status: 'added', localHash });
      hasChanges = true;
    } else {
      diffs.push({ path: file.path, status: 'unchanged', localHash, remoteHash: remoteSha });
    }
  }

  return {
    status: hasChanges ? 'uncommitted' : 'synced',
    diffs,
    message: hasChanges ? 'Changes pending push to GitHub' : 'In sync with GitHub remote',
  };
}
