import { join } from 'node:path';
import { writeSync } from 'node:fs';
import { dataDir, readYear } from './review.mjs';
import announcement from './announcement.cjs';

// Use the same privacy exclusions and definition of a day as the recap.
// No titles, prompt text, project names, or account state leave the renderer.
const root = dataDir();
const path = join(root, 'claude-mem.db');
const now = Number(process.argv[2]);
const [, , , token, key, mode] = process.argv;
// Only the text hook has a pipe. Its deadline can close the reader first.
const onEligible = mode === 'text' ? () => {
  if (announcement.statsKey(root) === key) writeSync(1, '1');
} : undefined;
let view, status;
const onFailure = code => { status = code; };
try {
  // Never attach an earlier snapshot to a changed file. A subsequent
  // eligible hook can scan again without holding up this session.
  const snapshot = readYear(path, now, { titles: false, cloud: 'none', onEligible, onFailure }).views.standard;
  if (announcement.statsKey(root) === key) view = snapshot;
} catch (error) {
  // Keep the eligibility byte separate. Never send SQLite or filesystem errors through a pipe.
  process.exitCode = status ?? announcement.statsCode(error, true);
} finally {
  // This helper can outlive the hook that launched it.
  announcement.finishStats(root, now, token, key, view);
}
