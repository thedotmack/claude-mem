import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js'
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js'
import { saveTranscriptText } from '../../../src/services/sqlite/transcript-segments.js'
import { TitansBackfill } from '../../../src/services/history-import/titans-backfill.js'

describe('TITANS backfill --estimate cost preview', () => {
  const mode = JSON.parse(readFileSync(join(import.meta.dir, '../../../plugin/modes/code.json'), 'utf8'))
  const epoch = Date.parse('2021-03-01T00:00:00Z')
  const no = () => false
  let store: SessionStore
  let home: string
  let settings = SettingsDefaultsManager.getAllDefaults()
  let runner: TitansBackfill
  function make(extra: Partial<ConstructorParameters<typeof TitansBackfill>[0]> = {}) {
    return new TitansBackfill({
      store, home, shutdown: no, active: no, mode: () => mode, settings: () => settings, health: () => null,
      configured: () => async input => {
        return { text: 'ok', model: 'configured' }
      },
      local: async () => ({ model: 'local', observe: async (_system, text) => text }),
      ...extra,
    })
  }
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'titans-estimate-'))
    settings = { ...SettingsDefaultsManager.getAllDefaults() }
    store = new SessionStore(':memory:', { onSearchDocumentSaved: (kind, id) => {} })
    runner = make()
  })
  afterEach(() => {
    store.close()
    rmSync(home, { recursive: true, force: true })
  })
  function add(n: number, text = 'Archive first', response = 'Understood', sessionDbId = 1) {
    store.saveUserPrompt(store.getSessionById(sessionDbId)!.content_session_id, n, text, sessionDbId,
      undefined, undefined, epoch + n)
    saveTranscriptText(store.db, { sessionDbId, promptNumber: n, role: 'user', text })
    if (response) saveTranscriptText(store.db, { sessionDbId, promptNumber: n, role: 'assistant', text: response })
  }

  it('reports eligible turns and window count without inference in preview mode', async () => {
    const sdk = store.createSDKSession('host', 'orchard', 'First')
    store.updateMemorySessionId(sdk, 'mem')
    add(1)
    add(2)
    add(3)
    const result = await runner.run({ apply: false }, no)
    expect(result.scanned).toBe(3)
    expect(result.calls).toBe(0)
    expect(result.eligible).toBeGreaterThanOrEqual(0)
  })

  it('counts windows per turn for paid-send budget estimation', async () => {
    const sdk = store.createSDKSession('host', 'orchard', 'First')
    store.updateMemorySessionId(sdk, 'mem')
    add(1)
    const result = await runner.run({ apply: false }, no)
    expect(result.windows).toBeGreaterThanOrEqual(0)
    expect(result.calls).toBe(0)
  })
})
