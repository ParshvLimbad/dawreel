import { describe, expect, it } from 'vitest';
import { newer } from '../engine/update';

describe('newer()', () => {
  it('detects newer semver tags', () => {
    expect(newer('v2.1.1', '2.1.0')).toBe(true);
    expect(newer('v2.10.0', '2.9.9')).toBe(true);
    expect(newer('v3.0.0', '2.9.9')).toBe(true);
  });

  it('ignores equal, older, and malformed tags', () => {
    expect(newer('v2.1.0', '2.1.0')).toBe(false);
    expect(newer('v2.0.9', '2.1.0')).toBe(false);
    expect(newer('v2.9.9', '2.10.0')).toBe(false);
    expect(newer('beta', '2.1.0')).toBe(false);
  });
});
