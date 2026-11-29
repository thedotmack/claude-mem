import assert from 'node:assert/strict'
import { test } from 'node:test'
import { durationIn } from './running-time.ts'

test('a duration is a value in whole units, for the shared page to word (never English text in the model)', () => {
  const minute = 60_000
  assert.deepEqual(durationIn(30_000), { unit: 'just-started', count: 0 })
  assert.deepEqual(durationIn(-5 * minute), { unit: 'just-started', count: 0 }, 'a clock that runs behind reads as just started')
  assert.deepEqual(durationIn(42 * minute), { unit: 'minutes', count: 42 })
  assert.deepEqual(durationIn(59 * minute), { unit: 'minutes', count: 59 })
  assert.deepEqual(durationIn(60 * minute), { unit: 'hours', count: 1 })
  assert.deepEqual(durationIn(23 * 60 * minute + 59 * minute), { unit: 'hours', count: 23 })
  assert.deepEqual(durationIn(24 * 60 * minute), { unit: 'days', count: 1 })
  assert.deepEqual(durationIn(41 * 24 * 60 * minute), { unit: 'days', count: 41 })
})
