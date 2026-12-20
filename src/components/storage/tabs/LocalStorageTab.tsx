import React from 'react';
import { Folder, AlertCircle, RefreshCw } from 'lucide-react';
import type { StorageTarget, SyncStatus } from '../../../types/storage';

export interface LocalStorageTabProps {
  readonly target: StorageTarget;
  readonly syncStatus: SyncStatus;
  readonly isSyncing: boolean;
  readonly lastSyncedAt: string | null;
  readonly hasFSSupport: boolean;
  readonly onSelectLocalFolder: () => void | Promise<boolean>;
  readonly onDisconnectLocalFolder: () => void;
  readonly onSyncCurrentProject: () => void | Promise<boolean>;
}

export function LocalStorageTab({
  target,
  syncStatus,
  isSyncing,
  lastSyncedAt,
  hasFSSupport,
  onSelectLocalFolder,
  onDisconnectLocalFolder,
  onSyncCurrentProject,
}: LocalStorageTabProps): React.JSX.Element {
  return (
    <div className="space-y-5">
      <div className="p-4 rounded-xl bg-neutral-900/60 border border-neutral-800 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Folder className="w-6 h-6 text-emerald-400" />
            <div>
              <div className="font-medium text-white">
                {target.type === 'local' ? `Connected: ${target.folderName}` : 'No Local Folder Attached'}
              </div>
              <div className="text-xs text-neutral-400">
                {target.type === 'local'
                  ? 'Changes are mirrored directly to your hard drive.'
                  : 'Select a directory on your machine to save and load files natively.'}
              </div>
            </div>
          </div>

          {target.type === 'local' ? (
            <button
              type="button"
              onClick={onDisconnectLocalFolder}
              className="px-3 py-1.5 rounded-lg text-xs bg-red-950/60 border border-red-800 text-red-300 hover:bg-red-900 transition-colors"
            >
              Disconnect
            </button>
          ) : (
            <button
              type="button"
              onClick={onSelectLocalFolder}
              disabled={isSyncing}
              className="flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition-colors shadow-lg shadow-emerald-950/50"
            >
              <Folder className="w-4 h-4" />
              <span>Attach Local Folder</span>
            </button>
          )}
        </div>

        {!hasFSSupport && (
          <div className="flex items-start gap-2 p-3 rounded-lg bg-amber-950/40 border border-amber-800/80 text-amber-300 text-xs">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <strong>Browser Notice:</strong> The File System Access API is not enabled in this browser.
              You can continue using instant ZIP Import & Export without restrictions.
            </div>
          </div>
        )}
      </div>

      {target.type === 'local' && (
        <div className="space-y-3 p-4 rounded-xl bg-neutral-900/40 border border-neutral-800">
          <div className="flex items-center justify-between text-xs text-neutral-400">
            <span>Target Folder: <strong className="text-white font-mono">{target.folderName}</strong></span>
            <span>Status: <strong className="text-emerald-400 uppercase font-mono">{syncStatus}</strong></span>
          </div>

          <div className="flex items-center justify-between pt-2">
            <div className="text-xs text-neutral-400">
              {lastSyncedAt ? `Last saved at ${lastSyncedAt}` : 'Not yet saved'}
            </div>
            <button
              type="button"
              onClick={onSyncCurrentProject}
              disabled={isSyncing}
              className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
              <span>Save Now to Disk</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
