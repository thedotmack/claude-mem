import { existsSync, readFileSync, realpathSync } from 'fs';
import { createRequire } from 'module';
import path from 'path';

/**
 * Completeness of a plugin root's declared dependency closure — the contract
 * `verifyCriticalModules` (src/npx-cli/install/setup-runtime.ts) asserts after
 * an install and plugin/scripts/version-check.js (`findMissingDependencies`)
 * applies at Setup. version-check.js is standalone JS run by the host's node,
 * so it cannot import this; keep the two in lockstep.
 *
 * Presence is checked by statting `<root>/node_modules/<dep>/package.json`,
 * never by require.resolve: Node's lookup walks every ancestor directory and
 * the global folders, so a copy above the plugin root would report a gutted
 * tree as complete (gh #3872 review). Also resolve runtime entry points and
 * zod exports inside the package, excluding CLI-only and grammar packages.
 */
const ZOD_REQUIRED_SUBPATHS = ['zod/v3', 'zod/v4', 'zod/v4-mini'] as const;

function realpathOrSelf(candidatePath: string): string {
  try {
    return realpathSync(candidatePath);
  } catch {
    return candidatePath;
  }
}

function isInsideDir(candidatePath: string, dirPath: string): boolean {
  const rel = path.relative(dirPath, candidatePath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * The declared dependencies of `pluginRoot` that its own node_modules does not
 * provide; empty when the closure is complete. A root with no readable
 * package.json or no declared dependencies is complete by definition.
 */
export function findMissingPluginDependencies(pluginRoot: string): string[] {
  let declared: string[];
  try {
    const manifest = JSON.parse(readFileSync(path.join(pluginRoot, 'package.json'), 'utf-8')) as { dependencies?: Record<string, string> };
    declared = Object.keys(manifest?.dependencies ?? {});
  } catch {
    return [];
  }
  if (declared.length === 0) return [];

  const nodeModulesPath = path.join(pluginRoot, 'node_modules');
  const missing = declared.filter(dep => !existsSync(path.join(nodeModulesPath, ...dep.split('/'), 'package.json')));

  // Reject partial JS packages and ancestor fallbacks. Compare real paths
  // on both sides for Bun's linked store. Bin-only and grammar packages
  // do not necessarily expose a JS entry point.
  const requireFromPlugin = createRequire(path.join(nodeModulesPath, 'noop.js'));
  for (const specifier of [...ZOD_REQUIRED_SUBPATHS, 'sharp', 'better-auth', '@better-auth/api-key', 'shell-quote']) {
    const name = specifier.startsWith('zod/') ? 'zod' : specifier;
    if (!declared.includes(name) || missing.includes(name)) continue;
    const packageDir = realpathOrSelf(path.join(nodeModulesPath, ...name.split('/')));
    try {
      const resolved = requireFromPlugin.resolve(specifier, { paths: [nodeModulesPath] });
      if (!isInsideDir(realpathOrSelf(resolved), packageDir)) missing.push(specifier);
    } catch {
      missing.push(specifier);
    }
  }
  return missing;
}
