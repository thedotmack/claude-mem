// Claude Code test-kit checks for the Endless Mode mod (run by `claude plugin
// test`, not bun). tests/integration/hooks-module-engine.test.ts copies this
// file into a scratch plugin's tests/ folder, next to the bundled hooks module.
// The stubs stand where Claude Code and claude-mem's worker do; the
// `session.compact` stub is Claude Code's own summarizer, which a fold must
// never reach. What a fold makes of a conversation is tests/mods/endless-mode-*.
import { expect, mock, test } from 'claude-code/testing'

const conversation = [
  { role: 'user', text: 'go', toolUses: [] },
  { role: 'assistant', text: '', toolUses: [{ tool_use_id: 'toolu_1', tool: 'Bash', input: {} }] },
  { role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: 'toolu_1', text: 'ok', isError: false }] },
  { role: 'assistant', text: 'Done.', toolUses: [] },
]

/** `engine` is the test's own `$`, which raises events as Claude Code does. */
function stubs(engine: any, on: any, options: { isOn: boolean }) {
  const clock = mock.clock(on)
  mock.env(on, { HOME: '/home/ada', CLAUDE_MEM_WORKER_PORT: '37700', ...(options.isOn ? { CLAUDE_MEM_ENDLESS_MODE_ENABLED: 'true' } : {}) })
  const record = { requests: [] as string[], summarized: [] as string[], sessionStarts: [] as string[], logs: [] as string[] }
  on('fs.exists', () => ({ value: false }))
  on('session.id', () => ({ value: 'session-1' }))
  on('session.surfaces', () => ({ value: ['terminal'] }))
  on('session.version', () => ({ value: { version: '2.1.358', base: '2.1.358' } }))
  on('session.messages', ($: any, e: any) => ({ value: e.as === 'api' ? [{ role: 'user', content: 'go' }] : conversation }))
  on('http.fetch', ($: any, e: any) => {
    record.requests.push(JSON.stringify(e))
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ captured: ['toolu_1'], observations: [{ toolUseId: 'toolu_1', observationId: 12, row: '#12 ran it' }] }) } }
  })
  on('session.compact', ($: any, e: any) => {
    // The kit hands a mod's `$.session.compact()` to the hooks as the mod called it. Claude Code
    // raises it with its trigger and the conversation filled in, so that is raised here in its place.
    if (e.trigger === undefined) return engine.session.compact({ trigger: 'plugin', messages: conversation })
    record.summarized.push(e.trigger)
    return { messages: [{ role: 'user', text: 'a summary', toolUses: [] }] }
  })
  on('classic.SessionStart', ($: any, e: any) => { record.sessionStarts.push(e.source); return {} })
  on('ui.log', ($: any, e: any) => { record.logs.push(e.text); return { value: undefined } })
  on('turn.complete', () => ({ text: '' }))
  return { clock, record }
}

const sessionStart = { hook_event_name: 'SessionStart', session_id: 'session-1', transcript_path: '/t.jsonl', cwd: '/work', source: 'resume' }
const turnDone = { turnId: 't1', answer: 'Done.', durationMs: 5, isAborted: false, reason: 'answer', usage: null }

test('after an answered turn it asks this computer\'s worker, and its compaction never reaches the summarizer', async ($, on) => {
  const { clock, record } = stubs($, on, { isOn: true })
  await $.classic.SessionStart(sessionStart)
  await $.turn.complete(turnDone)
  await clock.settle()
  expect(record.requests).toEqual([])
  await clock.advance(3_000)
  await clock.settle()
  // The mod's log says why when it does not fold, so it is compared whole.
  expect({ requests: record.requests.length, summarized: record.summarized, logs: record.logs }).toEqual({
    requests: 1, summarized: [], logs: ['claude-mem Endless Mode folded 1 tool calls into 1 timeline rows'],
  })
  expect(record.requests[0]).toContain('http://127.0.0.1:37700/api/wire/tool-observations')
  expect(record.requests[0]).toContain('toolu_1')
  await clock.advance(60_000)
  await clock.settle()
  expect(record.requests).toHaveLength(1)
  expect(record.summarized).toEqual([])
})

test('off unless turned on: a turn asks nobody and compacts nothing', async ($, on) => {
  const { clock, record } = stubs($, on, { isOn: false })
  await $.classic.SessionStart(sessionStart)
  await $.turn.complete(turnDone)
  await clock.advance(60_000)
  await clock.settle()
  expect(record.requests).toEqual([])
  expect(record.summarized).toEqual([])
})

test('where no SessionStart came through the module, it stays off: its compaction might not either', async ($, on) => {
  const { clock, record } = stubs($, on, { isOn: true })
  await $.turn.complete(turnDone)
  await clock.advance(60_000)
  await clock.settle()
  expect(record.requests).toEqual([])
  expect(record.summarized).toEqual([])
})

test('the SessionStart hooks of every start run as ever', async ($, on) => {
  const { record } = stubs($, on, { isOn: true })
  await $.classic.SessionStart(sessionStart)
  await $.classic.SessionStart({ ...sessionStart, source: 'compact' })
  expect(record.sessionStarts).toEqual(['resume', 'compact'])
})
