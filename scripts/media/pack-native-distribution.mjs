// npm's portable distribution and its public CLI are the base for each native
// archive. Keep the large, OS-specific payload out of git and off other hosts.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const output = resolve(process.argv[2] ?? 'releases/native');
mkdirSync(output, { recursive: true });
const temporary = mkdtempSync(join(tmpdir(), 'cmem-native-pack-'));
try {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  execFileSync(npm, ['pack', '--silent', '--ignore-scripts', '--pack-destination', temporary], {
    cwd: repo, stdio: 'inherit', shell: process.platform === 'win32',
  });
  const packed = readdirSync(temporary).find(name => name.endsWith('.tgz'));
  execFileSync('tar', ['-xzf', join(temporary, packed), '-C', temporary], { stdio: 'inherit' });
  const root = join(temporary, 'package');
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  pkg.os = [process.platform];
  pkg.cpu = [process.arch];
  if (process.platform === 'linux') pkg.libc = ['glibc'];
  writeFileSync(join(root, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
  execFileSync(process.platform === 'win32' ? 'python' : 'python3', [
    join(repo, 'scripts/media/package-library-runtime.py'), join(root, 'plugin/library-runtime'),
  ], { stdio: 'inherit' });
  const archive = join(output, `claude-mem-${pkg.version}-${process.platform}-${process.arch}.tgz`);
  execFileSync('tar', ['-czf', archive, '-C', temporary, 'package'], { stdio: 'inherit' });
  console.log(archive);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
