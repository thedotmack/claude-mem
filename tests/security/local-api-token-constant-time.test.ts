import { afterAll, describe, expect, it, mock } from 'bun:test';
import * as realCrypto from 'crypto';

// `safeEqualSecret` hashes both sides to a fixed 32 bytes and compares those digests,
// so neither the length nor the comparison time of the expected token leaks. Its
// return value cannot show that: `presented === expected` answers the same booleans,
// and so does a decision function that stops calling it. This file replaces the
// crypto module's `timingSafeEqual` with a counter before the policy module is
// imported, so a plain equality — or a bypassed comparison — shows up as a missing
// call rather than as a timing measurement, which a wall-clock test could never make
// reliable in CI.
//
// The mock is installed in its own file on purpose: `mock.module` rewrites the module
// registry for the importing file, and the guard invariants next door should not run
// against a patched crypto module.

// Captured before the mock is installed: `mock.module` rewrites the namespace object
// itself, so reading `crypto.timingSafeEqual` from inside the replacement would call
// the replacement again.
const nativeTimingSafeEqual = realCrypto.timingSafeEqual.bind(realCrypto);
// The same goes for the whole module: a copy taken now is what `afterAll` puts back.
const unpatchedCryptoExports = { ...realCrypto };

const digestLengths: number[] = [];
let installed = false;

function installTimingSafeEqualSpy(): void {
  if (installed) return;
  mock.module('crypto', () => ({
    ...realCrypto,
    timingSafeEqual: (left: NodeJS.ArrayBufferView, right: NodeJS.ArrayBufferView): boolean => {
      digestLengths.push(left.byteLength, right.byteLength);
      return nativeTimingSafeEqual(left as Uint8Array, right as Uint8Array);
    },
  }));
  installed = true;
}

afterAll(() => {
  // `mock.restore()` does not undo `mock.module`, and the fast lane runs many files in
  // one `bun test` process, so without this every later file would import the counter.
  mock.module('crypto', () => unpatchedCryptoExports);
  mock.restore();
});

describe('the token comparison reaches the constant-time helper', () => {
  it('compares two fixed-length digests when the token matches', async () => {
    installTimingSafeEqualSpy();
    const { decideLocalApiAccess } = await import('../../src/shared/local-api-token.js');
    digestLengths.length = 0;

    expect(decideLocalApiAccess({
      method: 'GET',
      path: '/api/memories',
      presentedToken: 'expected',
      expectedToken: 'expected',
    })).toEqual({ allow: true });

    // One SHA-256 digest per side, so a length difference cannot reach the comparison.
    expect(digestLengths).toEqual([32, 32]);
  });

  it('compares two fixed-length digests for a presented token of a different length', async () => {
    installTimingSafeEqualSpy();
    const { safeEqualSecret } = await import('../../src/shared/local-api-token.js');
    digestLengths.length = 0;

    expect(safeEqualSecret('short', 'a-much-longer-expected-token')).toBe(false);

    expect(digestLengths).toEqual([32, 32]);
  });

  it('would report a plain equality, because it never calls the helper', async () => {
    installTimingSafeEqualSpy();
    const { decideLocalApiAccess } = await import('../../src/shared/local-api-token.js');
    digestLengths.length = 0;

    // The open route answers without comparing anything, which is the shape a
    // regression would take: an allow decision and no call.
    expect(decideLocalApiAccess({ method: 'GET', path: '/api/health', presentedToken: null, expectedToken: 'expected' })).toEqual({ allow: true });

    expect(digestLengths).toEqual([]);
  });
});
