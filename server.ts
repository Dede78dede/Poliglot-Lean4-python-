/**
 * Full-Stack Express Server (Phase 15)
 *
 * Runs Express on port 3000 mounting Vite dev middlewares in development
 * or serving static production assets in production.
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { createApp } from './server/src/app';
import { assertProductionSecurityPosture } from './server/src/config/security-posture';
import { createPersistenceStore } from './server/src/persistence/persistence-factory';
import { TokenVault } from './server/src/services/auth/token-vault';
import { hocuspocusServer } from './server/src/services/collaboration/hocuspocus-server';
import { createLogger } from './shared/logging/logger';
import { getErrorMessage } from './shared/errors/error-utils';

export { assertProductionSecurityPosture };

const logger = createLogger('polyglot-server');

function resolveServerPort(rawPort = process.env.PORT): number {
  if (!rawPort) return 3000;
  const parsed = Number.parseInt(rawPort, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    return 3000;
  }
  return parsed;
}

const PORT = resolveServerPort();

async function startServer(): Promise<void> {
  assertProductionSecurityPosture(process.env);
  const persistence = await createPersistenceStore();
  const sharedTokenVault = new TokenVault({ persistence });
  sharedTokenVault.ensureEnvBootstrapToken();
  hocuspocusServer.setPersistence(persistence);
  hocuspocusServer.setTokenVault(sharedTokenVault);

  const app = createApp({ persistence, tokenVault: sharedTokenVault });
  const isProduction = process.env.NODE_ENV === 'production';

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });

    app.use(vite.middlewares);
  } else {
    const localDist = path.resolve(import.meta.dirname, 'dist');
    const parentDist = path.resolve(import.meta.dirname, '..', 'dist');
    const distPath = fs.existsSync(localDist) ? localDist : parentDist;
    app.use(express.static(distPath));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  const httpServer = http.createServer(app);
  const collabWorkspaceRoot = process.env.POLYGLOT_COLLAB_ROOT
    ? path.resolve(process.env.POLYGLOT_COLLAB_ROOT)
    : path.resolve(process.cwd(), '.collab-workspace');
  hocuspocusServer.attachUpgradeHandler(httpServer, { workspacePath: collabWorkspaceRoot });

  httpServer.listen(PORT, '0.0.0.0', () => {
    const entry = logger.info('Polyglot Code Studio server listening', undefined, {
      host: '0.0.0.0',
      port: PORT,
    });
    process.stdout.write(`${JSON.stringify(entry)}\n`);
  });
}

startServer().catch((err: unknown) => {
  const entry = logger.error('Failed to start server', undefined, {
    error: getErrorMessage(err),
  });
  process.stderr.write(`${JSON.stringify(entry)}\n`);
  process.exit(1);
});
