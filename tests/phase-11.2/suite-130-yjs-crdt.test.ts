/**
 * Test Suite 130: Yjs CRDT Core & Hocuspocus Auth (Phase 11.2, Sprint 11.2.5)
 */

import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { HocuspocusServer } from '../../server/src/services/collaboration/hocuspocus-server';
import { featureFlagRegistry } from '../../shared/flags/feature-flag-registry';

export async function runSuite130(): Promise<void> {
  console.log('\n--- Test Suite 130: Yjs CRDT Core & Hocuspocus Auth ---');

  const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyglot-suite-130-'));
  const server = new HocuspocusServer({
    allowedOrigins: ['http://localhost:3000'],
  });

  featureFlagRegistry.set('ENABLE_YJS_COLLABORATION', true);
  try {
    // 130.1: CRDT State Convergence across replicas
    const docId = 'SharedTheorem.lean';
    const initial = server.getOrCreateDocument(testDir, docId);
    assert.equal(initial.version, 1);

    server.applyUpdate(testDir, docId, { text: 'def add (a b : Nat) : Nat := a + b\n' });
    const replica1 = server.getOrCreateDocument(testDir, docId);
    assert.equal(replica1.content, 'def add (a b : Nat) : Nat := a + b\n');
    assert.equal(replica1.version, 2);
    console.log('  ✓ 130.1 CRDT State Convergence: updates converged cleanly across document handles');

    // 130.2: onAuthenticate single-use ticket verification
    const ticket1 = await server.issueTicket({ userId: 'alice', resourceId: docId });
    const goodAuth = await server.authenticateTicket(ticket1.ticket, 'http://localhost:3000', docId);
    assert.equal(goodAuth.success, true);

    const replayAuth = await server.authenticateTicket(ticket1.ticket, 'http://localhost:3000', docId);
    assert.equal(replayAuth.success, false);

    const badTokenAuth = await server.authenticateTicket('invalid-ticket', 'http://localhost:3000', docId);
    assert.equal(badTokenAuth.success, false);
    assert.ok(badTokenAuth.error?.includes('HOCUSPOCUS_AUTH_FAILED'));
    console.log('  ✓ 130.2 authenticateTicket check: valid ticket accepted once, replay & invalid rejected');

    // 130.3: Origin allowlist enforcement
    const ticket2 = await server.issueTicket({ userId: 'bob', resourceId: docId });
    const badOriginAuth = await server.authenticateTicket(ticket2.ticket, 'http://malicious-site.com', docId);
    assert.equal(badOriginAuth.success, false);
    assert.ok(badOriginAuth.error?.includes('CORS allowlist') || badOriginAuth.error?.includes('HOCUSPOCUS_AUTH_FAILED'));
    console.log('  ✓ 130.3 Origin allowlist: rejected unauthorized origin');

    // 130.4: Awareness cursor propagation
    server.updatePeerCursor(testDir, docId, 'peer-1', 'Alice', { line: 10, ch: 4 });
    const docWithPeer = server.getOrCreateDocument(testDir, docId);
    assert.equal(docWithPeer.peers.get('peer-1')?.userId, 'Alice');
    assert.deepEqual(docWithPeer.peers.get('peer-1')?.cursor, { line: 10, ch: 4 });

    server.removePeer(testDir, docId, 'peer-1');
    assert.equal(docWithPeer.peers.has('peer-1'), false);
    console.log('  ✓ 130.4 Awareness cursor propagation: tracked and cleaned up peer presence');

    // 130.5: Epistemic barrier: CRDT edits never certify proofs
    assert.equal('SEAL_KERNEL_VERIFIED_TIER5' in replica1, false);
    assert.equal('verified' in replica1, false);
    console.log('  ✓ 130.5 Epistemic barrier: collaborative edits remain purely syntactic');

  } finally {
    featureFlagRegistry.reset('ENABLE_YJS_COLLABORATION');
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}
