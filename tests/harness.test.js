import { describe, expect, it } from 'vitest';

describe('runner-owned toolchain smoke harness', () => {
  it('runs under the pinned Node 24 major version', () => {
    expect(process.versions.node.split('.')[0]).toBe('24');
  });
});
