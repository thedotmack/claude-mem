import { describe, expect, it } from 'bun:test'
import { applyMemoryTools } from '../../src/integrations/dsh-plugin/tools.js'

interface RegisteredTool {
  name: string
  execute: (args: Record<string, unknown>, exec: { signal?: AbortSignal }) => Promise<unknown>
}

function stubWorker() {
  let calls = 0;
  return {
    save: async () => {
      calls++;
      return { success: true, id: calls, title: 'Saved', project: 'demo', message: 'saved' };
    },
    _calls: () => calls,
  }
}

function registerTools(worker: unknown): Map<string, RegisteredTool> {
  const tools = new Map<string, RegisteredTool>()
  const ctx = {
    tools: {
      register: (definition: RegisteredTool) => {
        tools.set(definition.name, definition)
        return definition
      },
    },
  }
  const context = ctx as unknown as Parameters<typeof applyMemoryTools>[0]
  const client = worker as Parameters<typeof applyMemoryTools>[1]
  applyMemoryTools(context, client, { timeoutMs: 1_000 })
  return tools
}

describe('mem_save idempotency key', () => {
  it('rejects save with non-string idempotencyKey', async () => {
    const worker = stubWorker()
    const tools = registerTools(worker)
    const save = tools.get('mem_save')!
    let error: unknown = null
    try {
      await save.execute({ text: 'hello', idempotencyKey: 123 as unknown as string }, {})
    } catch (e) {
      error = e
    }
    expect(error).not.toBeNull()
    expect(worker._calls()).toBe(0)
  })

  it('accepts save with idempotencyKey', async () => {
    const worker = stubWorker()
    const tools = registerTools(worker)
    const save = tools.get('mem_save')!
    const result = await save.execute({
      text: 'hello',
      idempotencyKey: 'my-unique-key-1',
    }, {})
    expect(result).toMatchObject({ success: true, id: 1 })
    expect(worker._calls()).toBe(1)
  })

  it('rejects empty idempotencyKey', async () => {
    const worker = stubWorker()
    const tools = registerTools(worker)
    const save = tools.get('mem_save')!
    let error: unknown = null
    try {
      await save.execute({ text: 'hello', idempotencyKey: '' }, {})
    } catch (e) {
      error = e
    }
    expect(error).not.toBeNull()
    expect(worker._calls()).toBe(0)
  })
})
