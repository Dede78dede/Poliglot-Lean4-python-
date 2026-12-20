/**
 * Hybrid Persistence Factory
 *
 * Selects cleanly between:
 * - 'memory'  : zero-disk test store
 * - 'sqlite'  : self-hosted zero-dependency Node 22 WAL SQLite store
 * - 'postgres': cloud multi-tenant or self-hosted PostgreSQL with RLS
 */

import os from 'node:os';
import path from 'node:path';
import {
  InMemoryPersistenceStore,
  resolveDefaultTenantId,
  type PersistenceDialect,
  type PersistenceStore,
} from './persistence-types';
import { SqlitePersistenceStore } from './sqlite-persistence';
import {
  PostgresPersistenceStore,
  createPostgresPoolFromUrl,
  type PgPoolLike,
} from './postgres-persistence';

export interface PersistenceConfig {
  readonly dialect: PersistenceDialect;
  readonly sqlitePath: string;
  readonly databaseUrl?: string;
  readonly defaultTenantId: string;
}

export interface CreatePersistenceOptions {
  readonly dialect?: PersistenceDialect;
  readonly sqlitePath?: string;
  readonly databaseUrl?: string;
  readonly defaultTenantId?: string;
  readonly pgPool?: PgPoolLike;
  readonly allowedRoot?: string;
}

const VALID_DIALECTS = new Set<PersistenceDialect>(['memory', 'sqlite', 'postgres']);

export function resolveConfinedSqlitePath(
  sqlitePath: string,
  allowedRoot?: string,
): string {
  const trimmed = sqlitePath.trim();
  if (trimmed === ':memory:') {
    return ':memory:';
  }
  const resolved = path.resolve(trimmed);
  const workspaceRoot = path.resolve(allowedRoot ?? process.cwd());
  const tmpRoot = path.resolve(os.tmpdir());

  const inWorkspace = resolved === workspaceRoot || resolved.startsWith(workspaceRoot + path.sep);
  const inTmp = !allowedRoot && (resolved === tmpRoot || resolved.startsWith(tmpRoot + path.sep));
  if (!inWorkspace && !inTmp) {
    throw new Error('SQLITE_STORAGE_PATH_ESCAPE');
  }
  return resolved;
}

export function resolvePersistenceConfig(
  env: NodeJS.ProcessEnv = process.env,
  overrides: CreatePersistenceOptions = {},
): PersistenceConfig {
  const rawDialect = (overrides.dialect ?? env['POLYGLOT_DB_DIALECT']?.trim().toLowerCase()) as
    | string
    | undefined;

  let dialect: PersistenceDialect;
  if (rawDialect) {
    if (!VALID_DIALECTS.has(rawDialect as PersistenceDialect)) {
      throw new Error(`INVALID_PERSISTENCE_DIALECT:${rawDialect}`);
    }
    dialect = rawDialect as PersistenceDialect;
  } else if (overrides.pgPool || env['DATABASE_URL']?.trim()) {
    dialect = 'postgres';
  } else if (overrides.sqlitePath || env['POLYGLOT_SQLITE_PATH']?.trim()) {
    dialect = 'sqlite';
  } else {
    dialect = 'memory';
  }

  const rawSqlitePath = overrides.sqlitePath ?? env['POLYGLOT_SQLITE_PATH']?.trim() ?? 'data/polyglot.db';
  const sqlitePath = dialect === 'sqlite'
    ? resolveConfinedSqlitePath(rawSqlitePath, overrides.allowedRoot)
    : rawSqlitePath;

  const databaseUrl = overrides.databaseUrl ?? env['DATABASE_URL']?.trim();
  const defaultTenantId = overrides.defaultTenantId ?? resolveDefaultTenantId(env);

  return {
    dialect,
    sqlitePath,
    ...(databaseUrl ? { databaseUrl } : {}),
    defaultTenantId,
  };
}

export function createPersistenceStoreSync(
  overrides: CreatePersistenceOptions = {},
  env: NodeJS.ProcessEnv = process.env,
): PersistenceStore {
  const config = resolvePersistenceConfig(env, overrides);
  if (config.dialect === 'memory') {
    return new InMemoryPersistenceStore();
  }
  if (config.dialect === 'sqlite') {
    return new SqlitePersistenceStore(config.sqlitePath);
  }
  if (overrides.pgPool) {
    return new PostgresPersistenceStore(overrides.pgPool);
  }
  throw new Error('POSTGRES_ASYNC_INIT_REQUIRED');
}

export async function createPersistenceStore(
  overrides: CreatePersistenceOptions = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<PersistenceStore> {
  const config = resolvePersistenceConfig(env, overrides);
  if (config.dialect !== 'postgres') {
    const store = createPersistenceStoreSync(overrides, env);
    await store.migrate();
    return store;
  }
  const pool = overrides.pgPool ?? (await createPostgresPoolFromUrl(config.databaseUrl ?? ''));
  const store = new PostgresPersistenceStore(pool);
  await store.migrate();
  return store;
}
