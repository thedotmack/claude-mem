---
name: top-of-mind
description: Keep the user's standing rules and the tools for their jobs in top of mind, the short list cmem.ai checks on every prompt. Use when the user repeats a rule, corrects a reach for the wrong tool or approach, or names the tool for a job; and before writing a helper's brief, to see which rules and tools fit its task.
metadata:
  version: "0.1.0"
---

# Top of mind

Top of mind is a short list of the user's rules and tools, kept in their Claude-Mem memory on cmem.ai. Each one is a mark on the observation where they said it, so the evidence stays in memory and the mark only points at it. Before each prompt, this plugin asks cmem.ai which items fit that prompt and hands the agent those lines, and nothing when none fit.

A how-to graph, the steps of the jobs they keep asking for, is imported on their computer with `npx claude-mem top-of-mind import <path>`; its steps reach this list once cmem.ai reads them.

Items move on their own. When they say a rule again, or an agent opens the marked observation with `get_observations`, the item moves up. When they correct a reach for it, it moves down, and one correction can take it off the list until they repeat it or an agent opens it. Time moves everything down, so something that never comes back fades out of the list. It stays searchable in memory.

## When to mark

Mark something when it has earned a place on the list:

- **They repeat a rule.** They have said it before, and they are saying it again. Search memory first (`memory_search`, then `timeline`): if the earlier time is there, mark the observation where they said it.
- **They correct a reach.** An agent used the wrong tool or approach and they said what to use instead. Mark the right tool with `kind: "tool"`, and if the wrong one is already marked, mark it again with `event: "correction"`.
- **They name the tool for a job.** "Videos go through the OpenRouter script", "use my image credentials". Mark it as a tool, with `skill` pointing at where the steps are.

One strong reaction is not a repeat. When they were angry once about something unusual, like a flat that takes no packages, that was about judgment in that search, not a rule for every search after it. Leave it unmarked unless they say it again.

## The tools

Both come from the cmem.ai memory connector (the plugin's Connectors tab).

`top_of_mind_mark` writes a mark:

- `observation`: the `observation:<43 characters>` id of the observation where they said it, as `memory_search` and `get_observations` show it.
- `kind`: `rule` or `tool`.
- `text`: one line, at most 280 characters. For a rule, their own words. For a tool, what it is for.
- `skill`: where the steps are, for a tool: a skill name, an `observation:<43>` id or an https link.
- `status: "off"` takes an item out of top of mind when they say it no longer applies.
- `event: "correction"` records that they corrected a reach for an item already marked. Marking an item again without it records a repeat.

`top_of_mind` reads the list:

- With `prompt`, it answers only the lines that fit that prompt, or says nothing fits. Use it on the task of a helper you are about to brief, and paste the lines into the brief.
- Without a prompt, it lists everything in top of mind, highest first, with each item's score and ids.

Marks made here reach their computers through Cloud Sync, and marks made there show up here.

On their computer, a prompt that asked for a job the graph does not cover can teach Claude-Mem the steps from past work: it saves a how node labelled "learned from past work, not confirmed". Confirming it (marking it again) or turning it off (`status: "off"`) is done on their computer, where `top_of_mind_mark` takes how nodes.
