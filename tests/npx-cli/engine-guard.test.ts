import { describe, expect, it } from 'bun:test';
import { nodeEngineRefusal } from '../../src/npx-cli/engine-guard.js';
import { describeMissingStyleText, describeUnsupportedNode } from '../../src/shared/node-engine.js';

describe('the npx CLI runtime guard', () => {
  it('allows a supported runtime that carries styleText', () => {
    expect(nodeEngineRefusal('22.22.3', true)).toBeNull();
  });
  it('does not start refusing a runtime outside the range that can still load the CLI', () => {
    // Node 20.12-20.18 and 22.0-22.11 have styleText and run the CLI on main.
    expect(nodeEngineRefusal('20.18.0', true)).toBeNull();
    expect(nodeEngineRefusal('22.11.0', true)).toBeNull();
    // Bun 1.2.16 and 1.2.17 report process.versions.node 22.6.0 (engines.bun >=1.2.16).
    expect(nodeEngineRefusal('22.6.0', true)).toBeNull();
  });
  it('refuses a version outside the range that lacks styleText with the range message', () => {
    expect(nodeEngineRefusal('18.19.1', false)).toBe(describeUnsupportedNode('18.19.1'));
    expect(nodeEngineRefusal('20.11.1', false)).toBe(describeUnsupportedNode('20.11.1'));
  });
  it('refuses a supported-reporting runtime that lacks styleText', () => {
    expect(nodeEngineRefusal('22.12.0', false)).toBe(describeMissingStyleText('22.12.0'));
  });
  it('does not block an unknown version when styleText exists', () => {
    expect(nodeEngineRefusal('not-a-version', true)).toBeNull();
  });
  it('refuses an unknown version that lacks styleText', () => {
    expect(nodeEngineRefusal('not-a-version', false)).toBe(describeMissingStyleText('not-a-version'));
  });
});
