import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SERVER_PORT,
  resolveServerPort,
} from '../../server/src/config/server-port';

describe('resolveServerPort', () => {
  it('returns valid canonical TCP ports in 1..65535', () => {
    expect(resolveServerPort('1')).toBe(1);
    expect(resolveServerPort('80')).toBe(80);
    expect(resolveServerPort('3000')).toBe(3000);
    expect(resolveServerPort('8080')).toBe(8080);
    expect(resolveServerPort('65535')).toBe(65535);
  });

  it('falls back to default port when unset or empty', () => {
    expect(resolveServerPort(undefined)).toBe(DEFAULT_SERVER_PORT);
    expect(resolveServerPort('')).toBe(DEFAULT_SERVER_PORT);
  });

  it('rejects out-of-range ports and zero', () => {
    expect(resolveServerPort('0')).toBe(DEFAULT_SERVER_PORT);
    expect(resolveServerPort('-1')).toBe(DEFAULT_SERVER_PORT);
    expect(resolveServerPort('65536')).toBe(DEFAULT_SERVER_PORT);
    expect(resolveServerPort('999999')).toBe(DEFAULT_SERVER_PORT);
  });

  it('rejects numeric prefixes, decimals, signs, leading zeros, and whitespace', () => {
    expect(resolveServerPort('8080garbage')).toBe(DEFAULT_SERVER_PORT);
    expect(resolveServerPort('80.5')).toBe(DEFAULT_SERVER_PORT);
    expect(resolveServerPort('3000.0')).toBe(DEFAULT_SERVER_PORT);
    expect(resolveServerPort('+8080')).toBe(DEFAULT_SERVER_PORT);
    expect(resolveServerPort('03000')).toBe(DEFAULT_SERVER_PORT);
    expect(resolveServerPort(' 8080')).toBe(DEFAULT_SERVER_PORT);
    expect(resolveServerPort('8080 ')).toBe(DEFAULT_SERVER_PORT);
    expect(resolveServerPort('abc')).toBe(DEFAULT_SERVER_PORT);
  });
});
