import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'fs';
import path from 'path';
import {
  describeMissingStyleText,
  describeUnsupportedNode,
  NODE_ENGINE_REFUSED_EXIT_CODE,
  nodeEngineVerdict,
  parseNodeVersion,
  SUPPORTED_NODE_ENGINE_RANGE,
} from '../../src/shared/node-engine.js';

const rootPackage = JSON.parse(
  readFileSync(path.join(import.meta.dir, '..', '..', 'package.json'), 'utf-8'),
) as { engines: { node: string } };

describe('the supported Node.js range', () => {
  it('is the range package.json declares and uses exit 78', () => {
    expect(SUPPORTED_NODE_ENGINE_RANGE).toBe(rootPackage.engines.node);
    expect(NODE_ENGINE_REFUSED_EXIT_CODE).toBe(78);
  });

  it.each(['18.19.1', '19.9.0', '20.0.0', '20.18.9', '21.7.0', '22.11.0'])(
    'agrees with Bun.semver that %s is unsupported',
    (version) => {
      expect(Bun.semver.satisfies(version, rootPackage.engines.node)).toBe(false);
      expect(nodeEngineVerdict(version)).toBe('unsupported');
    },
  );

  it.each(['20.19.0', '20.20.1', '22.12.0', '22.22.3', '23.0.0', '24.21.0', '26.3.0'])(
    'agrees with Bun.semver that %s is supported',
    (version) => {
      expect(Bun.semver.satisfies(version, rootPackage.engines.node)).toBe(true);
      expect(nodeEngineVerdict(version)).toBe('supported');
    },
  );

  it('treats a prerelease as unknown, never unsupported', () => {
    expect(parseNodeVersion('v22.12.0-rc.1')).toBeNull();
    expect(nodeEngineVerdict('22.12.0-rc.1')).toBe('unknown');
  });

  it('reads a stable version out of node --version output, and build metadata as its base', () => {
    expect(parseNodeVersion('v18.19.1\n')).toBe('18.19.1');
    expect(parseNodeVersion('22.12.0')).toBe('22.12.0');
    expect(parseNodeVersion('v22.12.0+build')).toBe('22.12.0');
    expect(parseNodeVersion('22.12.0 junk')).toBeNull();
    expect(parseNodeVersion('22.12.0-rc.1+build')).toBeNull();
    expect(parseNodeVersion('22.12.0.1')).toBeNull();
    expect(parseNodeVersion('garbage')).toBeNull();
    expect(nodeEngineVerdict('not-a-version')).toBe('unknown');
    expect(nodeEngineVerdict('v22.12.0+build')).toBe('supported');
  });

  it('names the found version and the supported range', () => {
    expect(describeUnsupportedNode('18.19.1')).toContain('v18.19.1');
    expect(describeUnsupportedNode('18.19.1')).toContain(rootPackage.engines.node);
    expect(describeUnsupportedNode('v18.19.1')).toContain('v18.19.1');
    expect(describeUnsupportedNode('v18.19.1')).not.toContain('vv18.19.1');
    expect(describeMissingStyleText('22.12.0')).toContain('util.styleText');
    expect(describeMissingStyleText('22.12.0')).toContain(rootPackage.engines.node);
    expect(describeMissingStyleText('v22.12.0')).toContain('v22.12.0');
    expect(describeMissingStyleText('v22.12.0')).not.toContain('vv22.12.0');
  });
});
