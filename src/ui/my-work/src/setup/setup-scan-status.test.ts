// Run with `npm test`. The Scan screen says when a found agent cannot run setup, with the detection's reason.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { organizingStatus, scanAgentStatus } from './setup-scan-status.ts'

const agent = { id: 'gemini-cli', label: 'Gemini CLI', detected: true, prompts: 12 }

describe('scan agent status', () => {
  it('an agent that can run setup, or is not checked, reads as detected', () => {
    assert.deepEqual(scanAgentStatus({ ...agent, canRunSetup: true, cannotRunReason: null }), { label: 'detected', note: null })
    assert.deepEqual(scanAgentStatus({ ...agent, canRunSetup: null, cannotRunReason: null }), { label: 'detected', note: null })
  })

  it('an account Google refuses says it cannot run setup, and why', () => {
    const reason = "Gemini is installed, but this Google account can't use it: This client is no longer supported for Gemini Code Assist for individuals."
    assert.deepEqual(scanAgentStatus({ ...agent, canRunSetup: false, cannotRunReason: reason }), { label: "detected, can't run setup", note: reason })
  })
})

describe('the 98% line', () => {
  it('follows the refresh as each part lands', () => {
    assert.equal(organizingStatus('goals'), 'Finding your focus areas with your own AI.')
    assert.equal(organizingStatus('work'), 'Finding the context behind your work.')
    assert.equal(organizingStatus('rules'), 'Preparing your overview.')
  })

  it('falls back to the first part for an unnamed or unknown step, so the line never disappears', () => {
    assert.equal(organizingStatus(null), 'Finding your focus areas with your own AI.')
    // A newer worker may name a part this page predates.
    assert.equal(organizingStatus('something-new' as never), 'Finding your focus areas with your own AI.')
  })
})
