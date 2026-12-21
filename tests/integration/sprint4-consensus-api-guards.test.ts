/**
 * Sprint 4 Backend Consensus API Guard Regression Suite
 *
 * Exercises the real Express `createApp` `/api/v1/lean/consensus` endpoint:
 * 1. Rejects unauthenticated requests (401).
 * 2. Rejects caller-supplied forged `kiminaEvidence` / `lakeEvidence` (400).
 * 3. Rejects mismatched `sourceDigest` (400).
 * 4. Rejects unproven `sorry` in lexical preflight (422) without certifying.
 * 5. Returns fail-closed `unconfirmed` (no Tier-5 seal) when engines are unavailable.
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server/src/app';
import { createPersistenceStoreSync } from '../../server/src/persistence/persistence-factory';
import type { PersistenceStore } from '../../server/src/persistence/persistence-types';
import { TokenVault } from '../../server/src/services/auth/token-vault';
import { UserStore } from '../../server/src/services/auth/user-store';
import { sha256HexSync } from '../../shared/crypto/sha256';
import { ConsensusAdjudicationResultSchema } from '../../shared/contracts/api-contracts';

describe('Sprint 4 /api/v1/lean/consensus server guards', () => {
  let tmpDir: string;
  let persistence: PersistenceStore;
  let server: http.Server;
  let baseUrl: string;
  let bearerToken: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-s4-consensus-'));
    persistence = createPersistenceStoreSync({
      dialect: 'sqlite',
      sqlitePath: path.join(tmpDir, 's4-consensus.db'),
    });
    const vault = new TokenVault({ persistence });
    const users = new UserStore({ persistence });
    const app = createApp({
      persistence,
      tokenVault: vault,
      userStore: users,
      settingsStoragePath: path.join(tmpDir, 'settings.json'),
      chatStoragePath: path.join(tmpDir, 'chat.json'),
    });

    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });

    const bootRes = await fetch(`${baseUrl}/api/v1/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 's4-admin',
        password: 'StrongPassword123!',
      }),
    });
    expect(bootRes.status).toBe(201);
    const bootBody = (await bootRes.json()) as { token: string };
    bearerToken = bootBody.token;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await persistence.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function postConsensus(body: Record<string, unknown>, withAuth = true) {
    return fetch(`${baseUrl}/api/v1/lean/consensus`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(withAuth ? { Authorization: `Bearer ${bearerToken}` } : {}),
      },
      body: JSON.stringify(body),
    });
  }

  it('rejects unauthenticated requests, forged caller evidence, digest mismatch, and sorry preflight', async () => {
    const validCode = 'theorem s4_valid : True := by trivial';
    const validDigest = sha256HexSync(validCode);

    // 1. Unauthenticated -> 401
    const unauthRes = await postConsensus(
      {
        protocolVersion: 'polyglot.verification.v1',
        requestId: 'req-unauth',
        scope: 'snippet',
        sourceDigest: validDigest,
        code: validCode,
        environment: { leanToolchain: 'v4.35.0-rc4' },
        axiomPolicyId: 'polyglot.axioms.standard.v1',
        requireConsensus: true,
      },
      false,
    );
    expect(unauthRes.status).toBe(401);

    // 2. Forged kiminaEvidence/lakeEvidence -> 400
    const forgedRes = await postConsensus({
      protocolVersion: 'polyglot.verification.v1',
      requestId: 'req-forged',
      scope: 'snippet',
      sourceDigest: validDigest,
      code: validCode,
      environment: { leanToolchain: 'v4.35.0-rc4' },
      axiomPolicyId: 'polyglot.axioms.standard.v1',
      requireConsensus: true,
      kiminaEvidence: { outcome: 'accepted' },
      lakeEvidence: { outcome: 'accepted' },
    });
    expect(forgedRes.status).toBe(400);

    // 3. Digest mismatch -> 400
    const badDigestRes = await postConsensus({
      protocolVersion: 'polyglot.verification.v1',
      requestId: 'req-bad-digest',
      scope: 'snippet',
      sourceDigest: '0'.repeat(64),
      code: validCode,
      environment: { leanToolchain: 'v4.35.0-rc4' },
      axiomPolicyId: 'polyglot.axioms.standard.v1',
      requireConsensus: true,
    });
    expect(badDigestRes.status).toBe(400);

    // 4. Lexical preflight rejects `sorry` with HTTP 422
    const sorryCode = 'theorem s4_bad : False := by sorry';
    const sorryRes = await postConsensus({
      protocolVersion: 'polyglot.verification.v1',
      requestId: 'req-sorry',
      scope: 'snippet',
      sourceDigest: sha256HexSync(sorryCode),
      code: sorryCode,
      environment: { leanToolchain: 'v4.35.0-rc4' },
      axiomPolicyId: 'polyglot.axioms.standard.v1',
      requireConsensus: true,
    });
    expect(sorryRes.status).toBe(422);

    // 5. Without live Lean/Kimina engines, server fails closed with unconfirmed & null seal
    const offlineRes = await postConsensus({
      protocolVersion: 'polyglot.verification.v1',
      requestId: 'req-offline',
      scope: 'snippet',
      sourceDigest: validDigest,
      code: validCode,
      environment: { leanToolchain: 'v4.35.0-rc4' },
      axiomPolicyId: 'polyglot.axioms.standard.v1',
      requireConsensus: true,
    });
    expect(offlineRes.status).toBe(200);
    const parsed = ConsensusAdjudicationResultSchema.parse(await offlineRes.json());
    expect(parsed.verdict).not.toBe('confirmed_valid');
    expect(parsed.verified).toBe(false);
    expect(parsed.seal).toBeNull();
  });
});
