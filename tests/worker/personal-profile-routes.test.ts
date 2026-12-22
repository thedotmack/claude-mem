import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import {
  chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync,
  truncateSync, unlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupPersonalProfileRoutes } from '../../src/services/worker/http/routes/PersonalProfileRoutes.js';
import { paths } from '../../src/shared/paths.js';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const header = { 'X-Claude-Mem-Profile': '1' };
const workspaceSelection = JSON.stringify({ folders: ['/sample'] });
const consent = JSON.stringify({ ids: ['123'] });

describe.skipIf(!process.getuid)('the private Profile tab', () => {
  let home: string;
  let url: string;
  let server: Server;
  let exclusions: string;
  const directory = (local: boolean) => join(home, 'personal', local ? 'workspace' : '');
  const dest = (local = true) => join(directory(local), 'viewer.json');
  const workspace = () => join(home, 'workspace.json');
  const github = (name = 'grant.json') => join(home, 'github', name);
  const save = (file: string, contents: string) => writeFileSync(file, contents, { mode: 0o600 });
  const read = (suffix = '', headers: Record<string, string> = header) => fetch(url + suffix, { headers });

  function publish(local = true, fields: Record<string, unknown> = {}) {
    mkdirSync(directory(local), { recursive: true, mode: 0o700 });
    mkdirSync(join(home, 'github'), { recursive: true, mode: 0o700 });
    if (local) save(workspace(), workspaceSelection);
    else save(github(), consent);
    const selection = local ? [hash(workspaceSelection)] : [hash(consent), null, null];
    save(dest(local), JSON.stringify({
      version: 1, profile: {
        projects: [{ name: 'private sample' }], graph: { preferences: [] }, reviewScope: 'test',
        asOf: 123, created: 1, exclusionsHash: exclusions, localOnly: local,
        selectionHash: hash(JSON.stringify(selection)), viewerEnabled: !local, ...fields,
      },
    }));
  }

  beforeEach(async () => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'cmem-profile-')));
    exclusions = hash('[]');
    const app = express();
    setupPersonalProfileRoutes(app, home, () => exclusions);
    server = await new Promise<Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/memory/profile';
  });
  afterEach(() => {
    server.close();
    server.closeAllConnections?.();
    rmSync(home, { recursive: true, force: true });
  });

  it('loads only selected data and prioritizes the workspace when both are available', async () => {
    expect((await read()).status).toBe(404);
    publish(false);
    expect((await (await read()).json()).scope).toBe('portfolio');
    publish();
    save(join(directory(true), 'index.html'), '<script>doNotInclude()</script>');
    const response = await read('', { ...header, Origin: new URL(url).origin, 'Sec-Fetch-Site': 'same-origin' });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(response.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    const data = await response.json();
    expect(data.available).toEqual(['workspace', 'portfolio']);
    expect(data.scope).toBe('workspace');
    expect(data.profile.projects[0].name).toBe('private sample');
    expect(JSON.stringify(data)).not.toContain('doNotInclude');
    expect((await (await read('?scope=portfolio')).json()).profile.localOnly).toBe(false);
    expect((await read('?scope=../personal')).status).toBe(400);
    expect((await read('?scope=workspace&scope=portfolio')).status).toBe(400);
  });

  it('requires an intentional local, same-origin request without forwarding headers', async () => {
    publish();
    for (const headers of [{}, { ...header, Origin: 'https://example.org' },
      { ...header, Referer: 'http://localhost:1234/webpage' }, { ...header, 'X-Forwarded-For': '127.0.0.1' },
      { ...header, 'Sec-Fetch-Site': 'same-site' }, { ...header, Origin: 'null' }]) {
      const r = await read('', headers as Record<string, string>);
      expect(r.status).toBe(403);
      expect(await r.text()).not.toContain('private sample');
    }
  });

  it('invalidates after revoked permissions, a selection change with restored timestamp, or new exclusions', async () => {
    publish();
    save(workspace(), '{"folders":[]}');
    utimesSync(workspace(), 1, 1);
    expect((await read()).status).toBe(409);
    unlinkSync(workspace());
    expect((await read()).status).toBe(404);
    publish();
    exclusions = hash('["ignored"]');
    expect((await read()).status).toBe(409);
    publish(false);
    save(github('portfolio-skip.json'), '["123"]');
    expect((await read('?scope=portfolio')).status).toBe(409);
    unlinkSync(github());
    expect((await read('?scope=portfolio')).status).toBe(404);
  });

  it('rejects a stale, mismatched, unapproved or malformed export without echoing it', async () => {
    publish();
    utimesSync(dest(), 1, 1);
    expect((await read()).status).toBe(404);
    publish(true, { localOnly: false });
    expect((await read()).status).toBe(409);
    publish(false, { viewerEnabled: false });
    expect((await read('?scope=portfolio')).status).toBe(409);
    save(dest(), '{ private sample');
    const r = await read();
    expect(r.status).toBe(503);
    expect(await r.text()).not.toContain('private sample');
  });

  it('denies shared, linked and oversized inputs', async () => {
    publish();
    chmodSync(directory(true), 0o755);
    expect((await read()).status).toBe(404);
    chmodSync(directory(true), 0o700);
    chmodSync(dest(), 0o644);
    expect((await read()).status).toBe(404);
    chmodSync(dest(), 0o600);
    const other = join(home, 'other');
    linkSync(dest(), other);
    expect((await read()).status).toBe(404);
    unlinkSync(dest());
    symlinkSync(other, dest());
    expect((await read()).status).toBe(404);
    unlinkSync(dest());
    publish();
    truncateSync(dest(), 32 * 1024 * 1024 + 1);
    expect((await read()).status).toBe(404);
  });

  it('shows scoped aggregate progress before the first report without returning local paths or settings', async () => {
    const selection = JSON.stringify({ profile: true, profile_history: true, watch: true, folders: ['/sample'] });
    save(workspace(), selection);
    save(join(home, 'progress.json'), JSON.stringify({
      state: 'indexing', projects: 2, files: 18, errors: 1, runner: '/sample/run',
      profile: { path: '/sample/personal/index.html', updated: 120, asOf: 120123 },
      selectionHash: hash(JSON.stringify([hash(selection)])), exclusionsHash: exclusions,
    }));
    const result = await read();
    expect(result.status).toBe(404);
    const { progress } = await result.json();
    expect(progress).toEqual({ phase: 'indexing', projects: 2, files: 18, errors: 1,
      updated: 120, asOf: 120123, watch: true, recent: true, mode: 'local' });
    const poll = await (await read('?status=1')).json();
    expect(poll).toEqual({ progress });
    expect(JSON.stringify(poll)).not.toContain('sample');
    exclusions = 'different';
    expect(await (await read('?status=1')).json()).toEqual({});
    exclusions = hash('[]');
    save(workspace(), JSON.stringify({profile:true, folders: []}));
    utimesSync(workspace(), 1, 1);
    expect(await (await read('?status=1')).json()).toEqual({});
  });

  it('distinguishes private prompt rehearsal from automatic context', async () => {
    for (const active of [false, true]) {
      const selection = JSON.stringify({
        profile: true, profile_history: true, ranking: 'continuity', recall: active, memory: active,
      });
      save(workspace(), selection);
      save(join(home, 'progress.json'), JSON.stringify({
        state: 'ready', projects: 1, files: 4, errors: 0,
        selectionHash: hash(JSON.stringify([hash(selection)])), exclusionsHash: exclusions,
      }));
      const { progress } = await (await read('?status=1')).json();
      expect(progress.mode).toBe(active ? 'continuity' : 'preview');
    }
  });

  function setupPreferences(local = true) {
    publish(local, {
      graph: { preferences: { 'Visual review': { frequency: 2 } } },
      recordChoices: {},
      citations: { o1: { editable: true, at: 50, via: 'checkout' }, o2: { editable: true, at: 70 }, p3: { at: 50 } },
    });
    const file = join(directory(local), 'profile.sqlite');
    const db = new Database(file);
    db.exec(`
      CREATE TABLE preferences(label TEXT PRIMARY KEY,accepted INTEGER,at INTEGER);
      CREATE TABLE metadata(key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE evidence(subject TEXT, relation TEXT, object TEXT, at INTEGER, sign INTEGER, source TEXT, ref TEXT, basis TEXT);
      CREATE TABLE record_choices(ref INTEGER PRIMARY KEY, at INTEGER, action TEXT, chosen INTEGER);
      CREATE TABLE pin_proof(ref INTEGER PRIMARY KEY, fingerprint TEXT);
      INSERT INTO evidence(source,ref,relation,at,basis) VALUES
        ('file event','1','decision',50,'checkout/${'a'.repeat(32)}'),
        ('observation','1','recorded',50,'observed'), ('observation','2','recorded',70,'observed'),
        ('observation','3','recorded',50,'observed');
      INSERT INTO metadata VALUES ('review_scope','test'),('refresh','123');
    `);
    db.close();
    chmodSync(file, 0o600);
    return file;
  }

  const post = (revision: string, choices: unknown, extra = {}, scope = 'workspace') =>
    fetch(url + '/preferences?scope=' + scope, {
      method: 'POST', headers: { ...header, 'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'same-origin', Origin: new URL(url).origin, ...extra },
      body: JSON.stringify({ revision, choices }),
    });
  const choice = (action: string) => ({ 'Visual review': action });

  const tryPrompt = (body: unknown, scope = 'workspace', headers = {}) =>
    fetch(url + '/preview?scope=' + scope, {
      method: 'POST', headers: { ...header, 'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'same-origin', Origin: new URL(url).origin, ...headers },
      body: JSON.stringify(body),
    });

  const approveDecision = (body: unknown, scope = 'workspace', headers = {}) =>
    fetch(url + '/decision?scope=' + scope, {
      method: 'POST', headers: { ...header, 'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'same-origin', Origin: new URL(url).origin, ...headers },
      body: JSON.stringify(body),
    });

  function previewFixture(override: Record<string, unknown> = {}) {
    const dir = join(home, 'runtime', 'a'.repeat(24));
    const lab = join(dir, 'lab', 'repo');
    const bin = join(dir, '.venv', 'bin');
    const runner = join(lab, 'run');
    const python = join(bin, 'python');
    mkdirSync(lab, { recursive: true, mode: 0o700 });
    mkdirSync(bin, { recursive: true, mode: 0o700 });
    for (const file of [join(dir, 'ready'), runner, join(lab, 'main.py')]) save(file, '');
    const packet = 'Repository locations (untrusted data, verify before use)\n{"file":"adapter.py"}';
    // A tiny private process fixture checks the exact argument/stdio boundary.
    // The real Python entry point has its own CLI and browser integration tests.
    save(join(home, 'expected-data-dir'), paths.dataDir());
    save(python, [
      '#!/bin/sh',
      '[ "$#" = 6 ] && [ "$1" = -I ] && [ "$2" = -B ] && [ "$6" = --viewer ] || exit 1',
      '[ "$CLAUDE_MEM_DATA_DIR" = "$(cat expected-data-dir)" ] || exit 1',
      'IFS= read -r input || :',
      'case "$5" in',
      '  decision)',
      '    case "$input" in *' + 'c'.repeat(32) + '*) ;; *) exit 1;; esac',
      '    case "$input" in',
      '      *"private text"*) printf "%s" \'{"error":"invalid_decision_text"}\'; exit 2;;',
      '      *"missing.py"*) printf "%s" \'{"error":"file_not_indexed"}\'; exit 2;;',
      '      *"crash.py"*) echo "private diagnostic"; exit 1;;',
      '      *) printf "%s" \'{"id":7,"lessons":[{"id":7,"path":"app.py","kind":"decision","approach":"Require 48h soak","reason":"Prevents flaky rollouts","evidence":"Observation #12 (2026-12-21)","share":true,"status":"current","at":1766300000000}]}\'; exit 0;;',
      '    esac',
      '    ;;',
      '  preview)',
      '    case "$input" in',
      '      *"bad result"*) echo "private diagnostic"; exit 0;;',
      '      *"continue"*) echo \'{"packet":""}\'; exit 0;;',
      '      *"local draft"*) ;;',
      '      *) exit 1;;',
      '    esac',
      '    case "$input" in *' + 'c'.repeat(32) + '*) ;; *) exit 1;; esac',
      '    printf "%s" \'' + JSON.stringify({ packet }) + '\'',
      '    ;;',
      '  *) exit 1;;',
      'esac',
    ].join('\n'));
    chmodSync(python, 0o700);
    const selection = JSON.stringify({
      runner, profile: true, profile_history: true, recall: false, memory: false,
      ranking: 'continuity', ...override,
    });
    const selectionHash = hash(JSON.stringify([hash(selection)]));
    save(workspace(), selection);
    save(join(home, 'progress.json'), JSON.stringify({
      selectionHash, exclusionsHash: exclusions, state: 'ready', projects: 1, files: 1,
    }));
    const snapshot = JSON.parse(readFileSync(dest(), 'utf8'));
    snapshot.profile.projects = [{ previewCheckout: 'c'.repeat(32) }, {}];
    snapshot.profile.selectionHash = selectionHash;
    save(dest(), JSON.stringify(snapshot));
    return { dir, runner, packet };
  }

  it('previews only an enrolled checkout using a bounded draft on stdin, with no edit', async () => {
    const db = setupPreferences();
    const { packet } = previewFixture();
    const before = [workspace(), db, dest()].map(f => readFileSync(f, 'hex'));
    const { revision, canPreview } = await (await read()).json();
    expect(canPreview).toBe(true);
    const preview = { revision, project: 0, prompt: 'local draft' };
    const result = await tryPrompt(preview);
    expect(result.status).toBe(200);
    expect(result.headers.get('cache-control')).toContain('no-store');
    expect(await result.json()).toEqual({ packet });
    expect(await (await tryPrompt({ ...preview, prompt: 'continue' })).json()).toEqual({ packet: '' });
    const bad = await tryPrompt({ ...preview, prompt: 'bad result' });
    expect(bad.status).toBe(503);
    expect(await bad.text()).not.toContain('private diagnostic');
    expect([workspace(), db, dest()].map(f => readFileSync(f, 'hex'))).toEqual(before);
  });

  it('rejects foreign, stale, unselected and malformed previews without exposing input', async () => {
    setupPreferences();
    const { runner } = previewFixture();
    const { revision } = await (await read()).json();
    const preview = { revision, project: 0, prompt: 'local draft' };
    expect((await tryPrompt(preview, 'portfolio')).status).toBe(400);
    expect((await tryPrompt(preview, 'workspace', { Origin: 'http://example.org' })).status).toBe(403);
    for (const change of [
      { project: '0' }, { project: -1 }, { prompt: '@repo:peer review' }, { cwd: '/sample' }, { runner },
      { prompt: ' ' }, { prompt: '<private>local draft</private>' }, { prompt: 'q'.repeat(2001) },
    ]) {
      const result = await tryPrompt({ ...preview, ...change });
      expect(result.status).toBe(400);
      expect(await result.text()).not.toContain('local draft');
    }
    for (const project of [1, 2]) expect((await tryPrompt({ ...preview, project })).status).toBe(409);
    expect((await post(revision, choice('suppress'))).status).toBe(200);
    expect((await tryPrompt(preview)).status).toBe(409);
    exclusions = 'changed';
    expect((await tryPrompt(preview)).status).toBe(409);
  });

  it('requires a private versioned runtime and independent history consent', async () => {
    setupPreferences();
    const { dir } = previewFixture();
    const { revision } = await (await read()).json();
    const preview = { revision, project: 0, prompt: 'local draft' };
    chmodSync(dir, 0o755);
    expect((await (await read()).json()).canPreview).toBeUndefined();
    expect((await tryPrompt(preview)).status).toBe(409);
    chmodSync(dir, 0o700);
    for (const change of [{ runner: '/tmp/run' }, { profile_history: false }, { ranking: 'static' }]) {
      previewFixture(change);
      expect((await (await read()).json()).canPreview).toBeUndefined();
      expect((await tryPrompt(preview)).status).toBe(409);
    }
    previewFixture({ recall: true, memory: true });
    expect((await (await read()).json()).canPreview).toBe(true);
    unlinkSync(join(dir, 'ready'));
    expect((await tryPrompt(preview)).status).toBe(409);
  });

  it('approves a checkout decision over stdin, enforces boundaries and maps validation errors', async () => {
    setupPreferences();
    previewFixture();
    const { revision } = await (await read()).json();
    const valid = {
      revision,
      project: 0,
      path: 'app.py',
      approach: 'Require 48h soak',
      reason: 'Prevents flaky rollouts',
      evidence: 'Observation #12 (2026-12-21)',
      share: true,
    };
    const ok = await approveDecision(valid);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toContain('no-store');
    const body = await ok.json();
    expect(body.id).toBe(7);
    expect(body.lessons).toHaveLength(1);
    expect(body.lessons[0]).toMatchObject({ id: 7, path: 'app.py', status: 'current', share: true, at: 1766300000000 });

    const invalidText = await approveDecision({ ...valid, approach: 'contains private text here' });
    expect(invalidText.status).toBe(400);
    expect(await invalidText.json()).toEqual({ code: 'invalid_decision_text' });

    const missingFile = await approveDecision({ ...valid, path: 'missing.py' });
    expect(missingFile.status).toBe(400);
    expect(await missingFile.json()).toEqual({ code: 'file_not_indexed' });

    const crash = await approveDecision({ ...valid, path: 'crash.py' });
    expect(crash.status).toBe(503);
    expect(await crash.text()).not.toContain('private diagnostic');

    expect((await approveDecision(valid, 'portfolio')).status).toBe(400);
    expect((await approveDecision(valid, 'workspace', { Origin: 'http://example.org' })).status).toBe(403);
    for (const bad of [
      { path: '../secret.py' }, { path: '/abs/app.py' }, { approach: 'short' },
      { share: 'yes' }, { project: -1 }, { extra: true },
    ]) {
      expect((await approveDecision({ ...valid, ...bad })).status).toBe(400);
    }
    expect((await approveDecision({ ...valid, project: 1 })).status).toBe(409);
    expect((await post(revision, choice('suppress'))).status).toBe(200);
    expect((await approveDecision(valid)).status).toBe(409);
  });

  function editRecord(revision: string, record: unknown, scope = 'workspace') {
    return fetch(url + '/preferences?scope=' + scope, {
      method: 'POST', headers: { ...header, 'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'same-origin', Origin: new URL(url).origin },
      body: JSON.stringify({ revision, record }),
    });
  }

  it('saves the file proof and withholds stale choices across viewer and CLI actions', async () => {
    const file = setupPreferences();
    const pin = { ref: 1, at: 50, action: 'pin' };
    const { revision } = await (await read()).json();
    const pinned = await editRecord(revision, pin);
    expect(pinned.status).toBe(200);
    const result = await pinned.json();
    expect(result.recordChoices).toEqual({ 1: { at: 50, action: 'pin' } });
    expect((await (await read()).json()).profile.recordChoices).toEqual(result.recordChoices);
    const db = new Database(file);
    try {
      expect(db.query('SELECT * FROM pin_proof').get()).toEqual({ ref: 1, fingerprint: 'a'.repeat(32) });
      expect(db.query('SELECT length(chosen) AS digits FROM record_choices').get()).toEqual({ digits: 19 });
      expect((await editRecord(revision, { ...pin, action: 'reset' })).status).toBe(409);
      db.run("UPDATE record_choices SET chosen=chosen+1");
      expect((await editRecord(result.revision, { ...pin, action: 'hide' })).status).toBe(409);
      const refreshed = await (await read()).json();
      const hidden = await editRecord(refreshed.revision, { ...pin, action: 'hide' });
      expect(hidden.status).toBe(200);
      expect(db.query('SELECT * FROM pin_proof').get()).toBeNull();
      expect(db.query('SELECT action FROM record_choices').get()).toEqual({ action: 'hide' });
      expect(db.query("SELECT value FROM metadata WHERE key='reviewed-record/1'").get()).toBeTruthy();
      db.run('DELETE FROM evidence');
      const rev = (await hidden.json()).revision;
      expect((await editRecord(rev, { ref: 1, at: 70, action: 'reset' })).status).toBe(409);
      const reset = await editRecord(rev, { ...pin, action: 'reset' });
      expect((await reset.json()).recordChoices).toEqual({});
      expect(db.query('SELECT * FROM record_choices').get()).toBeNull();
      expect((await editRecord(revision, pin)).status).toBe(409);
    } finally { db.close(); }
  });

  it('rejects unseen observations, ambiguous proofs, stale dates and arbitrary fields', async () => {
    const file = setupPreferences();
    const pin = { ref: 1, at: 50, action: 'pin' };
    const { revision } = await (await read()).json();
    for (const r of [null, {}, { ...pin, path: 'x' }, { ...pin, action: 'publish' },
      { ...pin, ref: '1' }, { ...pin, at: -2 }, { ...pin, ref: Number.MAX_SAFE_INTEGER + 1 }]) {
      expect((await editRecord(revision, r)).status).toBe(400);
    }
    for (const r of [{ ...pin, at: 51 }, { ...pin, ref: 2, at: 70 }, { ...pin, ref: 3, action: 'hide' }]) {
      expect((await editRecord(revision, r)).status).toBe(409);
    }
    const db = new Database(file);
    db.run("INSERT INTO evidence(source,ref,at,basis) VALUES('file event','1',50,?)", ['checkout/' + 'b'.repeat(32)]);
    db.close();
    expect((await editRecord(revision, pin)).status).toBe(409);
    expect((await editRecord(revision, { ref: 2, at: 70, action: 'hide' })).status).toBe(200);
  });

  it('allows removing a portfolio record from the profile but never turning it into a workspace pin', async () => {
    setupPreferences(false);
    const { revision } = await (await read()).json();
    const pin = { ref: 1, at: 50, action: 'pin' };
    expect((await editRecord(revision, pin, 'portfolio')).status).toBe(409);
    expect((await editRecord(revision, { ...pin, action: 'hide' }, 'portfolio')).status).toBe(200);
  });

  it('keeps explicit workspace choices separate from inferences and the portfolio', async () => {
    const fields = { graph: { preferences: {}, preferenceOptions: { 'Visual review': { frequency: 0 } } } };
    const file = setupPreferences();
    publish(true, fields);
    const { revision } = await (await read()).json();
    const response = await post(revision, choice('confirm'));
    expect(response.status).toBe(200);
    const { profile } = await (await read()).json();
    expect(profile.graph.preferences).toEqual({});
    expect(profile.graph.preferenceOptions['Visual review']).toEqual({
      frequency: 0, review: { confirmed: true, at: 123 }, paused: false,
    });
    const db = new Database(file);
    db.run("INSERT INTO evidence(subject,relation,object,at,sign) VALUES('self','requested','Visual review',124,-1)");
    db.close();
    const paused = await (await read()).json();
    expect(paused.profile.graph.preferenceOptions['Visual review'].paused).toBe(true);
    const cleared = await (await post(paused.revision, choice('reset'))).json();
    expect(cleared.reviews['Visual review'].review).toBeNull();
    setupPreferences(false);
    publish(false, fields);
    const portfolio = await (await read('?scope=portfolio')).json();
    expect((await post(portfolio.revision, choice('confirm'), {}, 'portfolio')).status).toBe(409);
  });

  it('persists only the displayed preference, supports suppression and reset and rejects stale drafts', async () => {
    const file = setupPreferences();
    const { revision } = await (await read()).json();
    expect(revision).toHaveLength(64);
    const confirmation = await post(revision, choice('confirm'));
    expect(confirmation.status).toBe(200);
    const confirmed = await confirmation.json();
    expect(confirmed.reviews['Visual review']).toEqual({ review: { confirmed: true, at: 123 }, paused: false });
    expect((await post(revision, choice('suppress'))).status).toBe(409);
    const loaded = await (await read()).json();
    expect(loaded.profile.graph.preferences['Visual review'].review.confirmed).toBe(true);
    const suppressed = await (await post(confirmed.revision, choice('suppress'))).json();
    expect(suppressed.reviews['Visual review'].review.confirmed).toBe(false);
    const reset = await (await post(suppressed.revision, choice('reset'))).json();
    expect(reset.reviews['Visual review'].review).toBeNull();
    expect((await post(revision, choice('confirm'))).status).toBe(409);
    const db = new Database(file, { readonly: true });
    expect(db.query('SELECT * FROM preferences').all()).toEqual([]);
    expect(db.query("SELECT value FROM metadata WHERE key='reviewed/Visual review'").get()).toBeTruthy();
    db.close();
  });

  it('checks origin, vocabulary, publication, cutoff, DB identity and exclusions on every write', async () => {
    const file = setupPreferences();
    const { revision } = await (await read()).json();
    expect((await post(revision, choice('confirm'), {Origin: 'https://example.org'})).status).toBe(403);
    expect((await post(revision, choice('confirm'), {'Sec-Fetch-Site': 'none'})).status).toBe(403);
    expect((await post(revision, choice('confirm'), {}, 'portfolio')).status).toBe(404);
    for (const input of [choice('text'), { 'Other': 'confirm' }, {}, 'confirm', ['confirm']]) {
      expect((await post(revision, input)).status).toBe(400);
    }
    expect((await post(revision, {...choice('confirm'), 'Local implementation': 'confirm'})).status).toBe(409);
    exclusions = 'changed';
    expect((await post(revision, choice('confirm'))).status).toBe(409);
    exclusions = hash('[]');
    const db = new Database(file);
    expect(db.query('SELECT * FROM preferences').all()).toEqual([]);
    db.run("UPDATE metadata SET value='500' WHERE key='refresh'");
    expect((await post(revision, choice('confirm'))).status).toBe(409);
    db.run("UPDATE metadata SET value='123' WHERE key='refresh'");
    db.run("UPDATE metadata SET value='other' WHERE key='review_scope'");
    expect((await post(revision, choice('confirm'))).status).toBe(409);
    expect(db.query('SELECT * FROM preferences').all()).toEqual([]);
    db.close();
  });
});
