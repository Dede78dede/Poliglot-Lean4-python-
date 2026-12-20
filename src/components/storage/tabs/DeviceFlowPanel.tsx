import React, { useState } from 'react';
import {
  Check,
  Copy,
  RefreshCw,
  ArrowUpRight,
  Key,
} from 'lucide-react';
import type { GitHubDeviceCodeResponse } from '../../../types/storage';

export interface DeviceFlowPanelProps {
  readonly activeDeviceCode: GitHubDeviceCodeResponse | null;
  readonly isDeviceFlowPolling: boolean;
  readonly onStartDeviceFlow: (clientId?: string) => void;
  readonly onCancelDeviceFlow: () => void;
}

export function DeviceFlowPanel({
  activeDeviceCode,
  isDeviceFlowPolling,
  onStartDeviceFlow,
  onCancelDeviceFlow,
}: DeviceFlowPanelProps): React.JSX.Element {
  const [clientIdInput, setClientIdInput] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);

  const handleCopyUserCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      // Expected fallback when Clipboard API is unavailable in non-HTTPS contexts
    }
  };

  return (
    <div className="p-5 rounded-xl bg-neutral-900/70 border border-neutral-800 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 font-semibold text-white">
          <Key className="w-4 h-4 text-emerald-400" />
          <span>OAuth 2.0 Device Flow (Recommended)</span>
        </div>
        <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-950 border border-emerald-800 text-emerald-400">
          Zero Manual Secrets
        </span>
      </div>

      <p className="text-xs text-neutral-400">
        Sign in directly via GitHub without copying tokens. Polyglot Code Studio generates an 8-character code, which you confirm on GitHub.
      </p>

      {activeDeviceCode ? (
        <div className="space-y-4 p-4 rounded-lg bg-neutral-950 border border-neutral-700">
          <div className="text-center space-y-1">
            <div className="text-xs text-neutral-400">Your one-time GitHub device code:</div>
            <div className="text-2xl font-mono font-bold tracking-widest text-emerald-400 select-all">
              {activeDeviceCode.user_code}
            </div>
          </div>

          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => void handleCopyUserCode(activeDeviceCode.user_code)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs font-medium"
            >
              {copiedCode ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedCode ? 'Copied!' : 'Copy Code'}</span>
            </button>

            <a
              href={activeDeviceCode.verification_uri}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
            >
              <span>Open github.com/login/device</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </a>
          </div>

          <div className="flex items-center justify-center gap-2 text-xs text-neutral-400 pt-2 border-t border-neutral-800">
            <RefreshCw className="w-3.5 h-3.5 animate-spin text-blue-400" />
            <span>Waiting for your approval on GitHub...</span>
            <button
              type="button"
              onClick={onCancelDeviceFlow}
              className="ml-2 text-xs text-red-400 hover:underline"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex gap-2">
            <input
              type="text"
              placeholder="GitHub OAuth Client ID (optional, or uses server default)"
              value={clientIdInput}
              onChange={(e) => setClientIdInput(e.target.value)}
              className="flex-1 px-3 py-1.5 rounded-lg bg-neutral-950 border border-neutral-800 text-white text-xs placeholder:text-neutral-600 focus:outline-none focus:border-blue-500"
            />
            <button
              type="button"
              onClick={() => onStartDeviceFlow(clientIdInput.trim() || undefined)}
              disabled={isDeviceFlowPolling}
              className="flex items-center gap-2 px-4 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition-colors"
            >
              <span>Start Device Login</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
