/**
 * Sprint 2: Stateful Model-Based Property Testing (fast-check fc.commands)
 *
 * Tests temporal/state-machine invariants across:
 * 1. InMemoryPersistenceStore stream tickets (strict single-use, expiry, tenant isolation)
 * 2. InMemoryPersistenceStore tokens (role updates blocked after revoke, atomic rotation)
 * 3. InMemoryPersistenceStore workspaces (monotonic optimistic concurrency versioning)
 * 4. Yjs CRDT strong eventual consistency under arbitrary reorder & duplication
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { APP_ROLES } from '../../shared/auth/roles';
import {
  InMemoryPersistenceStore,
  type PersistedStreamTicketRecord,
  type PersistedTokenRecord,
} from '../../server/src/persistence/persistence-types';
import type { ArchonWorkspace } from '../../shared/types/blueprint';

interface TicketModel {
  readonly tickets: Map<
    string,
    { tenantId: string; hash: string; resourceId?: string; expiresAtMs: number; used: boolean }
  >;
  seq: number;
}

class CreateTicketCmd implements fc.AsyncCommand<TicketModel, InMemoryPersistenceStore> {
  constructor(
    private readonly tenantId: string,
    private readonly resourceId: string | undefined,
    private readonly ttlMs: number,
  ) {}
  check(): boolean {
    return true;
  }
  async run(m: TicketModel, real: InMemoryPersistenceStore): Promise<void> {
    const id = `tkt-${++m.seq}`;
    const hash = `hash-${id}`;
    const baseMs = Date.parse('2026-12-19T00:00:00.000Z');
    const expiresAtMs = baseMs + this.ttlMs;
    const rec: PersistedStreamTicketRecord = {
      id,
      tenantId: this.tenantId,
      ticketHash: hash,
      channel: 'collab-ws',
      userId: 'user-1',
      tokenId: 'tok-1',
      role: APP_ROLES.COLLABORATOR,
      expiresAt: new Date(expiresAtMs).toISOString(),
      createdAt: new Date(baseMs).toISOString(),
      ...(this.resourceId ? { resourceId: this.resourceId } : {}),
    };
    await real.createStreamTicket(rec);
    m.tickets.set(id, {
      tenantId: this.tenantId,
      hash,
      expiresAtMs,
      used: false,
      ...(this.resourceId ? { resourceId: this.resourceId } : {}),
    });
  }
  toString(): string {
    return `CreateTicket(${this.tenantId}, ${this.resourceId ?? 'none'}, ${this.ttlMs})`;
  }
}

class ConsumeTicketCmd implements fc.AsyncCommand<TicketModel, InMemoryPersistenceStore> {
  constructor(
    private readonly tenantId: string,
    private readonly targetIndex: number,
    private readonly resourceId: string | undefined,
    private readonly clockOffsetMs: number,
  ) {}
  check(m: Readonly<TicketModel>): boolean {
    return m.tickets.size > 0;
  }
  async run(m: TicketModel, real: InMemoryPersistenceStore): Promise<void> {
    const ids = Array.from(m.tickets.keys());
    const id = ids[this.targetIndex % ids.length];
    if (!id) return;
    const entry = m.tickets.get(id);
    if (!entry) return;

    const nowMs = Date.parse('2026-12-19T00:00:00.000Z') + this.clockOffsetMs;
    const result = await real.consumeStreamTicket(
      this.tenantId,
      entry.hash,
      'collab-ws',
      this.resourceId,
      new Date(nowMs).toISOString(),
    );

    const shouldSucceed =
      entry.tenantId === this.tenantId &&
      !entry.used &&
      entry.expiresAtMs > nowMs &&
      !(entry.resourceId && this.resourceId && entry.resourceId !== this.resourceId);

    if (shouldSucceed) {
      expect(result).not.toBeNull();
      expect(result?.id).toBe(id);
      entry.used = true;
    } else {
      expect(result).toBeNull();
    }
  }
  toString(): string {
    return `ConsumeTicket(${this.tenantId}, #${this.targetIndex}, ${this.resourceId ?? 'none'}, +${this.clockOffsetMs}ms)`;
  }
}

interface TokenModel {
  readonly tokens: Map<string, { tenantId: string; role: string; revoked: boolean }>;
  seq: number;
}

function makeTokenRecord(tenantId: string, id: string, role: typeof APP_ROLES.VIEWER | typeof APP_ROLES.COLLABORATOR): PersistedTokenRecord {
  return {
    id,
    tenantId,
    name: `Token ${id}`,
    tokenHash: `sha-${id}`,
    userId: 'user-1',
    role,
    baseRole: role,
    authType: 'api-key',
    createdAt: '2026-12-19T00:00:00.000Z',
  };
}

class CreateTokenCmd implements fc.AsyncCommand<TokenModel, InMemoryPersistenceStore> {
  constructor(private readonly tenantId: string) {}
  check(): boolean {
    return true;
  }
  async run(m: TokenModel, real: InMemoryPersistenceStore): Promise<void> {
    const id = `tok-${++m.seq}`;
    await real.upsertToken(makeTokenRecord(this.tenantId, id, APP_ROLES.VIEWER));
    m.tokens.set(id, { tenantId: this.tenantId, role: APP_ROLES.VIEWER, revoked: false });
  }
  toString(): string {
    return `CreateToken(${this.tenantId})`;
  }
}

class UpdateRoleCmd implements fc.AsyncCommand<TokenModel, InMemoryPersistenceStore> {
  constructor(private readonly tenantId: string, private readonly targetIndex: number) {}
  check(m: Readonly<TokenModel>): boolean {
    return m.tokens.size > 0;
  }
  async run(m: TokenModel, real: InMemoryPersistenceStore): Promise<void> {
    const ids = Array.from(m.tokens.keys());
    const id = ids[this.targetIndex % ids.length];
    if (!id) return;
    const entry = m.tokens.get(id);
    if (!entry) return;

    const ok = await real.updateTokenRole(this.tenantId, id, APP_ROLES.COLLABORATOR);
    const expected = entry.tenantId === this.tenantId && !entry.revoked;
    expect(ok).toBe(expected);
    if (ok) entry.role = APP_ROLES.COLLABORATOR;
  }
  toString(): string {
    return `UpdateRole(${this.tenantId}, #${this.targetIndex})`;
  }
}

class RevokeTokenCmd implements fc.AsyncCommand<TokenModel, InMemoryPersistenceStore> {
  constructor(private readonly tenantId: string, private readonly targetIndex: number) {}
  check(m: Readonly<TokenModel>): boolean {
    return m.tokens.size > 0;
  }
  async run(m: TokenModel, real: InMemoryPersistenceStore): Promise<void> {
    const ids = Array.from(m.tokens.keys());
    const id = ids[this.targetIndex % ids.length];
    if (!id) return;
    const entry = m.tokens.get(id);
    if (!entry) return;

    const ok = await real.revokeToken(this.tenantId, id, '2026-12-19T01:00:00.000Z');
    const expected = entry.tenantId === this.tenantId;
    expect(ok).toBe(expected);
    if (ok) entry.revoked = true;
  }
  toString(): string {
    return `RevokeToken(${this.tenantId}, #${this.targetIndex})`;
  }
}

class RotateTokenCmd implements fc.AsyncCommand<TokenModel, InMemoryPersistenceStore> {
  constructor(private readonly tenantId: string, private readonly targetIndex: number) {}
  check(m: Readonly<TokenModel>): boolean {
    return m.tokens.size > 0;
  }
  async run(m: TokenModel, real: InMemoryPersistenceStore): Promise<void> {
    const ids = Array.from(m.tokens.keys());
    const oldId = ids[this.targetIndex % ids.length];
    if (!oldId) return;
    const entry = m.tokens.get(oldId);
    if (!entry) return;

    const newId = `tok-${++m.seq}`;
    const ok = await real.rotateToken(
      this.tenantId,
      oldId,
      makeTokenRecord(this.tenantId, newId, APP_ROLES.VIEWER),
      '2026-12-19T01:00:00.000Z',
    );
    const expected = entry.tenantId === this.tenantId;
    expect(ok).toBe(expected);
    if (ok) {
      entry.revoked = true;
      m.tokens.set(newId, { tenantId: this.tenantId, role: APP_ROLES.VIEWER, revoked: false });
    }
  }
  toString(): string {
    return `RotateToken(${this.tenantId}, #${this.targetIndex})`;
  }
}

function makeWorkspace(id: string, title: string): ArchonWorkspace {
  return {
    id,
    name: title,
    description: 'Stateful PBT workspace',
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    nodes: [],
    edges: [],
    auditLog: [],
    activeProjectId: 'proj-1',
    metadata: {},
  };
}

describe('Sprint 2: Stateful model-based property testing (fast-check)', () => {
  it('enforces single-use, expiry, resource match, and tenant isolation on stream tickets', async () => {
    const tenantArb = fc.constantFrom('tenant-a', 'tenant-b');
    const resourceArb = fc.constantFrom<string | undefined>(undefined, 'room-1', 'room-2');
    const commandsArb = fc.commands(
      [
        fc.tuple(tenantArb, resourceArb, fc.integer({ min: 1000, max: 60000 })).map(
          ([t, r, ttl]) => new CreateTicketCmd(t, r, ttl),
        ),
        fc
          .tuple(tenantArb, fc.nat(10), resourceArb, fc.integer({ min: 0, max: 90000 }))
          .map(([t, i, r, offset]) => new ConsumeTicketCmd(t, i, r, offset)),
      ],
      { maxCommands: 30 },
    );

    await fc.assert(
      fc.asyncProperty(commandsArb, async (cmds) => {
        const store = new InMemoryPersistenceStore();
        const model: TicketModel = { tickets: new Map(), seq: 0 };
        await fc.asyncModelRun(() => ({ model, real: store }), cmds);
      }),
      { numRuns: 50, seed: 20261219 },
    );
  });

  it('enforces revocation immutability, atomic rotation, and tenant isolation on tokens', async () => {
    const tenantArb = fc.constantFrom('tenant-a', 'tenant-b');
    const commandsArb = fc.commands(
      [
        tenantArb.map((t) => new CreateTokenCmd(t)),
        fc.tuple(tenantArb, fc.nat(10)).map(([t, i]) => new UpdateRoleCmd(t, i)),
        fc.tuple(tenantArb, fc.nat(10)).map(([t, i]) => new RevokeTokenCmd(t, i)),
        fc.tuple(tenantArb, fc.nat(10)).map(([t, i]) => new RotateTokenCmd(t, i)),
      ],
      { maxCommands: 30 },
    );

    await fc.assert(
      fc.asyncProperty(commandsArb, async (cmds) => {
        const store = new InMemoryPersistenceStore();
        const model: TokenModel = { tokens: new Map(), seq: 0 };
        await fc.asyncModelRun(() => ({ model, real: store }), cmds);
      }),
      { numRuns: 50, seed: 20261220 },
    );
  });

  it('enforces monotonic optimistic concurrency versioning and rejects stale writes on workspaces', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            tenant: fc.constantFrom('tenant-a', 'tenant-b'),
            expectedDelta: fc.constantFrom(0, -1, 1),
            title: fc.string({ minLength: 1, maxLength: 20 }),
          }),
          { minLength: 1, maxLength: 20 },
        ),
        async (ops) => {
          const store = new InMemoryPersistenceStore();
          const versions = new Map<string, number>();
          await store.createWorkspace('tenant-a', makeWorkspace('ws-1', 'init-a'));
          await store.createWorkspace('tenant-b', makeWorkspace('ws-1', 'init-b'));
          versions.set('tenant-a', 1);
          versions.set('tenant-b', 1);

          for (const op of ops) {
            const currentVer = versions.get(op.tenant) ?? 1;
            const expectedVer = currentVer + op.expectedDelta;
            if (op.expectedDelta === 0) {
              const saved = await store.saveWorkspace(
                op.tenant,
                makeWorkspace('ws-1', op.title),
                expectedVer,
              );
              expect(saved.version).toBe(currentVer + 1);
              versions.set(op.tenant, saved.version);
            } else {
              await expect(
                store.saveWorkspace(op.tenant, makeWorkspace('ws-1', op.title), expectedVer),
              ).rejects.toThrow();
            }
          }

          const aSnap = await store.getWorkspace('tenant-a', 'ws-1');
          const bSnap = await store.getWorkspace('tenant-b', 'ws-1');
          expect(aSnap?.version).toBe(versions.get('tenant-a'));
          expect(bSnap?.version).toBe(versions.get('tenant-b'));
        },
      ),
      { numRuns: 40, seed: 20261221 },
    );
  });

  it('guarantees Yjs CRDT convergence under arbitrary update reordering and duplication', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            peer: fc.integer({ min: 0, max: 2 }),
            posRatio: fc.double({ min: 0, max: 1, noNaN: true }),
            text: fc.string({ minLength: 1, maxLength: 8 }),
          }),
          { minLength: 2, maxLength: 18 },
        ),
        fc.array(fc.nat(100), { minLength: 1, maxLength: 20 }),
        (edits, shuffleKeys) => {
          const docs = [new Y.Doc(), new Y.Doc(), new Y.Doc()];
          const updates: Uint8Array[] = [];

          for (const doc of docs) {
            doc.on('update', (u: Uint8Array) => updates.push(u));
          }

          for (const e of edits) {
            const d = docs[e.peer];
            if (!d) continue;
            const t = d.getText('buffer');
            const idx = Math.floor(e.posRatio * t.length);
            t.insert(idx, e.text);
          }

          // Reorder and duplicate updates before applying to two fresh replicas
          const orderedA = [...updates];
          const orderedB = [...updates]
            .map((u, i) => ({ u, k: shuffleKeys[i % shuffleKeys.length] ?? i }))
            .sort((a, b) => a.k - b.k)
            .map((x) => x.u);
          if (orderedB[0]) orderedB.push(orderedB[0]);

          const replicaA = new Y.Doc();
          const replicaB = new Y.Doc();
          for (const u of orderedA) Y.applyUpdate(replicaA, u);
          for (const u of orderedB) Y.applyUpdate(replicaB, u);

          expect(replicaA.getText('buffer').toString()).toBe(replicaB.getText('buffer').toString());
        },
      ),
      { numRuns: 50, seed: 20261222 },
    );
  });
});
