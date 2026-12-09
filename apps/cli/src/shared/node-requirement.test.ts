import { describe, expect, it } from 'vitest';

import { unsupportedNodeWarning } from './node-requirement';

describe('Node requirement', () => {
  it.each(['20.19.0', '22.12.0'])('warns on Node %s, naming the release needed', (version) => {
    expect(unsupportedNodeWarning(version)).toContain('22.13');
    expect(unsupportedNodeWarning(version)).toContain(version);
  });

  it.each(['22.13.0', '24.16.0', '26.0.0'])('is silent on Node %s', (version) => {
    expect(unsupportedNodeWarning(version)).toBeNull();
  });
});
