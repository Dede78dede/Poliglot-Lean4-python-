/**
 * Tree-shakeable entrypoint for isomorphic zero-dependency shared utilities.
 */
export { assertNever } from './assert-never';
export { randomHex, randomId, randomInt, randomPick, randomTokenSegment } from './csprng';
export { deepCloneValue, parseJsonWithSchema, safeParseJson, type SafeJsonResult } from './json';
export {
  BoundedTtlMap,
  createTimeoutAbort,
  type Disposable,
} from './lifecycle';
export { sha256SyncHex } from './sha256-sync';
