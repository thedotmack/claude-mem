import { readFile, writeFile } from 'node:fs/promises';

const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const release = JSON.parse(await readFile(process.argv[2], 'utf8'));
if (release.tag_name !== 'v' + version) throw new Error('Native release tag differs from npm package version');

const targets = {};
for (const target of ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64']) {
  const name = `claude-mem-${version}-${target}.tgz`;
  const asset = release.assets.find(asset => asset.name === name);
  if (asset?.label !== `Library producer ${target} (${process.env.GITHUB_SHA})` || asset.state !== 'uploaded' || !/^sha256:[0-9a-f]{64}$/.test(asset.digest) || !Number.isSafeInteger(asset.size) || asset.size <= 0) {
    throw new Error('Missing verified native release asset ' + name);
  }
  targets[target] = { sha256: asset.digest.slice(7), size: asset.size };
}
await writeFile('plugin/library-distributions.json', JSON.stringify({ version, targets }, null, 2) + '\n');
