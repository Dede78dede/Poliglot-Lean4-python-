import React from 'react';
import { GitBranch, RefreshCw } from 'lucide-react';
import type { Project } from '../../../../shared/types/projects';
import type { StorageTarget } from '../../../types/storage';

export interface CommitFilesPreviewProps {
  readonly currentProject: Project | null;
}

export function CommitFilesPreview({ currentProject }: CommitFilesPreviewProps): React.JSX.Element {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs text-neutral-400">
        <span>Files to include ({currentProject?.files.length ?? 0} files)</span>
        <span className="font-mono text-[11px] text-purple-400">Atomic Multi-Blob Commit</span>
      </div>
      <div className="max-h-36 overflow-y-auto rounded-lg bg-neutral-950 border border-neutral-800 divide-y divide-neutral-900 p-1">
        {currentProject?.files.map((file) => (
          <div key={file.path} className="flex items-center justify-between px-2.5 py-1 text-xs">
            <span className="text-neutral-300 font-mono text-[11px]">{file.path}</span>
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-neutral-800 text-neutral-400 uppercase font-mono">
              {file.language}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export interface CommitActionBarProps {
  readonly target: StorageTarget;
  readonly isSyncing: boolean;
  readonly canPush: boolean;
  readonly onPull: (owner: string, repo: string, branch: string) => void | Promise<boolean>;
  readonly onPush: () => void;
}

export function CommitActionBar({
  target,
  isSyncing,
  canPush,
  onPull,
  onPush,
}: CommitActionBarProps): React.JSX.Element {
  return (
    <div className="flex items-center justify-between pt-3 border-t border-neutral-800">
      {target.type === 'github' ? (
        <button
          type="button"
          onClick={() => onPull(target.owner, target.repo, target.branch)}
          disabled={isSyncing}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs bg-neutral-800 hover:bg-neutral-700 text-neutral-300"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
          <span>Pull from Remote</span>
        </button>
      ) : (
        <div />
      )}

      <button
        type="button"
        onClick={onPush}
        disabled={isSyncing || !canPush}
        className="flex items-center gap-2 px-5 py-2 rounded-lg text-xs font-semibold bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-white transition-all shadow-lg shadow-purple-950/50"
      >
        {isSyncing ? (
          <>
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            <span>Pushing Tree & Blobs...</span>
          </>
        ) : (
          <>
            <GitBranch className="w-3.5 h-3.5" />
            <span>Commit & Push Atomically</span>
          </>
        )}
      </button>
    </div>
  );
}
