import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { dataDir } from './review.mjs';
import announcement from './announcement.cjs';

// Detached from the hook. The panel can request just three fixed actions.
// No argument becomes a command, path, or URL.
const post = announcement.campaign();
if (process.platform === 'darwin' && post) {
  const [host, command, headline, summary, compact] = process.argv.slice(2);
  const root = dataDir();
  const active = () => announcement.ledger(root, db =>
    !db.query("SELECT 1 FROM events WHERE kind='stop'").get());
  if (active()) {
    const response = spawnSync('/usr/bin/osascript',
      ['-l', 'JavaScript', join(import.meta.dir, 'desktop-panel.js'), host, command, headline, summary, compact],
      { encoding: 'utf8', timeout: 36000, stdio: ['ignore', 'pipe', 'ignore'] });
    if (response.status === 0 && active() && announcement.campaign() === post) {
      const choice = response.stdout.trim();
      if (choice === 'thread') {
        spawnSync('/usr/bin/open', [post], { stdio: 'ignore', timeout: 5500 });
      }
      if (choice === 'dismiss') announcement.stop(root);
      if (choice === 'open') {
        spawnSync(process.execPath, ['--no-env-file', join(import.meta.dir, 'open.cjs')], {
          cwd: import.meta.dir, stdio: 'ignore', timeout: 40000, env: { ...process.env, BUN: process.execPath },
        });
      }
    }
  }
}
