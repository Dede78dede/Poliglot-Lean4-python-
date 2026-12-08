import React from 'react';

export function ViewFallback(): React.JSX.Element {
  return (
    <div
      className="h-full w-full flex items-center justify-center p-8 text-slate-500 animate-pulse"
      role="status"
      aria-label="Loading view"
    >
      <div className="flex flex-col items-center gap-2">
        <div className="w-6 h-6 rounded-full border-2 border-slate-700 border-t-blue-500 animate-spin" />
        <span className="text-xs font-mono">Loading module...</span>
      </div>
    </div>
  );
}
