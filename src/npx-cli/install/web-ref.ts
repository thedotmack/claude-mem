/**
 * The website's anonymous trial code. A trial button on cmem.ai copies
 * `npx claude-mem install --ref <code>`: 8 characters from the page's alphabet,
 * which leaves out i, l, o, 0 and 1. The code names no person or account. It is
 * sent only in the sign-in start request, and only with telemetry consent, so
 * cmem.ai can tell which website click started a trial.
 *
 * Anything else is dropped without a message: a bad paste must never stop an
 * install, and the flag must never carry anything but this shape.
 */
const WEB_REF = /^[a-hjkmnp-z2-9]{8}$/;

export function parseWebRef(value: unknown): string | undefined {
  return typeof value === 'string' && WEB_REF.test(value) ? value : undefined;
}
