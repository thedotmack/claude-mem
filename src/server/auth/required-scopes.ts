// SPDX-License-Identifier: Apache-2.0

/**
 * The one scope-admission rule for API keys in both server runtimes
 * (sqlite + postgres).
 *
 * A wildcard (`*`) key passes every route. Any other key must hold every
 * required scope, and an empty requirement list admits no other key: a route
 * that forgets to declare its scopes stays closed instead of silently opening
 * to every key. The loopback local-dev bypass never reaches this rule; it is
 * gated by its own checks in the auth middleware.
 */
export function hasRequiredScopes(grantedScopes: string[], requiredScopes: string[]): boolean {
  if (grantedScopes.includes('*')) return true;
  if (requiredScopes.length === 0) return false;
  return requiredScopes.every(scope => grantedScopes.includes(scope));
}
