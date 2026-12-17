import { REQUEST_PARTS, type RequestPart } from '../../src/ui/my-work/src/live/request-page.ts';

/**
 * A request's door by its name, from the one list (src/ui/my-work/src/live/request-page.ts REQUEST_PARTS): typed as a
 * RequestPart, so a renamed door fails the typecheck, and looked up, so a door taken out of the list fails the test.
 * Tests take a door's name here, for a selector or an address alike, and never type one bare, nor take one by its place
 * in the list (a reordered list would hand a test the wrong door).
 */
export function requestPart(name: RequestPart): RequestPart {
  const part = REQUEST_PARTS.find((entry) => entry === name);
  if (!part) throw new Error(`No door ${name} in REQUEST_PARTS`);
  return part;
}
