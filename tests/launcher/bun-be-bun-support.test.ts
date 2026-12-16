import { describe, it, expect } from 'bun:test';
import {
  bunVersionHonoursBunBeBun,
  bunVersionHonoursMacosSignatureFix,
  bunVersionKeepsWorkerMemorySteadyOnWindows,
  bunVersionReadsSearchRuntimeLockfile,
} from '../../src/launcher/bun-be-bun-support.js';

// #4933: BUN_BE_BUN only turns a `bun build --compile` binary into the bun CLI
// from Bun 1.2.16 on; older runtimes run the embedded entrypoint instead.
describe('bunVersionHonoursBunBeBun', () => {
  it('is true from Bun 1.2.16 on', () => {
    for (const bunVersion of ['1.2.16', '1.2.17', '1.3.0', '1.10.0', '1.4.3', '2.0.0', '1.3.0-canary.12']) {
      expect(bunVersionHonoursBunBeBun(bunVersion)).toBe(true);
    }
  });

  it('is false before Bun 1.2.16 and for anything unparseable', () => {
    for (const bunVersion of ['1.2.15', '1.2.4', '1.1.43', '0.9.0', '', 'garbage', undefined]) {
      expect(bunVersionHonoursBunBeBun(bunVersion)).toBe(false);
    }
  });
});

// #5247 (suggestion 2): macOS 27 kills a launcher whose signature it rejects.
// Bun below 1.4.1 rebuilds into the same kill, so the installer must name
// `bun upgrade` rather than another reinstall.
describe('bunVersionHonoursMacosSignatureFix', () => {
  it('is true from Bun 1.4.1 on, including later minors and majors', () => {
    for (const bunVersion of ['1.4.1', '1.4.2', '1.5.0', '1.10.0', '2.0.0', '1.4.1-canary.3']) {
      expect(bunVersionHonoursMacosSignatureFix(bunVersion)).toBe(true);
    }
  });

  it('is false below Bun 1.4.1, and for anything unparseable', () => {
    for (const bunVersion of ['1.4.0', '1.3.9', '1.2.16', '0.9.0', '', 'garbage', undefined]) {
      expect(bunVersionHonoursMacosSignatureFix(bunVersion)).toBe(false);
    }
  });
});

// #7121: on Windows a worker on Bun 1.3.x grows its private memory with
// uptime; 1.4.5 is the oldest version measured to stay steady.
describe('bunVersionKeepsWorkerMemorySteadyOnWindows', () => {
  it('is true from Bun 1.4.5 on', () => {
    for (const bunVersion of ['1.4.5', '1.4.6', '1.5.0', '1.10.0', '2.0.0', '1.4.5-canary.1']) {
      expect(bunVersionKeepsWorkerMemorySteadyOnWindows(bunVersion)).toBe(true);
    }
  });

  it('is false for the measured growing versions, older ones, and anything unparseable', () => {
    for (const bunVersion of ['1.4.4', '1.3.14', '1.3.11', '1.2.16', '', 'garbage', undefined]) {
      expect(bunVersionKeepsWorkerMemorySteadyOnWindows(bunVersion)).toBe(false);
    }
  });
});

// #7342: the search runtime's bun.lock is lockfileVersion 2, which Bun 1.3.14
// and older refuse with "Unknown lockfile version".
describe('bunVersionReadsSearchRuntimeLockfile', () => {
  it('is true from Bun 1.4.0 on', () => {
    for (const bunVersion of ['1.4.0', '1.4.5', '1.5.0', '1.10.0', '2.0.0', '1.4.0-canary.1']) {
      expect(bunVersionReadsSearchRuntimeLockfile(bunVersion)).toBe(true);
    }
  });

  it('is false for Bun 1.3.x, older ones, and anything unparseable', () => {
    for (const bunVersion of ['1.3.14', '1.3.0', '1.2.16', '0.9.0', '', 'garbage', undefined]) {
      expect(bunVersionReadsSearchRuntimeLockfile(bunVersion)).toBe(false);
    }
  });
});
