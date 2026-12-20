import React, { useState } from 'react';
import { Check, AlertCircle, Shield } from 'lucide-react';
import { CommitActionBar, CommitFilesPreview } from './CommitSubParts';
import type { GitHubCommitResult, StorageTarget } from '../../../types/storage';
import type {
  GitHubRepoSummary,
  GitHubUserProfile,
} from '../../../services/storage/github-provider';
import type { Project } from '../../../../shared/types/projects';

export interface GitHubCommitTabProps {
  readonly target: StorageTarget;
  readonly githubUser: GitHubUserProfile | null;
  readonly githubRepos: readonly GitHubRepoSummary[];
  readonly currentProject: Project | null;
  readonly isSyncing: boolean;
  readonly syncMessage: string | null;
  readonly onGoToAuth: () => void;
  readonly onSetGitHubRepoTarget: (owner: string, repo: string, branch: string) => Promise<void>;
  readonly onPushToGitHub: (message: string) => Promise<GitHubCommitResult | null>;
  readonly onPullFromGitHub: (owner: string, repo: string, branch: string) => void | Promise<boolean>;
}

export function GitHubCommitTab({
  target,
  githubUser,
  githubRepos,
  currentProject,
  isSyncing,
  syncMessage,
  onGoToAuth,
  onSetGitHubRepoTarget,
  onPushToGitHub,
  onPullFromGitHub,
}: GitHubCommitTabProps): React.JSX.Element {
  const [commitMessage, setCommitMessage] = useState('Update project files');
  const [selectedRepoFullName, setSelectedRepoFullName] = useState(
    target.type === 'github' ? `${target.owner}/${target.repo}` : '',
  );
  const [branchInput, setBranchInput] = useState(target.type === 'github' ? target.branch : 'main');
  const [commitSuccessNotice, setCommitSuccessNotice] = useState<string | null>(null);
  const [commitErrorNotice, setCommitErrorNotice] = useState<string | null>(null);

  if (!githubUser) {
    return (
      <div className="p-6 text-center space-y-3 bg-neutral-900/50 rounded-xl border border-neutral-800">
        <Shield className="w-8 h-8 text-neutral-500 mx-auto" />
        <div className="text-white font-medium">GitHub Authentication Required</div>
        <p className="text-xs text-neutral-400 max-w-sm mx-auto">
          Please sign in on the "GitHub Auth & Vault" tab to select a repository and push atomic commits.
        </p>
        <button
          type="button"
          onClick={onGoToAuth}
          className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white"
        >
          Go to Authentication
        </button>
      </div>
    );
  }

  const handleSelectRepo = async (fullName: string) => {
    setSelectedRepoFullName(fullName);
    const [owner, repo] = fullName.split('/');
    if (owner && repo) {
      const found = githubRepos.find((r) => r.fullName === fullName);
      const branch = found?.defaultBranch || 'main';
      setBranchInput(branch);
      await onSetGitHubRepoTarget(owner, repo, branch);
    }
  };

  const handlePushCommit = async () => {
    setCommitErrorNotice(null);
    setCommitSuccessNotice(null);
    const res = await onPushToGitHub(commitMessage);
    if (res) {
      setCommitSuccessNotice(
        `Successfully pushed commit ${res.commitSha.slice(0, 7)} with ${res.filesCommitted} files!`,
      );
    } else {
      setCommitErrorNotice(syncMessage || 'Commit failed. Check branch permissions.');
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1">
          <label htmlFor="storage-repo-select" className="text-xs font-medium text-neutral-400">
            Target Repository
          </label>
          <select
            id="storage-repo-select"
            value={selectedRepoFullName}
            onChange={(e) => void handleSelectRepo(e.target.value)}
            className="w-full px-3 py-2 rounded-lg bg-neutral-950 border border-neutral-700 text-white text-xs"
          >
            <option value="">Select a repository...</option>
            {githubRepos.map((r) => (
              <option key={r.id} value={r.fullName}>
                {r.fullName} {r.isPrivate ? '(Private)' : ''}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="storage-branch-input" className="text-xs font-medium text-neutral-400">
            Branch
          </label>
          <input
            id="storage-branch-input"
            type="text"
            value={branchInput}
            onChange={(e) => {
              setBranchInput(e.target.value);
              if (target.type === 'github') {
                void onSetGitHubRepoTarget(target.owner, target.repo, e.target.value);
              }
            }}
            placeholder="main"
            className="w-full px-3 py-2 rounded-lg bg-neutral-950 border border-neutral-700 text-white text-xs font-mono"
          />
        </div>
      </div>

      <div className="space-y-1">
        <label htmlFor="storage-commit-message" className="text-xs font-medium text-neutral-400">
          Commit Message
        </label>
        <input
          id="storage-commit-message"
          type="text"
          value={commitMessage}
          onChange={(e) => setCommitMessage(e.target.value)}
          placeholder="e.g. Add Lean proof obligations & verification tests"
          className="w-full px-3 py-2 rounded-lg bg-neutral-950 border border-neutral-700 text-white text-xs"
        />
      </div>

      <CommitFilesPreview currentProject={currentProject} />

      {commitSuccessNotice && (
        <div className="flex items-center gap-2 p-3 rounded-lg bg-emerald-950/60 border border-emerald-800 text-emerald-300 text-xs">
          <Check className="w-4 h-4 shrink-0" />
          <span>{commitSuccessNotice}</span>
        </div>
      )}

      {commitErrorNotice && (
        <div className="flex items-center gap-2 p-3 rounded-lg bg-red-950/60 border border-red-800 text-red-300 text-xs">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{commitErrorNotice}</span>
        </div>
      )}

      <CommitActionBar
        target={target}
        isSyncing={isSyncing}
        canPush={Boolean(selectedRepoFullName && commitMessage.trim())}
        onPull={onPullFromGitHub}
        onPush={() => void handlePushCommit()}
      />
    </div>
  );
}
