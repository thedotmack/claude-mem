import { join } from 'node:path';
import { statSync } from 'node:fs';
import { dataDir, readYear } from './review.mjs';
import announcement from './announcement.cjs';

// Use the same privacy exclusions and definition of a day as the recap.
// No titles, prompt text, project names, or account state leave the renderer.
const root = dataDir();
const path = join(root, 'claude-mem.db');
const { dev, ino } = statSync(path);
const now = Number(process.argv[2]);
const view = readYear(path, now, { titles: false, cloud: 'none' }).views.standard;
announcement.ledger(root, db => {
  db.run('INSERT OR REPLACE INTO stats VALUES (1, ?, ?, ?, ?, ?)',
    now, dev + ':' + ino, view.total, view.active, Number(!!view.style));
});
