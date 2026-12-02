import type { WorkerExtraction } from './setup-reveal.ts'

/** The one place the 98% line's pass names live; a new pass fails the typecheck until it has words here. */
const ORGANIZING_STATUS: Record<NonNullable<WorkerExtraction['step']>, string> = {
  goals: 'Finding your focus areas with your own AI.',
  work: 'Finding the context behind your work.',
  rules: 'Preparing your overview.',
}

/**
 * How the Scan screen labels a found agent. Its prompts are read either way; one whose account cannot run setup
 * (installed, but signed out or refused) says so instead of a plain "detected".
 */
export function scanAgentStatus(agent: { canRunSetup: boolean | null; cannotRunReason: string | null }): { label: string; note: string | null } {
  if (agent.canRunSetup !== false) return { label: 'detected', note: null }
  return { label: "detected, can't run setup", note: agent.cannotRunReason }
}

/**
 * The 98% line: which part of the refresh has not landed yet. The worker derives the step from what the work view
 * already holds (goals first, then the work itself, then the rules), so the line moves as each part lands (#6615).
 * It names the next part to arrive, not a pass that is currently running: on an upgrade install whose goals and work
 * are already saved it reads as the rules pass from the first second.
 */
export function organizingStatus(step: WorkerExtraction['step']): string {
  // An older or newer worker may name a pass this page does not know: the first pass' words still read honestly.
  return (step === null ? undefined : ORGANIZING_STATUS[step]) ?? ORGANIZING_STATUS.goals
}
