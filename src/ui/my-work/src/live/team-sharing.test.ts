import assert from 'node:assert/strict'
import test from 'node:test'
import {
  readTeamSharing, saveTeamSharing, appsByUse, changeOf, chosenFoldersOf, draftOf, newlyChosenEmptyFolders, partitionAppsByCategory, partitionFolders, type JoinedSharing,
} from './team-sharing.ts'

const sharing: JoinedSharing = {
  configured: true, chosen: true, team: { id: 'team_1', name: 'Acme' }, projects: ['web'],
  folders: [{ key: 'web', label: 'Web' }, { key: 'api', label: 'api' }],
  apps: [
    { key: 'linear', label: 'Linear', projects: ['api', 'web'], accounts: [], local: false, choice: 'included' },
    { key: 'slack', label: 'Slack', projects: ['api'], accounts: [], local: false, choice: null },
    { key: 'granola', label: 'Granola', projects: [], accounts: [], local: false, choice: null },
    { key: 'figma', label: 'Figma', projects: [], accounts: [], local: false, choice: 'left_out' },
  ],
}
const keys = (apps: { key: string }[]) => apps.map((app) => app.key)

test('choosing a folder moves the apps used in it into view', () => {
  const draft = draftOf(sharing)
  assert.deepEqual(keys(appsByUse(sharing, draft).used), ['linear'])
  assert.deepEqual(chosenFoldersOf(sharing.apps[0], draft), ['web'])
  const both = { ...draft, folders: new Set(['web', 'api']) }
  assert.deepEqual(keys(appsByUse(sharing, both).used), ['linear', 'slack'])
  assert.deepEqual(keys(appsByUse(sharing, { ...draft, allFolders: true }).used), ['linear', 'slack'])
  assert.deepEqual(keys(appsByUse(sharing, { ...draft, folders: new Set() }).used), [])
})

test('saving leaves out what was shown and not included, and keeps an untouched unused app to ask about later', () => {
  const draft = { ...draftOf(sharing), folders: new Set(['web', 'api']) }
  assert.deepEqual(changeOf(sharing, draft), { teamId: 'team_1', projects: ['Web', 'api'], apps: { linear: true, slack: false, figma: false } })
  assert.equal(changeOf(sharing, { ...draft, allFolders: true }).projects, null)
  assert.deepEqual(changeOf(sharing, { ...draft, folders: new Set() }).projects, [])
})

test('saving answers the context of each shared folder, and only of those', () => {
  const withContext: JoinedSharing = { ...sharing, context: { folderFilesEverywhere: false, folderFiles: ['api'], briefLeftOut: ['web'] } }
  const draft = draftOf(withContext)
  assert.deepEqual(draft.context.get('web'), { files: false, brief: false })
  assert.deepEqual(draft.context.get('api'), { files: true, brief: true })
  assert.deepEqual(changeOf(withContext, draft).context, { web: { files: false, brief: false } })
  const changed = { ...draft, folders: new Set(['web', 'api']), context: new Map(draft.context).set('web', { files: true, brief: true }) }
  assert.deepEqual(changeOf(withContext, changed).context, { web: { files: true, brief: true }, api: { files: true, brief: true } })
  assert.equal('context' in changeOf(sharing, draftOf(sharing)), false)
})

test('a folder keeps its own CLAUDE.md answer while the settings turn the files on everywhere', () => {
  const everywhere: JoinedSharing = { ...sharing, context: { folderFilesEverywhere: true, folderFiles: [], briefLeftOut: [] } }
  assert.deepEqual(changeOf(everywhere, draftOf(everywhere)).context, { web: { files: false, brief: true } })
})

test('tucks temp and zero-note folders behind show more while search finds them', () => {
  const folders = [
    { key: 'cmem', label: 'CMEM', observationCount: 42, lastObservedAt: 200, isTempOrFixture: false },
    { key: 'tmp-e2e', label: 'tmp-e2e-fixture', observationCount: 5, lastObservedAt: 190, isTempOrFixture: true },
    { key: 'empty', label: 'empty-repo', observationCount: 0, lastObservedAt: null, isTempOrFixture: false },
    { key: 'web', label: 'web', observationCount: 10, lastObservedAt: 100, isTempOrFixture: false },
  ]
  const initial = partitionFolders(folders, new Set(['web']), '', 8)
  assert.deepEqual(initial.shown.map((f) => f.key), ['web', 'cmem'])
  assert.equal(initial.hiddenCount, 2)
  assert.deepEqual(partitionFolders(folders, new Set(['web']), 'fixture', 8).shown.map((f) => f.key), ['tmp-e2e'])
})

test('separates suggested developer tools from personal apps', () => {
  const grouped = partitionAppsByCategory([
    { key: 'github', label: 'GitHub', projects: [], accounts: [], local: false, choice: null, category: 'dev' },
    { key: 'linear', label: 'Linear', projects: [], accounts: [], local: false, choice: null, category: 'dev' },
    { key: 'gmail', label: 'Gmail', projects: [], accounts: [], local: false, choice: null, category: 'personal' },
    { key: 'google-calendar', label: 'Google Calendar', projects: [], accounts: [], local: false, choice: null, category: 'personal' },
    { key: 'slack', label: 'Slack', projects: [], accounts: [], local: false, choice: null, category: 'other' },
  ])
  assert.deepEqual(keys(grouped.dev), ['github', 'linear'])
  assert.deepEqual(keys(grouped.personal), ['gmail', 'google-calendar'])
  assert.deepEqual(keys(grouped.other), ['slack'])
})

test('a tucked folder found by search stays listed and warned about once the search is cleared', () => {
  const folders = [
    { key: 'web', label: 'Web', observationCount: 5 }, { key: 'elsewhere', label: 'elsewhere', observationCount: 0 },
    { key: 'empty', label: 'empty', observationCount: 0 }, { key: 'other', label: 'other', observationCount: 0 },
  ]
  const joined = { ...sharing, projects: ['web', 'elsewhere'], folders }
  const opened = draftOf(joined)
  assert.deepEqual(newlyChosenEmptyFolders(joined, opened), [], 'a folder shared from another computer is not a mistake')
  const draft = { ...opened, folders: new Set([...opened.folders, 'empty']) }
  const listed = partitionFolders(folders, opened.folders, '', 8, draft.folders)
  assert.deepEqual(listed.shown.map((f) => f.key), ['web', 'elsewhere', 'empty'])
  assert.equal(listed.hiddenCount, 1)
  assert.deepEqual(newlyChosenEmptyFolders(joined, draft).map((f) => f.key), ['empty'])
  assert.deepEqual(newlyChosenEmptyFolders(joined, { ...draft, allFolders: true }), [])
})

test('a gateway timeout retries the same explicit workspace, even when the default differs', async t => {
  const urls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    urls.push(url)
    return urls.length === 1 ? Response.json({ error: 'timeout' }, { status: 504 }) : Response.json(sharing)
  })
  const read = await readTeamSharing(new AbortController().signal, new URLSearchParams('team_id=team_1'))
  assert.deepEqual(read, sharing)
  assert.deepEqual(urls, Array(2).fill('/api/teambrain/sharing?team_id=team_1'))
})

test('a team link cannot silently open a different workspace', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json(sharing))
  await assert.rejects(readTeamSharing(new AbortController().signal, new URLSearchParams('team=other')), /workspace/i)
})

test('repeated timeouts stop, and neither membership refusals nor saves retry', async t => {
  const calls: string[] = []
  let status = 504
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(url)
    return Response.json({ error: 'unavailable' }, { status })
  })
  const signal = new AbortController().signal
  await assert.rejects(readTeamSharing(signal, new URLSearchParams()), /unavailable/)
  assert.deepEqual(calls, ['/api/teambrain/sharing', '/api/teambrain/sharing'])
  await assert.rejects(saveTeamSharing(changeOf(sharing, draftOf(sharing))), /unavailable/)
  status = 403
  await assert.rejects(readTeamSharing(signal, new URLSearchParams()), /unavailable/)
  assert.equal(calls.length, 4)
})

test('leaving the page cancels a retry', async t => {
  const controller = new AbortController()
  const request = t.mock.method(globalThis, 'fetch', async () => {
    controller.abort()
    return new Response(null, { status: 504 })
  })
  await assert.rejects(readTeamSharing(controller.signal, new URLSearchParams()), { name: 'AbortError' })
  assert.equal(request.mock.callCount(), 1)
})
