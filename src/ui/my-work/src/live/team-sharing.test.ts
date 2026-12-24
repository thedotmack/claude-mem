import assert from 'node:assert/strict'
import test from 'node:test'
import { appsByUse, changeOf, chosenFoldersOf, draftOf, type JoinedSharing } from './team-sharing.ts'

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
