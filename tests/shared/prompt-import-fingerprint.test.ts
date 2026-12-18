import { describe, expect, it } from 'bun:test'
import {
  AgentTextIndex,
  isAgentWritten,
  provenanceFingerprint,
} from '../../src/services/prompt-import/owner-prompt-filter.js'

describe('prompt-import fingerprinting', () => {
  const promptText =
    'Please refactor the entire login component to use React hooks and add comprehensive unit tests for every authentication flow including password reset, email verification, social login providers, and multi-factor authentication with recovery codes and session management'
  const shortPromptText = 'Please refactor the login component to use hooks'

  it('classifies a prompt as agent-written when agent text contains its fingerprint earlier', () => {
    const fingerprint = provenanceFingerprint(promptText)
    expect(fingerprint).not.toBeNull()

    const agentIndex = new AgentTextIndex([fingerprint!])
    // Agent text contains the fingerprint before the prompt's epoch
    agentIndex.add(1000, `The user asked me to ${promptText}. I will proceed.`)

    expect(isAgentWritten(2000, promptText, agentIndex)).toBe(true)
  })

  it('does NOT classify a prompt as agent-written when agent text only echoes it after', () => {
    const fingerprint = provenanceFingerprint(promptText)
    expect(fingerprint).not.toBeNull()

    const agentIndex = new AgentTextIndex([fingerprint!])
    // Agent text contains the fingerprint AFTER the prompt's epoch
    agentIndex.add(3000, `Completed the refactor for: ${promptText}`)

    expect(isAgentWritten(2000, promptText, agentIndex)).toBe(false)
  })

  it('does NOT misclassify when agent text contains a similar but different fingerprint', () => {
    const fingerprint = provenanceFingerprint(promptText)
    expect(fingerprint).not.toBeNull()

    const agentIndex = new AgentTextIndex([fingerprint!])
    // Agent text contains a similar phrase but not the exact fingerprint
    agentIndex.add(1000, 'The login component refactor is done.')

    expect(isAgentWritten(2000, promptText, agentIndex)).toBe(false)
  })

  it('handles empty agent text index gracefully', () => {
    const agentIndex = new AgentTextIndex([])
    expect(agentIndex.empty).toBe(true)
    expect(isAgentWritten(2000, promptText, agentIndex)).toBe(false)
  })

  it('keeps lowercase-opening prompts as owner-written', () => {
    expect(provenanceFingerprint(shortPromptText)).toBe(null)
    const agentIndex = new AgentTextIndex([])
    expect(isAgentWritten(2000, shortPromptText, agentIndex)).toBe(false)
  })
})
