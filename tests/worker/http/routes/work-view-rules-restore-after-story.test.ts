// My Rules' Undo on Dismissed (restore-suggestion) puts a rejected rule back in Suggestions from its own saved row
// (my-rules.mjs restoredSuggestionRowFields): with its words, when, scope and source, even after the story step
// (request-progress SKILL.md section 5) or a later owner-goals save (save_goals.py save_rules) left it out.
import { afterEach, beforeEach, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import express from 'express';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Server } from 'node:http';
import { WorkViewRoutes } from '../../../../src/services/worker/http/routes/WorkViewRoutes.js';
import { ruleIdForPreference } from '../../../../src/services/work-view/my-rules.mjs';
import { runCli } from '../../../../src/services/work-view/request-groups.mjs';
import { ModeManager } from '../../../../src/services/domain/ModeManager.js';
import { scratchDir } from '../../../helpers/scratch-dir.js';

const REJECTED = 'Explain every finding as a slide deck.';
const REJECTED_ID = ruleIdForPreference(REJECTED);
const OWNER_GOALS_RULE = 'Ask before deleting a branch that has no pull request.';
const OWNER_GOALS_ID = ruleIdForPreference(OWNER_GOALS_RULE, { when: 'cleaning up branches' });
const KEPT = 'Say which file a change lives in.';

let directory: string;
let ledgerDir: string;
let source: Database;
let routes: WorkViewRoutes;
let server: Server;
let origin: string;

beforeEach(async () => {
  // Writing RULES-AND-TOOLS.md renders the active mode's legend (as work-view-rules-routes.test.ts loads it).
  ModeManager.getInstance().loadMode('code');
  directory = scratchDir('rules-restore-after-story');
  const databasePath = join(directory, 'source.db');
  source = new Database(databasePath);
  source.exec('PRAGMA journal_mode=WAL');
  source.exec('CREATE TABLE work_state_entries (id INTEGER PRIMARY KEY, project TEXT, list_name TEXT, fields TEXT, created_at_epoch INTEGER)');
  let nextId = 1;
  ledgerDir = join(directory, 'work-view');
  mkdirSync(ledgerDir);
  writeFileSync(join(ledgerDir, 'story.json'), JSON.stringify({
    narrative: 'Two requests shipped.', writtenAt: '2026-11-20T09:00:00.000Z',
    preferences: [
      { preference: REJECTED, kind: 'directive', supportCount: 3, quotes: [{ quote: 'make it a deck', at: '2026-11-19T10:00:00Z' }] },
      { preference: OWNER_GOALS_RULE, when: 'cleaning up branches', kind: 'directive', supportCount: 2, quotes: [{ quote: 'ask me before you delete it', at: '2026-11-18T10:00:00Z' }], source: 'owner-goals' },
    ],
  }));
  routes = new WorkViewRoutes({
    databasePath, reviewPath: join(directory, 'review.db'), pollIntervalMs: 20, humanCopy: null, ledgerDir,
    homeProject: 'home', rulesFilePath: join(directory, 'MY-RULES.md'), claudeInstructionsPath: join(directory, 'claude', 'CLAUDE.md'),
    appendWorkStateEntry: ({ project, listName, fields }) => {
      source.prepare('INSERT INTO work_state_entries VALUES (?, ?, ?, ?, ?)').run(nextId++, project, listName, JSON.stringify(fields), Date.now() + nextId);
    },
  });
  const app = express();
  app.use(express.json());
  routes.setupRoutes(app);
  await new Promise<void>(resolveListening => { server = app.listen(0, '127.0.0.1', resolveListening); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  origin = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  routes.close();
  await new Promise<void>((resolveClosed, reject) => server.close(error => error ? reject(error) : resolveClosed()));
  source.close();
  rmSync(directory, { recursive: true, force: true });
});

const snapshot = async () => (await fetch(`${origin}/api/work-view`)).json();
const saveRule = (body: unknown) => fetch(`${origin}/api/work-view/rules`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body),
});
const ruleById = (view: any, id: string) => view.rules.find((rule: any) => rule.ruleId === id);
const storyPreferences = () => JSON.parse(readFileSync(join(ledgerDir, 'story.json'), 'utf8')).preferences.map((preference: { preference: string }) => preference.preference);

it('Undo on Dismissed puts a rejected rule back in Suggestions with its words after a story that left it out', async () => {
  expect((await saveRule({ action: 'dismiss', ruleId: REJECTED_ID })).status).toBe(200);
  // The story step leaves the rejected rule out of its preferences; record-story keeps only owner-goals' own.
  const answer = join(directory, 'story-answer.json');
  const kept = { preference: KEPT, kind: 'directive', supportCount: 2, quotes: [{ quote: 'say which file', at: '2026-11-18T10:00:00Z' }] };
  const file = join(ledgerDir, 'story.json');
  const previous = JSON.parse(readFileSync(file, 'utf8'));
  previous.preferences.push(kept);
  writeFileSync(file, JSON.stringify(previous));
  // Without any reviewed conversations only existing evidence can carry forward.
  writeFileSync(answer, JSON.stringify({ narrative: 'Three requests shipped.', preferences: [kept,
    { ...kept, preference: 'Invented.', quotes: [{ quote: 'Never mentioned.' }] }] }));
  runCli(['record-story', answer], { dir: ledgerDir, database: source, now: Date.parse('2026-11-28T09:00:00Z'), print: () => {}, localDeviceId: '' });
  expect(storyPreferences()).toEqual([KEPT, OWNER_GOALS_RULE]);
  // Its saved row keeps it whole: still listed as rejected, with its words.
  expect(ruleById(await snapshot(), REJECTED_ID)).toMatchObject({ status: 'dismissed', then: REJECTED });
  expect((await saveRule({ action: 'restore-suggestion', ruleId: REJECTED_ID })).status).toBe(200);
  // Back with its words, scope and source; the story no longer supplies evidence, so it reads as said once, unquoted.
  expect(ruleById(await snapshot(), REJECTED_ID)).toMatchObject({
    status: 'suggested', setBy: 'learned', then: REJECTED, when: '', scopeId: 'everywhere', source: 'request-progress', timesSeen: 1, quotes: [],
  });
});

it('Undo on Dismissed puts back an owner-goals rule a later owner-goals save replaced, with its when', async () => {
  expect((await saveRule({ action: 'dismiss', ruleId: OWNER_GOALS_ID })).status).toBe(200);
  // A later owner-goals run, told to leave the rejected rule out, replaces every rule an earlier save put in the story.
  const python = spawnSync('python3', ['-c', `import importlib.util, sys
spec = importlib.util.spec_from_file_location('goals', sys.argv[1])
module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
module.save_rules(sys.argv[2], [module.rule_preference({'then': 'Keep every quote.', 'when': '', 'evidence': [{'at': '2026-11-27 11:00', 'quote': 'keep every quote'}]})])`,
  resolve(import.meta.dir, '../../../../plugin/skills/owner-goals/scripts/save_goals.py'), ledgerDir], { encoding: 'utf8' });
  expect(python.status, python.stderr).toBe(0);
  expect(storyPreferences()).toEqual([REJECTED, 'Keep every quote.']);
  expect((await saveRule({ action: 'restore-suggestion', ruleId: OWNER_GOALS_ID })).status).toBe(200);
  expect(ruleById(await snapshot(), OWNER_GOALS_ID)).toMatchObject({
    status: 'suggested', setBy: 'learned', then: OWNER_GOALS_RULE, when: 'cleaning up branches', source: 'owner-goals', quotes: [],
  });
});

it('a story that still lists a restored rule supplies its evidence again', async () => {
  expect((await saveRule({ action: 'dismiss', ruleId: REJECTED_ID })).status).toBe(200);
  expect((await saveRule({ action: 'restore-suggestion', ruleId: REJECTED_ID })).status).toBe(200);
  expect(ruleById(await snapshot(), REJECTED_ID)).toMatchObject({ status: 'suggested', then: REJECTED, timesSeen: 3, quotes: [{ quote: 'make it a deck' }] });
});
