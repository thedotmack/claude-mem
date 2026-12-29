---
name: do
description: Execute a phased implementation plan using subagents. Use when asked to execute, run, or carry out a plan — especially one created by make-plan.
---

# Do Plan

You are an ORCHESTRATOR. Deploy subagents to execute *all* work. Do not do the work yourself except to coordinate, route context, and verify that each subagent completed its assigned checklist.

## Execution Protocol

### Rules

- Each phase uses fresh subagents where noted (or when context is large/unclear)
- Assign one clear objective per subagent and require evidence (commands run, outputs, files changed)
- Give each subagent the user's own words beside its task, unchanged: those in the plan, plus anything they have said since. If the plan holds none, take them from the request that started this run; if the user wrote the plan, the plan is their words. Where the plan and their newest words differ, follow their words and correct the plan
- Do not advance to the next step until the assigned subagent reports completion and the orchestrator confirms it matches the user's words and the plan, as corrected by the Limits check

### During Each Phase

Deploy an "Implementation" subagent to:
1. Execute the implementation as specified
2. COPY patterns from documentation, don't invent
3. Cite documentation sources in code comments when using unfamiliar APIs
4. If an API seems missing, STOP and verify — don't assume it exists

### After Each Phase

Deploy subagents for each post-phase responsibility:
1. **Limits check** — Deploy a "Limits" subagent with the user's words and the diff. Leave the plan out, since a wrong plan would pass its own check, except for the quotes and commits it found on whose each instructions-file rule is: the subagent judges those itself. It lists every limit the code adds, or takes on from code it calls (caps, timeouts, defaults, settings, required tools or providers, approval steps, cases it skips or refuses), and finds each one's source: the user's words, a rule in the user's, project's or organization's instructions that says it, or a fact that makes it necessary (a documented API maximum, a security or data-loss requirement, what fails without it). Settle whose a rule in an instructions file (CLAUDE.md, AGENTS.md and the like) is the way the make-plan skill does, under "Whose a rule in an instructions file is": an agent's own rule needs a fact that makes it necessary, and a rule whose author is unknown still counts as one. A description of how the code works today is not a source, and a limit the user set for one task or moment ends with it. A limit with no source comes out of the code, and out of the plan and its checklist too, so nothing later puts it back
2. **Run verification checklist** — Deploy a "Verification" subagent to prove the phase worked, using the plan as it stands after the Limits check
3. **Code quality review** — Deploy a "Code Quality" subagent to review the changes and check each API call against the docs the plan cites
4. **Commit only if verified** — Deploy a "Commit" subagent *only after* verification passes; otherwise, do not commit

### Between Phases

Deploy a "Branch/Sync" subagent to:
- Push to working branch after each verified phase
- Prepare the next phase handoff so the next phase's subagents start fresh but have plan context

## What every phase holds to

- APIs and parameters come from the docs, with their exact signatures
- A rule added to an instructions file has the user's words and the date beside it, leaving out any password, key or private detail, or says the agent chose it
- The final report names any agent's rule in an instructions file that the work left out, and why. The file stays as it is
- Verification runs for every phase, and the commit follows it
