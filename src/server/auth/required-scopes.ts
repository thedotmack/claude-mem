// SPDX-License-Identifier: Apache-2.0

/**
 * The one scope-admission rule for the server runtimes (sqlite + postgres).
 *
 * Deny by default at this seam: an empty requirement list is satisfied by
 * nobody — not by an unscoped key, and not by the loopback local-dev bypass
 * (which carries only the `local-dev` scope). A route that wants any
 * authenticated caller must say so via the wildcard scope `*` on its keys,
 * never by omitting requirements: omission is how the next route registration
 * silently becomes public.
 */
export function hasRequiredScopes(grantedScopes: string[], requiredScopes: string[]): boolean {
  if (grantedScopes.includes('*')) return true;
  if (requiredScopes.length === 0) return false;
  return requiredScopes.every(scope => grantedScopes.includes(scope));
}

/**
 * Whether the loopback local-dev bypass context may satisfy a route. The
 * bypass is a dev-mode identity, not a scope: its downstream checks key on
 * `mode` (team pinning, viewer reads), so it satisfies any requirement list —
 * the guard is the bypass's own gates (local-dev mode + explicit opt-in +
 * loopback peer + loopback Host + no forwarded headers), never the scopes.
 */
export function localDevBypassSatisfies(_requiredScopes?: string[]): boolean {
  return true;
}
