import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { connectedAgents, createSharedBatch, createSharedEntry, focusAreaRowFields, placementRowFields, groupIdFor, foldCloudBatch, renderCloudWorkView } from '../../../src/services/work-view/cloud-renderer.js';
import { workViewRequestDetail } from '../../../src/services/work-view/overview.js';
import { WorkStateSource } from '../../../src/services/work-view/data-source.mjs';
import type { CloudWorkDocument } from '../../../src/services/work-view/cloud-renderer-core.mjs';

function batch(writer: string, batchId: string, revision: string, kind: string, key: string, value: unknown) {
  const entry = createSharedEntry({ writer, batchId, revision, kind, key, value });
  return createSharedBatch([entry], { writer, batchId }).map((row, i) => ({
    id: i + 1, list_name: row.listName, fields: row.fields, origin_device_id: writer, origin_local_id: String(i + 1),
  }));
}
function prompt(now: number, session: string, text: string, originId: number): CloudWorkDocument {
  return {
    id: String(originId), numeric_id: 9000 + originId, session_db_id: 500, kind: 'prompt', entity_rev: '1',
    origin_device_id: 'laptop', origin_local_id: String(originId), created_at_epoch: now, created_at: new Date(now).toISOString(),
    platform_source: 'claude', project: 'repo', merged_into_project: null,
    content_session_id: session, memory_session_id: 'memory-' + session,
    payload: { prompt_number: '1', prompt_text: text },
  };
}
describe('shared Cloud Work View rendering', () => {
  test('renders a first visit without creating records, a local worker, or trial instructions', () => {
    const result = renderCloudWorkView({ now: 1000, revision: '0' });
    expect(result.overview.model.requests).toEqual([]);
    expect(result.details).toEqual([]);
    expect(result.evidence).toEqual([]);
    expect(result.editContext).toMatchObject({ revision: '0', requests: [], focusAreas: [], savedRules: [] });
  });
  test('uses the local review identity despite remapped integers and string wire decimals', () => {
    const directory = mkdtempSync(join(tmpdir(), 'cmem-renderer-'));
    const databasePath = join(directory, 'work.db');
    const store = new SessionStore(databasePath);
    const source = new WorkStateSource({ databasePath, localDeviceId: 'laptop' });
    try {
      store.setLocalSyncDeviceId('laptop');
      const ask = 'Build a shared workspace.';
      const sid = store.createSDKSession('session', 'repo', ask, undefined, 'claude');
      store.updateMemorySessionId(sid, 'memory-session');
      store.saveUserPrompt('session', 1, ask, sid);
      const row = store.db.query('SELECT id, created_at_epoch AS now FROM user_prompts').get() as { id: number; now: number };
      const attachment = { id:'00000000-0000-4000-8000-000000000001', label:'release-screenshot', inspection:'uninspected' };
      const metadata = { cmem_media_v1: { version:1, attachments:[attachment] }, internal_notes:'unlisted metadata' };
      store.db.prepare(`INSERT INTO observations(id,memory_session_id,project,prompt_number,type,title,narrative,metadata,created_at,created_at_epoch)
        VALUES(27,'memory-session','repo',1,'discovery','Verified the workspace','Portable evidence',?,?,?)`)
        .run(JSON.stringify(metadata),new Date(row.now).toISOString(),row.now);
      const native = source.read();
      expect(native.source.connected).toBe(true);
      const nativeRequest = native.agentView.humanRequests[0];
      const document = prompt(row.now, 'session', ask, row.id);
      document.payload.tool_input = 'DO NOT EXPOSE NON-CANONICAL TOOL INPUT';
      const observation: CloudWorkDocument = { ...document, numeric_id:810, session_db_id:612, id:'observation', origin_local_id:'27',
        kind:'observation', content_session_id:'', platform_source:'',
        payload:{ prompt_number:'1', title:'Verified the workspace', type:'discovery', narrative:'Portable evidence', metadata } };
      const documents = [observation, document];
      const result = renderCloudWorkView({ now: row.now, revision: '42', documents });
      expect(result.overview.model.requests).toHaveLength(1);
      expect(result.details[0].id).toEqual(result.overview.model.requests[0].id);
      expect(result.details[0].detail.request.detailRevision).toBe(result.overview.model.requests[0].detailRevision);
      expect(result.details[0].detail.request.review).toMatchObject({ mode: 'shared', available: true });
      expect(result.editContext).toMatchObject({
        revision: '42', requests: [{ readyForCheck: false, reviewDescriptor: nativeRequest.sharedReviewDescriptor, contentFingerprint: nativeRequest.sharedReviewDescriptor.fingerprint }],
      });
      expect(result.evidence).toContainEqual({
        kind: 'prompt', id: document.numeric_id, value: { kind: 'prompt', id: document.numeric_id, prompt_number: 1, prompt_text: ask, session_db_id: 500, created_at_epoch: row.now },
      });
      expect(result.details[0].detail.request.media).toEqual({ count: 1, preview: [attachment] });
      expect(JSON.stringify(result)).not.toContain('DO NOT EXPOSE NON-CANONICAL TOOL INPUT');
      expect(JSON.stringify(result)).not.toContain('unlisted metadata');
      const checked = batch('browser', 'checked', '1', 'review', nativeRequest.sharedReviewDescriptor.requestId,
        { version: 2, requestId: nativeRequest.sharedReviewDescriptor.requestId, fingerprint: nativeRequest.sharedReviewDescriptor.fingerprint, checked: true, checkedAtEpoch: row.now });
      const checkedView = renderCloudWorkView({ now: row.now, revision: '43', documents, sharedHeads: foldCloudBatch(checked).members });
      expect(checkedView.details[0].detail.request.checkedAtIso).toBe(new Date(row.now).toISOString());
    } finally {
      source.close();
      store.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
  test('groups requests from Claude and Gemini and replays a synced focus placement in native order', () => {
    const directory = mkdtempSync(join(tmpdir(), 'cmem-renderer-group-'));
    const databasePath = join(directory, 'work.db');
    const store = new SessionStore(databasePath);
    const source = new WorkStateSource({ databasePath, localDeviceId: 'laptop' });
    try {
      store.setLocalSyncDeviceId('laptop');
      const now = Date.now();
      const keys = ['claude', 'gemini'].map(platform => JSON.stringify(['conversation', platform, platform + '-chat']));
      const groupId = groupIdFor(keys[0]);
      const docs: CloudWorkDocument[] = ['claude', 'gemini'].map((platform, i) => {
        const name = platform + '-chat';
        const text = i ? 'Check how our workspace syncs.' : 'Build our shared workspace.';
        const sid = store.createSDKSession(name, 'repo', text, undefined, platform);
        store.updateMemorySessionId(sid, 'memory-' + name);
        store.saveUserPrompt(name, 1, text, sid);
        const origin = i ? 'workstation' : 'laptop';
        const originId = i ? 214 : 5;
        store.db.query('UPDATE user_prompts SET origin_device_id=?, origin_local_id=?, created_at_epoch=? WHERE session_db_id=?').run(origin, String(originId), now+i, sid);
        return { ...prompt(now+i, name, text, originId), origin_device_id: origin, platform_source: platform, session_db_id: 700+i };
      });
      const rows = batch('laptop', 'joined', '1', 'group', groupId,
        { group: { title: 'Shared workspace', anchor: keys[0], projectRoot: 'repo' }, members: keys, suggestions: {} });
      rows.push(...batch('workstation', 'progress', '1', 'progress', groupId, {
        groupId, state: 'in-progress', percent: 64, summary: 'Both clients now sync.', checkedAt: new Date(now).toISOString(),
        readings: [{ at: new Date(now).toISOString(), percent: 64 }], milestones: [],
      }));
      rows.push(...batch('publisher', 'release', '1', 'provenance', keys[0], {
        session: { project: 'repo', platform_source: 'claude', content_session_id: 'claude-chat', memory_session_id: 'memory-claude-chat' },
        attributions: [], activity: [], launches: [],
        products: [{ kind: 'website', title: 'Release notes', url: 'https://release.example.com/sync', atEpoch: now }],
      }));
      const save = store.db.prepare('INSERT INTO work_state_entries(project,list_name,fields,created_at,created_at_epoch,origin_device_id,origin_local_id) VALUES(?,?,?,?,?,?,?)');
      for (const row of rows) save.run('repo', row.list_name, JSON.stringify(row.fields), new Date(now).toISOString(), now, row.origin_device_id, row.origin_local_id);
      const areaId = 'fa_live';
      const focusRows = [
        focusAreaRowFields({ focusAreaId: areaId, name: 'Client sync', status: 'kept', source: 'owner', decidedBy: 'owner' }),
        placementRowFields({ anchorConversationKey: keys[0], focusAreaId: areaId, placedBy: 'owner' }),
      ];
      for (const [i,fields] of focusRows.entries()) {
        const originId = 600+i;
        save.run('My Work', 'my-focus', JSON.stringify(fields), new Date(now).toISOString(), now, 'browser', String(originId));
        docs.push({ ...prompt(now, '', '', originId), kind: 'work_state', session_db_id: null, platform_source: '', memory_session_id: '',
          content_session_id: '', origin_device_id: 'browser', project: 'My Work', payload: { list_name:'my-focus', fields } } as CloudWorkDocument);
      }
      const native = source.read().agentView;
      expect(native.humanRequests).toHaveLength(1);
      const projected = renderCloudWorkView({ now: now+2, revision: '49', documents: docs.reverse(), sharedHeads: foldCloudBatch(rows).members });
      expect(projected.details).toHaveLength(1);
      expect(projected.details[0].id).toBe(native.humanRequests[0].id);
      const nativeDetail = workViewRequestDetail(native, native.humanRequests[0].id, now+2)!.request;
      const remoteDetail = projected.details[0].detail.request;
      expect(remoteDetail.focusAreaId).toBe(areaId);
      expect(remoteDetail.workProduct).toEqual(nativeDetail.workProduct);
      expect(remoteDetail.workProduct).toContainEqual(expect.objectContaining({ href: 'https://release.example.com/sync' }));
      expect(remoteDetail.progress).toEqual(nativeDetail.progress);
      expect(remoteDetail.progress.percent).toBe(64);
      expect(projected.editContext).toMatchObject({ focusAreas: native.focusAreas, requests: [{
        reviewDescriptor: native.humanRequests[0].sharedReviewDescriptor, originalAsk: native.humanRequests[0].original.text,
      }] });
    } finally {
      source.close();
      store.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('discloses origin-only products by name, and native session evidence by its durable session ID', () => {
    const now = Date.now();
    const key = JSON.stringify(['conversation','claude','only-rich']);
    const session = { id: 777, platform_source: 'claude', content_session_id: 'only-rich', memory_session_id: 'm',
      user_prompt: 'Ship the release report.', custom_title: 'Release report', project: 'repo', started_at_epoch: now, status: 'completed' };
    const rows = batch('laptop','portable-session','1','provenance',key,{ session, attributions: [], activity: [], launches: [],
      products: [
        { kind: 'document', title: 'Release.pdf', originDeviceId: 'laptop', productId: 'local_'+'a'.repeat(64), availability: 'origin-only', atEpoch: now },
        { kind: 'website', title: 'Published report', url:'https://reports.example.com/release', atEpoch: now },
      ] });
    const result = renderCloudWorkView({ now, revision: '2', sharedHeads: foldCloudBatch(rows).members,
      sessions: [
        { id: 777, platform_source: 'claude', content_session_id: 'unrelated' },
        { id: 910, platform_source: 'claude', content_session_id: 'only-rich' },
      ] });
    expect(result.details).toHaveLength(1);
    expect(result.evidence.some(item => item.kind === 'session' && item.id === 777)).toBe(false);
    expect(result.evidence).toContainEqual({ kind: 'session', id: 910,
      value: { kind:'session', id:910, project:'repo', platform_source:'claude', user_prompt:session.user_prompt,
        custom_title:session.custom_title, status:'completed', started_at_epoch:now } });
    expect(result.editContext).toMatchObject({ requests: [{ reviewDescriptor: { complete:true } }] });
    expect(result.details[0].detail.request.workProduct).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'Release.pdf', href: undefined, availability: 'origin-only' }),
      expect.objectContaining({ label: 'Published report', href: 'https://reports.example.com/release' }),
    ]));
  });

  test.each(['claude', 'gemini'])('links ordinary %s observations to the originating conversation in either arrival order', platform => {
    const now = Date.now();
    const ask = { ...prompt(now, 'actual-chat', 'Test our release.', 21), platform_source: platform };
    // Ordinary observation bodies have a memory id, while their real platform and content id come from a prompt.
    const observation: CloudWorkDocument = {
      ...ask, id: 'observation', numeric_id: 931, origin_local_id: '8', kind: 'observation',
      platform_source: '', content_session_id: '', session_db_id: 633, created_at_epoch: now+1,
      payload: { prompt_number: '1', agent_id: 'reviewer', agent_type: 'general-purpose', type: 'change', title: 'Reviewed the release.' },
    };
    for (const documents of [[observation, ask], [ask, observation]]) {
      const result = renderCloudWorkView({ now: now+2, revision: '5', documents });
      expect(result.details).toHaveLength(1);
      expect(result.details[0].detail.request.conversations.map(conversation => conversation.platform)).toEqual([platform]);
      expect(result.editContext).toMatchObject({ agents: expect.arrayContaining([
        expect.objectContaining({ agentId: 'reviewer', platformSource: platform, contentSessionId: 'actual-chat', isSubagent: platform === 'claude' }),
      ]) });
      expect(Object.values(result.overview.agentQuietAt)).toEqual(platform === 'claude' ? [now+1+15*60000+1] : []);
    }
  });

  test('retains every representable request when one synced decimal exceeds the UI range', () => {
    const now = Date.now();
    const large = (2n ** 63n - 1n).toString();
    const valid = prompt(now, 'valid', 'Prepare our release notes.', 13);
    const farFuture = { ...prompt(now, 'wrong-date', 'Out-of-range date.', 14), created_at_epoch: Number(large) };
    const unrepresentable = prompt(now, 'wrong-number', 'Out-of-range prompt.', 15);
    unrepresentable.payload.prompt_number = large;
    const result = renderCloudWorkView({ now, revision: '34', documents: [farFuture, valid, unrepresentable] });
    expect(result.details).toHaveLength(1);
    expect(result.overview.model.sharedState).toMatchObject({ unsupported: 2 });
    expect(result.evidence.map(item => item.id)).toContain(valid.numeric_id);
    expect(result.evidence.map(item => item.id)).not.toContain(unrepresentable.numeric_id);
  });

  test('keeps clean state while a newer commit lacks a member or its origin mismatches', () => {
    const previous = batch('a', 'earlier', '1', 'story', 'current', { narrative: 'Ready', preferences: [] });
    const next = batch('b', 'later', '2', 'story', 'current', { narrative: 'New', preferences: [] });
    let state = foldCloudBatch([...previous, next.at(-1)!]);
    expect(state).toMatchObject({ pending: 1, invalid: 0, members: [{ value: { narrative: 'Ready' } }] });
    state = foldCloudBatch([...previous, ...next.map(row => ({ ...row, origin_device_id: 'different' }))]);
    expect(state.invalid).toBeGreaterThan(0);
    expect(state.members.map(member => member.value)).toEqual([{ narrative: 'Ready', preferences: [] }]);
    const wrong = { ...previous[0], id: 999, fields: { ...previous[0].fields, payload: '{"narrative":"changed","preferences":[]}' } };
    state = foldCloudBatch([wrong, ...previous]);
    expect(state.invalid).toBe(1);
    expect(state.members[0].sourceId).toBe(previous[0].id);
    expect(state.members[0].value).toEqual({ narrative:'Ready', preferences:[] });
    const tied = batch('b', 'tied', '1', 'story', 'current', { narrative: 'Competing', preferences: [] });
    expect(foldCloudBatch([...previous, ...tied].reverse()).members).toEqual(foldCloudBatch([...tied, ...previous]).members);
    expect(foldCloudBatch([...tied, ...previous]).members).toHaveLength(2);
  });
});

describe('connected agents', () => {
  const personal = { accountId: 'me', teamId: null, active: true, verified: true }
  const clients = [
    { ...personal, platform: 'ChatGPT Work' },
    { ...personal, platform: 'grokbot' },
    { ...personal, platform: 'Cursor IDE' },
  ]

  test('personal grants stay visible with no team grants and never confer team access', () => {
    const result = connectedAgents('me', 'alpha', clients)
    expect(result.personal.map(row => row.name)).toEqual(['ChatGPT', 'Grok Bot', 'Cursor'])
    expect(result.workspace).toEqual([])
    expect(new Set(result.personal.map(row => row.icon?.src)).size).toBe(3)
    for (const row of result.personal) expect(row.icon).toBeTruthy()
  })

  test('filters owner, workspace and inactive grants before grouping by platform within each scope', () => {
    const grants = [
      ...clients,
      { ...personal, platform: 'chatgpt' },
      { ...personal, platform: 'cursor', teamId: 'alpha' },
      { ...personal, platform: 'grok-bot', teamId: 'beta' },
      { ...personal, platform: 'codex', accountId: 'someone else' },
      { ...personal, platform: 'claude', active: false },
    ]
    const result = connectedAgents('me', 'alpha', grants)
    expect(result.personal).toHaveLength(3)
    expect(result.workspace.map(row => row.name)).toEqual(['Cursor'])
    expect(connectedAgents('me', 'beta', grants).workspace.map(row => row.name)).toEqual(['Grok Bot'])
    expect(connectedAgents('me', 'alpha', grants.map(g => ({ ...g, active: false })))).toEqual({ personal: [], workspace: [] })
  })

  test('a client claiming a platform name cannot borrow a verified mark', () => {
    const rows = connectedAgents('me', 'alpha', [{ ...personal, platform: 'cursor', verified: false }, clients[2]])
    expect(rows.personal).toHaveLength(2)
    expect(rows.personal[0]).toMatchObject({ verified: false, icon: null })
    expect(rows.personal[1].icon).toBeTruthy()
  })

  test('keeps individual authorizations, separates Claude from Claude Code and never guesses capture', () => {
    const web = { ...personal, platform: 'Claude', deviceLabel: 'Browser', lastUsedAt: '2026-12-12T10:00:00Z' }
    const result = connectedAgents('me', 'alpha', [
      web, { ...web, platform: 'claude-code' }, { ...web, deviceLabel: 'Laptop', lastUsedAt: '2026-12-18T12:00:00Z', captureVerified: false },
      { ...web, teamId: 'alpha', captureVerified: true }, { ...web, accountId: 'other' }, { ...web, active: false },
    ])
    expect(result.personal.map(row => row.name)).toEqual(['Claude', 'Claude Code'])
    expect(result.personal[0].connections).toEqual([
      { deviceLabel: 'Laptop', lastUsedAt: '2026-12-18T12:00:00.000Z', captureVerified: false },
      { deviceLabel: 'Browser', lastUsedAt: '2026-12-12T10:00:00.000Z' },
    ])
    expect(result.workspace[0].connections).toEqual([{ deviceLabel: 'Browser', lastUsedAt: '2026-12-12T10:00:00.000Z', captureVerified: true }])
    expect(result.personal[1].platform).toBe('claude-code')
  })

  test('only public display fields reach connection details, even with legacy or malformed metadata', () => {
    const extra = { ...clients[0], deviceLabel: ' Browser ', connectedAt: '2026-12-19T01:00:00+01:00',
      lastUsedAt: 'recent', internal: 'never relay', captureVerified: 'yes' as unknown as boolean }
    const invalid = { ...clients[0], deviceLabel: 'a\nb', connectedAt: 'not-a-date' }
    const row = connectedAgents('me', 'alpha', [extra, invalid, clients[0]]).personal[0]
    expect(row.connections).toEqual([{ deviceLabel: 'Browser', connectedAt: '2026-12-19T00:00:00.000Z' }, {}, {}])
  })

  test('never brands an unrelated client as a known platform', () => {
    const result = connectedAgents('me', 'alpha', ['codex', 'grok-build', 'cursor-helper'].map(platform => ({ ...personal, platform })))
    expect(result.personal.map(row => row.icon)).toEqual([null, null, null])
    expect(result.personal.map(row => row.name)).toEqual(['Codex', 'grok-build', 'cursor-helper'])
  })

  test('skips null or non-string platform grants and deduplicates unverified platforms case-insensitively', () => {
    const malformed = [
      { ...personal, platform: null as unknown as string },
      { ...personal, platform: undefined as unknown as string },
      { ...personal, platform: 42 as unknown as string },
      { ...personal, platform: '   ' },
      { ...personal, platform: 'Cursor', verified: false },
      { ...personal, platform: 'cursor', verified: false },
      { ...personal, platform: 'MyBot', verified: true },
      { ...personal, platform: 'mybot', verified: true },
    ]
    const result = connectedAgents('me', 'alpha', malformed)
    expect(result.personal).toEqual([
      { platform: 'Cursor', verified: false, name: 'Cursor', icon: null, connections: [{}, {}] },
      { platform: 'MyBot', verified: true, name: 'MyBot', icon: null, connections: [{}, {}] },
    ])
  })

  test('inlines webp and svg agent marks as data URIs in the built cloud-work-view bundle', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'cmem-cloud-bundle-'))
    const outfile = join(directory, 'cloud-work-view.mjs')
    const script = resolve(import.meta.dir, '../../../scripts/build-cloud-work-view.mjs')
    try {
      execFileSync(process.execPath, [script, outfile], { stdio: 'pipe' })
      const bundled = await import(pathToFileURL(outfile).href) as { connectedAgents: typeof connectedAgents }
      const result = bundled.connectedAgents('me', 'alpha', clients)
      expect(result.personal.map(row => row.platform)).toEqual(['chatgpt', 'grok-bot', 'cursor'])
      expect(result.personal[0].icon?.src.startsWith('data:image/webp;base64,')).toBe(true)
      expect(result.personal[1].icon?.src.startsWith('data:image/webp;base64,')).toBe(true)
      expect(result.personal[2].icon?.src.startsWith('data:image/svg+xml,')).toBe(true)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
