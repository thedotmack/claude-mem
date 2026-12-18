import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js'
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js'
import { TitansBackfill } from '../../../src/services/history-import/titans-backfill.js'

describe('TITANS backfill resume checkpoint', () => {
  const mode = JSON.parse(readFileSync(join(import.meta.dir, '../../../plugin/modes/code.json'), 'utf8'))
  const epoch = Date.parse('2021-03-01T00:00:00Z')
  const no = () => false
  let store: SessionStore
  let home: string
  let settings = SettingsDefaultsManager.getAllDefaults()
  let runner: TitansBackfill
  let sdk: number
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
    home = mkdtempSync(join(tmpdir(), 'titans-resume-'))
    settings = { ...SettingsDefaultsManager.getAllDefaults() }
    store = new SessionStore(':memory:', { onSearchDocumentSaved: (kind, id) => {} })
    sdk = store.createSDKSession('host', 'orchard', 'First')
    store.updateMemorySessionId(sdk, 'mem')
    runner = make()
  })
  afterEach(() => {
    store.close()
    rmSync(home, { recursive: true, force: true })
  })
  function add(n: number, text = 'Archive first') {
    store.saveUserPrompt('host', n, text, sdk, undefined, undefined, epoch + n)
  }

  it('prepare() freezes through_prompt at max prompt id with finished=0', async () => {
    add(1)
    add(2)
    add(3)
    runner.prepare()
    const row = store.db.query('SELECT through_prompt, finished FROM titans_history WHERE id=1').get() as { through_prompt: number; finished: number }
    expect(row.through_prompt).toBe(3)
    expect(row.finished).toBe(0)
  })

  it('run() after prepare() processes frozen prompts when apply:true', async () => {
    add(1)
    add(2)
    add(3)
    runner.prepare()
    // run() with apply:true but no transcript data → no observations stored,
    // but through_prompt remains frozen and finished=0 since nothing eligible
    const result = await runner.run({ apply: true }, no)
    const row = store.db.query('SELECT through_prompt, finished FROM titans_history WHERE id=1').get() as { through_prompt: number; finished: number }
    expect(row.finished).toBe(0)
    expect(row.through_prompt).toBe(3)
    // No observations because no transcript chunks exist for these prompts
    expect(result.completed).toBe(0)
  })
})
