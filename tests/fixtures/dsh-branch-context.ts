import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import { WorkerClient } from '../../src/integrations/dsh-plugin/worker.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { FormattingService } from '../../src/services/worker/FormattingService.js';
import { SearchRoutes } from '../../src/services/worker/http/routes/SearchRoutes.js';
import { SearchManager } from '../../src/services/worker/SearchManager.js';
import { TimelineService } from '../../src/services/worker/TimelineService.js';
import { gitHeadFields } from '../../src/utils/git-head.js';

const project = 'dsh-checkout';
const cwd = join(process.env.CLAUDE_MEM_DATA_DIR!, project);
mkdirSync(cwd);
const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
const store = new SessionStore();
function record(file: string) {
  copyFileSync(join(import.meta.dir, '../../', file), join(cwd, file));
  git('add', file);
  git('-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '--no-gpg-sign', '-qm', file);
  const { branch, commitSha } = gitHeadFields(cwd);
  assert(commitSha);
  const session = store.createSDKSession(file, project, file);
  store.updateMemorySessionId(session, commitSha);
  store.storeObservations(commitSha, project, [{
    branch, commit_sha: commitSha, title: file, type: 'change', subtitle: null, narrative: null,
    facts: [], concepts: ['what-changed'], files_read: [], files_modified: [file],
  }], null);
}
record('README.md');
git('switch', '-qc', 'feature');
record('AGENTS.md');

ModeManager.getInstance().loadMode('code');
const app = express();
const manager = new SearchManager(new SessionSearch(store.db), store, null, new FormattingService(), new TimelineService());
new SearchRoutes(manager).setupRoutes(app);
const server = app.listen(0, '127.0.0.1');
try {
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const worker = new WorkerClient({ baseUrl: `http://127.0.0.1:${address.port}`, timeoutMs: 5000 });
  assert.match(await worker.context({ cwd }), /AGENTS\.md/);
  git('switch', '-q', 'main');
  for (const request of [{ cwd }, { cwd, projects: project }]) {
    const main = await worker.context(request);
    assert.match(main, /README\.md/);
    assert.doesNotMatch(main, /AGENTS\.md/);
  }
  process.env.CLAUDE_MEM_BRANCH_SCOPED_MEMORY = 'false';
  assert.match(await worker.context({ cwd }), /AGENTS\.md/);
} finally {
  server.close();
  store.close();
}
