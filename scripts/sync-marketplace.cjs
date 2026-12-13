#!/usr/bin/env node

const { execSync } = require('child_process');
const { existsSync, readFileSync } = require('fs');
const path = require('path');
const os = require('os');
const { mirrorDirectory } = require('./mirror-dir.cjs');

const INSTALLED_PATH = path.join(os.homedir(), '.claude', 'plugins', 'marketplaces', 'thedotmack');
const CACHE_BASE_PATH = path.join(os.homedir(), '.claude', 'plugins', 'cache', 'thedotmack', 'claude-mem');

const BASE_EXCLUDES = [
  '.git',
  'bun.lock',
  'package-lock.json',
  'scripts/package.json',
  'scripts/node_modules',
  '/services/sync-hub',
];

// Every other install path in this repo passes --ignore-scripts:
// src/npx-cli/install/setup-runtime.ts, scripts/gen-plugin-lockfile.cjs,
// scripts/build-worker-binary.js and src/npx-cli/commands/install.ts. Tree-sitter
// CLI provisioning depends on lifecycle scripts never running
// (src/services/smart-file-read/tree-sitter-cli-provision.ts), and
// scripts/check-postinstall-allowlist.js treats that flag as the runtime rule.
// A marketplace sync installs into the user's plugin tree, so it must install the
// same way or a dependency's install script runs outside the reviewed allowlist.
const BUN_INSTALL_ARGS = ['install', '--ignore-scripts'];

function bunInstallCommand() {
  return ['bun', ...BUN_INSTALL_ARGS].join(' ');
}

function getCurrentBranch() {
  try {
    if (!existsSync(path.join(INSTALLED_PATH, '.git'))) {
      return null;
    }
    return execSync('git rev-parse --abbrev-ref HEAD', {
      cwd: INSTALLED_PATH,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe']
    }).trim();
  } catch {
    return null;
  }
}

function getGitignoreExcludes(basePath) {
  const gitignorePath = path.join(basePath, '.gitignore');
  if (!existsSync(gitignorePath)) return [];

  const syncManagedFiles = new Set();

  const lines = readFileSync(gitignorePath, 'utf-8').split('\n');
  return lines
    .map(line => line.trim())
    .filter(line =>
      line &&
      !line.startsWith('#') &&
      !line.startsWith('!') &&
      !syncManagedFiles.has(line)
    );
}

function getMarketplaceExcludes(rootDir) {
  return [...BASE_EXCLUDES, ...getGitignoreExcludes(rootDir)];
}

function mirrorMarketplace(rootDir, installedPath) {
  const exclude = getMarketplaceExcludes(rootDir);
  const stats = mirrorDirectory(rootDir, installedPath, { exclude });
  // These release bundles are generated under ignored directories. Sync only
  // their explicit subtrees, keeping the rest of dist and ignored data excluded.
  for (const relativePath of ['dist/pi-extension', 'dsh/lib']) {
    const source = path.join(rootDir, relativePath);
    if (!existsSync(source)) continue;
    const bundle = mirrorDirectory(source, path.join(installedPath, relativePath), { exclude });
    for (const key of ['copied', 'metadata', 'deleted']) stats[key] += bundle[key];
  }
  return stats;
}

function getPluginVersion() {
  try {
    const pluginJsonPath = path.join(__dirname, '..', 'plugin', '.claude-plugin', 'plugin.json');
    const pluginJson = JSON.parse(readFileSync(pluginJsonPath, 'utf-8'));
    return pluginJson.version;
  } catch (error) {
    console.error('\x1b[31m%s\x1b[0m', 'Failed to read plugin version:', error.message);
    process.exit(1);
  }
}

function main() {
  const branch = getCurrentBranch();
  const isForce = process.argv.includes('--force');

  if (branch && branch !== 'main' && !isForce) {
    console.log('');
    console.log('\x1b[33m%s\x1b[0m', `WARNING: Installed plugin is on beta branch: ${branch}`);
    console.log('\x1b[33m%s\x1b[0m', 'Running sync would overwrite beta code.');
    console.log('');
    console.log('Options:');
    console.log('  1. Use the claude-mem UI on the configured worker port to update beta');
    console.log('  2. Switch to stable in UI first, then run sync');
    console.log('  3. Force sync: npm run sync-marketplace:force');
    console.log('');
    process.exit(1);
  }

  console.log('Syncing to marketplace...');
  try {
    const rootDir = path.join(__dirname, '..');

    const marketplace = mirrorMarketplace(rootDir, INSTALLED_PATH);
    console.log(`Marketplace: ${marketplace.copied} copied, ${marketplace.metadata} metadata reconciled, ${marketplace.deleted} stale removed`);

    console.log('Running bun install in marketplace...');
    execSync(bunInstallCommand(), { cwd: INSTALLED_PATH, stdio: 'inherit' });

    const version = getPluginVersion();
    const CACHE_VERSION_PATH = path.join(CACHE_BASE_PATH, version);

    const pluginDir = path.join(rootDir, 'plugin');

    console.log(`Syncing to cache folder (version ${version})...`);
    const cache = mirrorDirectory(pluginDir, CACHE_VERSION_PATH, {
      exclude: ['.git', ...getGitignoreExcludes(pluginDir)]
    });
    console.log(`Cache: ${cache.copied} copied, ${cache.metadata} metadata reconciled, ${cache.deleted} stale removed`);

    console.log(`Running bun install in cache folder (version ${version})...`);
    execSync(bunInstallCommand(), { cwd: CACHE_VERSION_PATH, stdio: 'inherit' });

    console.log('\x1b[32m%s\x1b[0m', 'Sync complete!');

  } catch (error) {
    console.error('\x1b[31m%s\x1b[0m', 'Sync failed:', error.message);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = { getGitignoreExcludes, getMarketplaceExcludes, mirrorMarketplace, BUN_INSTALL_ARGS, bunInstallCommand, INSTALLED_PATH, CACHE_BASE_PATH };
