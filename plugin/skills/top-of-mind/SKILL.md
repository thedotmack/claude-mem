---
name: top-of-mind
description: Keep the user's standing rules and the tools for their jobs in top of mind, the short list Claude-Mem checks on every prompt. Use when the user repeats a rule, corrects a reach for the wrong tool or approach, or names the tool for a job; and before writing a helper's brief, to see which rules and tools fit its task.
---

# Top of mind

Top of mind is a short list of the user's rules and tools. Each one is a mark on the observation where they said it, so the evidence stays in memory and the mark only points at it. Before each prompt, Claude-Mem asks which items fit that prompt and hands the agent those lines, and nothing when none fit.

Items move on their own. When they say a rule again, or an agent opens the marked observation, the item moves up. When they correct a reach for it, it moves down, and one correction can take it off the list until they repeat it or an agent opens it. Time moves everything down, so something that never comes back fades out of the list. It stays searchable in memory.

## When to mark

Mark something when it has earned a place on the list:

- **They repeat a rule.** They have said it before, and they are saying it again. Search memory first: if the earlier time is there, mark the observation where they said it.
- **They correct a reach.** An agent used the wrong tool or approach and they said what to use instead. Mark the right tool with `kind: "tool"`, and if the wrong one is already marked, mark it again with `event: "correction"`.
- **They name the tool for a job.** "Videos go through the OpenRouter script", "use my image credentials". Mark it as a tool, with `skill` pointing at where the steps are.

One strong reaction is not a repeat. When they were angry once about something unusual, like a flat that takes no packages, that was about judgment in that search, not a rule for every search after it. Leave it unmarked unless they say it again.

## The tools

`top_of_mind_mark` writes a mark:

- `observation`: the observation where they said it. A local id from search works, as does an `observation:<43 characters>` id.
- `kind`: `rule` or `tool`.
- `text`: one line, at most 280 characters. For a rule, their own words. For a tool, what it is for.
- `skill`: where the steps are, for a tool: a skill name, an `observation:<43>` id or an https link.
- `status: "off"` takes an item out of top of mind when they say it no longer applies.
- `event: "correction"` records that they corrected a reach for an item already marked. Marking an item again without it records a repeat.

`top_of_mind` reads the list:

- With `prompt`, it answers only the lines that fit that prompt, or says nothing fits. If it says top of mind was not checked, read the whole list instead. Use it on the task of a helper you are about to brief, and paste the lines into the brief.
- Without a prompt, it lists everything in top of mind, highest first, with each item's score and ids.

Top of mind syncs through Cloud Sync, so a mark made here reaches their other computers and cmem.ai.
