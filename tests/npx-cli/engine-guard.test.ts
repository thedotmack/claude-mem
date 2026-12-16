import { describe, expect, it } from 'bun:test';
import { nodeEngineRefusal } from '../../src/npx-cli/engine-guard.js';
import { describeMissingStyleText, describeUnsupportedNode } from '../../src/shared/node-engine.js';

describe('the npx CLI runtime guard', () => {
  it('allows a supported runtime that carries styleText', () => {
    expect(nodeEngineRefusal('22.22.3', true)).toBeNull();
  });
  it('refuses a version outside the range even when styleText exists', () => {
    expect(nodeEngineRefusal('20.18.9', true)).toBe(describeUnsupportedNode('20.18.9'));
  });
  it('refuses a version outside the range with the shared message', () => {
    expect(nodeEngineRefusal('18.19.1', false)).toBe(describeUnsupportedNode('18.19.1'));
  });
  it('refuses a supported-reporting runtime that lacks styleText', () => {
    expect(nodeEngineRefusal('22.12.0', false)).toBe(describeMissingStyleText('22.12.0'));
  });
  it('does not block an unknown version when styleText exists', () => {
    expect(nodeEngineRefusal('not-a-version', true)).toBeNull();
  });
  it('lets Bun through when its Node-compat version is outside the Node range', () => {
    // Bun 1.2.16 and 1.2.17 report process.versions.node 22.6.0 (engines.bun >=1.2.16).
    expect(nodeEngineRefusal('22.6.0', true, '1.2.16')).toBeNull();
  });
  it('still refuses Bun when styleText is missing', () => {
    expect(nodeEngineRefusal('22.6.0', false, '1.2.16')).toBe(describeMissingStyleText('22.6.0'));
  });
  it('refuses an unknown version that lacks styleText', () => {
    expect(nodeEngineRefusal('not-a-version', false)).toBe(describeMissingStyleText('not-a-version'));
  });
});
