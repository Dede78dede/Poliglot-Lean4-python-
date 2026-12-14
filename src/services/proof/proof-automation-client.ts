import type {
  ProofAutomationRequest,
  ProofAutomationResult,
  AxleDisproveResult,
  AxleExtractStatesResult,
  AxleSimplifyResult,
  BlueprintSyncRequest,
  BlueprintSyncResult,
} from '../../../shared/types/proof-automation';
import { API_ENDPOINTS } from '../../../shared/config/api-endpoints';
import { CodedError } from '../../../shared/errors/error-utils';
import { authorizedFetch } from '../auth/api-client';

export class ProofAutomationClient {
  private readonly baseUrl: string;

  constructor(baseUrl = '') {
    this.baseUrl = baseUrl;
  }

  /**
   * Triggers the multi-tier Auto-Prove fallback chain (Duper → aesop → Pantograph)
   */
  public async autoProve(request: ProofAutomationRequest): Promise<ProofAutomationResult> {
    const res = await authorizedFetch(`${this.baseUrl}${API_ENDPOINTS.proof.duper}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      if (res.status === 503 && errData.error === 'DUPER_DISABLED') {
        // Fallback or explain feature flag
        return {
          proved: false,
          durationMs: 0,
          kernelVerified: false,
          stepsEvaluated: 1,
          chainLog: [
            {
              tier: 'duper',
              status: 'skipped',
              durationMs: 0,
              reason: 'Duper disabled by feature flag ENABLE_DUPER=false. Set ENABLE_DUPER=true to enable.',
            },
          ],
          error: 'DUPER_DISABLED: Set ENABLE_DUPER=true in .env or server config to activate superposition prover.',
        };
      }
      throw new Error(errData.message || `Proof automation failed with status ${res.status}`);
    }

    return (await res.json()) as ProofAutomationResult;
  }

  /**
   * AXLE Cloud Metaprogramming: Disprove a statement or conjecture
   */
  public async disprove(statement: string, consentGiven: boolean): Promise<AxleDisproveResult> {
    const res = await authorizedFetch(`${this.baseUrl}${API_ENDPOINTS.proof.disprove}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ statement, consentGiven }),
    });

    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      throw new CodedError(errData.message || `AXLE disprove failed: ${res.status}`, {
        ...(errData.error !== undefined ? { code: errData.error } : {}),
        status: res.status,
      });
    }

    return (await res.json()) as AxleDisproveResult;
  }

  /**
   * AXLE Cloud Metaprogramming: Extract intermediate proof states per line
   */
  public async extractProofStates(code: string, consentGiven: boolean): Promise<AxleExtractStatesResult> {
    const res = await authorizedFetch(`${this.baseUrl}${API_ENDPOINTS.proof.extractStates}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, consentGiven }),
    });

    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      throw new CodedError(errData.message || `AXLE extract states failed: ${res.status}`, {
        ...(errData.error !== undefined ? { code: errData.error } : {}),
        status: res.status,
      });
    }

    return (await res.json()) as AxleExtractStatesResult;
  }

  /**
   * AXLE Cloud Metaprogramming: Simplify proof and remove redundant tactics
   */
  public async simplifyProof(code: string, consentGiven: boolean): Promise<AxleSimplifyResult> {
    const res = await authorizedFetch(`${this.baseUrl}${API_ENDPOINTS.proof.simplify}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, consentGiven }),
    });

    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      throw new CodedError(errData.message || `AXLE simplify failed: ${res.status}`, {
        ...(errData.error !== undefined ? { code: errData.error } : {}),
        status: res.status,
      });
    }

    return (await res.json()) as AxleSimplifyResult;
  }

  /**
   * Blueprint Synchronization: Reconciles DAG and source code (extract, reconcile, push)
   */
  public async syncBlueprint(
    workspaceId: string,
    request: BlueprintSyncRequest
  ): Promise<BlueprintSyncResult> {
    const res = await authorizedFetch(`${this.baseUrl}${API_ENDPOINTS.proof.blueprintSync}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, ...request }),
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.message || `Blueprint sync failed: ${res.status}`);
    }

    return (await res.json()) as BlueprintSyncResult;
  }
}

export const proofAutomationClient = new ProofAutomationClient();
