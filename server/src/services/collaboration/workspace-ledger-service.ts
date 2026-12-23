import type {
  ArchonWorkspace,
  LedgerEntry,
} from '../../../../shared/types/blueprint';
import {
  isRepeated8HexPseudoSha256,
  isValidCanonicalSha256Digest,
} from '../../../../shared/crypto/sha256';
import {
  computeLedgerEntryHash,
  GENESIS_PREV_HASH,
} from './workspace-store.types';

export class WorkspaceLedgerService {
  public getLedgerSync(ws: ArchonWorkspace | undefined, sinceSeq: number): LedgerEntry[] {
    if (!ws) return [];
    return ws.ledger.filter((entry: LedgerEntry) => entry.seq > sinceSeq);
  }

  public appendEntry(
    ws: ArchonWorkspace,
    entry: Omit<LedgerEntry, 'seq' | 'prevHash' | 'integrityHash'>
  ): { updatedWs: ArchonWorkspace; entry: LedgerEntry } {
    const nextSeq = (ws.ledger[ws.ledger.length - 1]?.seq || 0) + 1;
    const lastEntry = ws.ledger[ws.ledger.length - 1];
    const prevHash = lastEntry ? lastEntry.integrityHash : GENESIS_PREV_HASH;
    const integrityHash = computeLedgerEntryHash(
      nextSeq,
      prevHash,
      entry.timestamp,
      entry.author.id,
      entry.type,
      entry.nodeId,
      entry.payload
    );

    const fullEntry: LedgerEntry = {
      ...entry,
      seq: nextSeq,
      prevHash,
      integrityHash,
    };

    const updatedWs: ArchonWorkspace = {
      ...ws,
      ledger: [...ws.ledger, fullEntry],
      updatedAt: Date.now(),
    };

    return { updatedWs, entry: fullEntry };
  }

  public verifyChain(ws: ArchonWorkspace | undefined): {
    valid: boolean;
    brokenSeq?: number;
    error?: string;
    hasMigrationBoundary?: boolean;
    legacyPreBoundaryValid?: boolean;
  } {
    if (!ws) {
      return { valid: false, error: 'WORKSPACE_NOT_FOUND' };
    }
    const ledger = ws.ledger;
    if (ledger.length === 0) {
      return { valid: true };
    }

    let boundaryIdx = -1;
    for (let i = ledger.length - 1; i >= 0; i--) {
      if (ledger[i]?.type === 'ledger_migration_boundary') {
        boundaryIdx = i;
        break;
      }
    }

    if (boundaryIdx >= 0) {
      const boundary = ledger[boundaryIdx];
      let legacyValid = true;
      for (let i = 0; i < boundaryIdx; i++) {
        const entry = ledger[i];
        if (!entry) continue;
        const preCheck = this.checkEntryIntegrity(entry, i > 0 ? ledger[i - 1] : undefined);
        if (!preCheck.valid) {
          legacyValid = false;
          break;
        }
      }
      if (boundary) {
        if (
          !isValidCanonicalSha256Digest(boundary.integrityHash) ||
          isRepeated8HexPseudoSha256(boundary.integrityHash)
        ) {
          return {
            valid: false,
            brokenSeq: boundary.seq,
            error: 'WEAK_OR_LEGACY_INTEGRITY_HASH',
            hasMigrationBoundary: true,
            legacyPreBoundaryValid: legacyValid,
          };
        }
        const prevEntry = boundaryIdx > 0 ? ledger[boundaryIdx - 1] : undefined;
        if (prevEntry && boundary.prevHash !== prevEntry.integrityHash) {
          return {
            valid: false,
            brokenSeq: boundary.seq,
            error: 'PREV_HASH_MISMATCH',
            hasMigrationBoundary: true,
            legacyPreBoundaryValid: legacyValid,
          };
        }
      }
      for (let i = boundaryIdx + 1; i < ledger.length; i++) {
        const entry = ledger[i];
        if (!entry) continue;
        const postCheck = this.checkEntryIntegrity(entry, ledger[i - 1]);
        if (!postCheck.valid) {
          return {
            ...postCheck,
            hasMigrationBoundary: true,
            legacyPreBoundaryValid: legacyValid,
          };
        }
      }
      return {
        valid: true,
        hasMigrationBoundary: true,
        legacyPreBoundaryValid: legacyValid,
      };
    }

    for (let i = 0; i < ledger.length; i++) {
      const entry = ledger[i];
      if (!entry) continue;
      const checkResult = this.checkEntryIntegrity(entry, i > 0 ? ledger[i - 1] : undefined);
      if (!checkResult.valid) {
        return checkResult;
      }
    }

    return { valid: true };
  }

  private checkEntryIntegrity(
    entry: LedgerEntry,
    prevEntry?: LedgerEntry
  ): { valid: boolean; brokenSeq?: number; error?: string } {
    if (!prevEntry) {
      if (entry.prevHash !== GENESIS_PREV_HASH) {
        return { valid: false, brokenSeq: entry.seq, error: 'INVALID_GENESIS_PREV_HASH' };
      }
    } else {
      if (entry.seq !== prevEntry.seq + 1) {
        return { valid: false, brokenSeq: entry.seq, error: 'NON_MONOTONIC_SEQUENCE' };
      }
      if (entry.prevHash !== prevEntry.integrityHash) {
        return { valid: false, brokenSeq: entry.seq, error: 'PREV_HASH_MISMATCH' };
      }
    }

    if (
      !isValidCanonicalSha256Digest(entry.integrityHash) ||
      isRepeated8HexPseudoSha256(entry.integrityHash)
    ) {
      return { valid: false, brokenSeq: entry.seq, error: 'WEAK_OR_LEGACY_INTEGRITY_HASH' };
    }

    const expectedHash = computeLedgerEntryHash(
      entry.seq,
      entry.prevHash,
      entry.timestamp,
      entry.author.id,
      entry.type,
      entry.nodeId,
      entry.payload
    );
    if (entry.integrityHash !== expectedHash) {
      return { valid: false, brokenSeq: entry.seq, error: 'INTEGRITY_HASH_MISMATCH' };
    }

    return { valid: true };
  }
}
