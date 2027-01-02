import { describe, expect, it } from 'bun:test';
import { isProtectedMutatingShellCommand as protect } from '../../src/shared/write-triage-rules.js';

describe('CocoaPods and Swift package writes', () => {
  it.each([
    'pod install',
    'pod update Alamofire',
    'pod deploy',
    'pod setup',
    'pod repo push trunk specs',
    'pod trunk push Alamofire.podspec',
    'cd ios && pod install',
    'swift package resolve',
    'swift package update',
    'swift package reset',
    'swift package regenerate-xcodeproj',
  ])('sees the write in %s', command => {
    expect(protect('Bash', { command })).toBe(true);
  });

  it.each([
    'pod search Alamofire',
    'pod outdated',
    'pod repo list',
    'pod spec lint',
    'pod trunk info Alamofire',
    'swift build',
    'swift test',
    'swift run mytool',
    'swift package dump-package',
    'swift package show-dependencies',
  ])('does not flag the read in %s', command => {
    expect(protect('Bash', { command })).toBe(false);
  });
});
