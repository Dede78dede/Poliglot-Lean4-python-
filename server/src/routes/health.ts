/**
 * Health & Readiness Probe Routes (`/healthz`, `/readyz`, `/api/health`)
 *
 * Exposes liveness and readiness status checks including Kimina upstream
 * reachability without leaking credentials or internal stack traces.
 */

import type { Request, Response } from 'express';
import type { KiminaClientProxy } from '../services/kimina-client-proxy';
import { healthService } from '../../../src/services/health/health-service';

export function createHealthRouter(proxy: KiminaClientProxy) {
  return async (_req: Request, res: Response): Promise<void> => {
    const config = proxy.getConfig();
    let kiminaConnected = false;

    if (config.mode === 'real' || config.mode === 'auto') {
      try {
        const pingCtrl = new AbortController();
        const timeout = setTimeout(() => pingCtrl.abort(), 1500);
        const upstream = await fetch(`${config.baseUrl}/health`, { signal: pingCtrl.signal }).catch(() => null);
        clearTimeout(timeout);
        kiminaConnected = Boolean(upstream?.ok);
      } catch {
        kiminaConnected = false;
      }
    }

    res.status(200).json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      kiminaMode: config.mode,
      kiminaConnected,
      version: '1.0.0',
    });
  };
}

export function createReadinessRouter() {
  return async (_req: Request, res: Response): Promise<void> => {
    const report = await healthService.checkAll();
    const statusCode = report.overall === 'not_ready' ? 503 : 200;
    res.status(statusCode).json(report);
  };
}
