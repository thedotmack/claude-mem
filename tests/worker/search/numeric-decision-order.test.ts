import { expect, it } from 'bun:test';
import { preferNumericCorrections } from '../../../src/services/worker/search/numeric-decision-order.js';

const old = {
  project: 'store', type: 'decision', created_at_epoch: 100,
  facts: '["CART_TTL is 12"]', narrative: 'Guest cart lifetime.',
};
const current = { ...old, created_at_epoch: 200, facts: '["CART_TTL is 24"]', narrative: 'This replaces the 12 hour limit.' };
const query = 'How long do guest carts last?';

it('moves the explicit correction ahead of the superseded value without moving other hits', () => {
  const unrelated = { ...old, project: 'other' };
  const rows = [old, unrelated, current];
  preferNumericCorrections(rows, query);
  expect(rows).toEqual([current, unrelated, old]);
});

it('preserves historical and literal queries', () => {
  for (const q of ['previous cart lifetime', 'CART_TTL 12', 'what was the cart lifetime?']) {
    const rows = [old, current];
    preferNumericCorrections(rows, q);
    expect(rows).toEqual([old, current]);
  }
});

it('requires a newer correction of the same setting and value in the same project and branch', () => {
  for (const change of [
    { project: 'other' }, { branch: 'experiment' }, { type: 'discovery' },
    { created_at_epoch: 90 }, { narrative: 'Replaces 120 hours' }, { narrative: 'A new proposal' },
    { facts: '["USER_TTL is 24"]' }, { facts: '["CART_TTL is 24","USER_TTL is 7"]' }, { facts: 'invalid' },
  ]) {
    const candidate = { ...current, ...change };
    const rows = [old, candidate];
    preferNumericCorrections(rows, query);
    expect(rows).toEqual([old, candidate]);
  }
});
