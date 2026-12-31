---
name: top-of-mind
description: Keep the user's standing rules and the tools for their jobs in top of mind, the short list Claude-Mem checks on every prompt. Use when the user repeats a rule, corrects a reach for the wrong tool or approach, or names the tool for a job; and before writing a helper's brief, to see which rules and tools fit its task.
---

# Top of mind

Top of mind is every rule and tool the user keeps repeating, plus their whole how-to graph: the jobs they keep asking for and the steps of each. Each one is a mark on the observation where they said it, so the evidence stays in memory and the mark only points at it. Before each prompt, Claude-Mem asks which items fit that prompt and hands the agent those lines, and nothing when none fit.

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
- `kind`: `rule`, `tool` or `how`.
- `text`: one line. For a rule, their own words. For a tool, what it is for.
- `skill`: where the steps are, for a tool: a skill name, an `observation:<43>` id or an https link.
- `status: "off"` takes an item out of top of mind when they say it no longer applies.
- `pinned: true` keeps an item before everything else, whatever its score, when they say to always keep it up. `false` lets it move again. It isn't a repeat, and you can leave `text` out.
- `event: "correction"` records that they corrected a reach for an item already marked. Marking an item again without it records a repeat.

For a step of the how-to graph, use `kind: "how"` with:

- `node`: its key, lower-case words joined by `-`, levels by `/`, like `publish-a-blog-post/newsletter`.
- `parent`: the key of the node above it. Leave it out for a job at the top.
- `text`: the step in one line. `narrative`: the full steps. `title`: a short name.
- `links`: other node keys a step points to. `sources`: related `observation:<43>` ids.

A how node needs no observation: it is its own record. Every step that is on is always checked, so add a node for a job they keep asking for, not for something they asked once.

`top_of_mind` reads the list:

- With `prompt`, it answers only the lines that fit that prompt, or says nothing fits. If it says top of mind was not checked, read the whole list instead. Use it on the task of a helper you are about to brief, and paste the lines into the brief.
- Without a prompt, it lists everything in top of mind, highest first, with each item's score and ids.

## The note on a prompt

When a prompt asks for a job in the graph, the note names the job, its first step, and the choices under it, each with an `Open: top-of-mind:<node>` link. Pass that link to `get_observations` to read the full steps. When a prompt asks for a job the graph does not cover, nothing is shown and Claude-Mem records a miss.

## Learned steps

A miss is a prompt that asked for a job the graph does not cover, a `top_of_mind` call of yours that found no step for its job, or a memory search of yours that found nothing. After the turn it happened in, Claude-Mem's memory observer re-observes that turn and earlier ones in the background, through its normal queue, and the observation it writes is saved as a how node. The next prompt for that job can be answered from it.

- **Turn it off** when the steps are wrong: mark it with `status: "off"`. It is never learned again unless they turn it back on.
- Marking it again with `top_of_mind_mark` (`kind: "how"`, its `node`) records a repeat, as for any node.

## Importing a graph

A whole graph can be imported from a JSON file with `npx claude-mem top-of-mind import <path>`. Importing the same file again changes only what changed, and `--off` takes out what that file added. An entry can say when it came up before with `"dates": ["2006-04-09", "2019-09", "2021"]`, which gives it its first place in the order, and `"pinned": true` always keeps it up. Import a graph only when the user asks for it.

Top of mind syncs through Cloud Sync, so a mark made here reaches their other computers and cmem.ai. Installs from before how-to steps arrived don't receive them.
