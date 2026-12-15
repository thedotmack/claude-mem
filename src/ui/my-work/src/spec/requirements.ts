// Every requirement in .scratch/work-state-spec/SPEC.md, numbered by spec section.
// kind "ui" must be tagged on at least one wireframe element (npm run coverage checks).
// kind "backend" and "process" are not screens; `wireframe` says how the wireframe reflects them, if at all.
// kind "retired" keeps a replaced requirement's id, with a note saying what replaced it and when. Ids are never reused.

export type RequirementKind = 'ui' | 'backend' | 'process' | 'retired'

export interface Requirement {
  id: string
  section: string
  kind: RequirementKind
  text: string
  wireframe?: string
}

export const REQUIREMENTS: Requirement[] = [
  // 1. The problem it solves
  { id: 'R1.1', section: '1', kind: 'ui', text: 'Human layer at a glance: what I asked for, who is on it, where it stands, what is next, what came out of it.' },

  // 2. The unit is a human request
  { id: 'R2.1', section: '2', kind: 'ui', text: 'Every line is a human-understandable request; everything under it discloses more as you go deeper.' },
  { id: 'R2.2', section: '2', kind: 'ui', text: 'Requests come from my prompts; prompts that are not requests live underneath as work for one.' },
  { id: 'R2.3', section: '2', kind: 'backend', text: 'The tracker decides whether a new prompt is a new request or belongs to an open one.', wireframe: 'Request detail shows prompts the tracker attached to the request.' },
  { id: 'R2.4', section: '2', kind: 'backend', text: 'The tracker owns the human-facing display text.' },
  { id: 'R2.5', section: '2', kind: 'ui', text: 'One request survives /clear, tool switches and days: it groups every conversation that served it.' },
  { id: 'R2.6', section: '2', kind: 'ui', text: 'Human titles: no jargon, short, not 1:1 with granular records.' },
  { id: 'R2.7', section: '2', kind: 'process', text: 'Title generation cost is visible.', wireframe: 'Owner dropped generation-cost display on Oct 20, 2026: the spend is tiny next to the value. Not shown in the GUI.' },
  { id: 'R2.8', section: '2', kind: 'ui', text: 'A conversation behind a request can be continued from the request page: the owner\'s message is sent to that same conversation and its reply is shown there.' },

  // 3. Layers and progressive disclosure
  { id: 'R3.1', section: '3', kind: 'retired', text: 'Retired 2026-10-27 (My Focus): the layer order is now focus areas (with Other), then requests, then request detail, then granular records. Replaced by R16.1 and R16.2.' },
  { id: 'R3.2', section: '3', kind: 'ui', text: 'Overall request: progress meter, dates, completion and the build story behind it.' },
  { id: 'R3.3', section: '3', kind: 'ui', text: 'My Work is the live inbox of requests: Requests lists every one, as it arrives.', wireframe: 'Reworded 2026-11-28 (My Work design pass, Phase 8): the request cards left with the focus area page’s old board; every request is a row on Requests (Phase 5).' },
  { id: 'R3.4', section: '3', kind: 'ui', text: 'Request detail has sub-cards for the workstreams under one request.' },
  { id: 'R3.5', section: '3', kind: 'ui', text: 'Granular records are a small truncated list of work-state updates and observations together, secondary, rolling in live.' },
  { id: 'R3.6', section: '3', kind: 'ui', text: 'Detail pages stay simple.' },
  { id: 'R3.7', section: '3', kind: 'retired', text: 'Retired 2026-10-27 (My Focus): the goals page is gone; focus areas sit in the MY FOCUS rail above the pages. Replaced by R16.1.' },

  // 4. Views
  { id: 'R4.1', section: '4', kind: 'retired', text: 'Retired 2026-11-28 (My Work design pass, Phase 8): the Cards view left with the focus area page’s old board. An area opens into sub focus cards (Codex D04), and each request is one row (Requests, and an area’s lists).' },
  { id: 'R4.2', section: '4', kind: 'ui', text: 'List view with sorting.' },
  { id: 'R4.3', section: '4', kind: 'ui', text: 'By agent view: a card per agent with its icon and what it is working on, an outer view to the list.' },
  { id: 'R4.4', section: '4, 15.2', kind: 'ui', text: 'A request’s status on the Team board’s rows is a line of split-flap tiles, as wide as its label, that flips when the status changes, like a train departures board.', wireframe: 'Reworded 2026-11-28 (My Work design pass, Phase 8): the List and its table left with the focus area page’s old board; the Team board’s rows keep the split-flap status.' },
  { id: 'R4.5', section: '4', kind: 'retired', text: 'Retired 2026-10-27 (My Focus): the month-by-month report moved to Past focus. Replaced by R16.7.' },
  { id: 'R4.6', section: '4', kind: 'ui', text: 'My Rules page: how I like to work, as if-then blocks.' },

  // 5. What each request shows
  { id: 'R5.1', section: '5', kind: 'ui', text: 'Icon of the agent doing the work.' },
  { id: 'R5.2', section: '5', kind: 'ui', text: 'Who asked (essential in team mode).' },
  { id: 'R5.3', section: '5', kind: 'ui', text: 'When it started.' },
  { id: 'R5.4', section: '5', kind: 'retired', text: 'Retired 2026-11-28 (My Work design pass, Phase 9): a request is a page now, and its details say when it started and, once shipped, when it shipped, with no running time (Codex D07 takes elapsed time out from ahead of the next step; Phase 6 took the timers off Home’s rows).' },
  { id: 'R5.5', section: '5', kind: 'ui', text: 'What stage it is in.' },
  { id: 'R5.6', section: '5, 15.3', kind: 'ui', text: 'Ship estimate, only from measured pace ("at this pace, about Oct 24"), otherwise empty.' },
  { id: 'R5.7', section: '5, 15.4', kind: 'ui', text: 'After ship: Shipped state with follow-ups tagged Docs, Promo or Other; open follow-ups stay visible.' },
  { id: 'R5.8', section: '5', kind: 'ui', text: "What's next, and whose move: bot icon or human icon." },
  { id: 'R5.9', section: '5', kind: 'retired', text: 'Retired 2026-11-28 (My Work design pass, Phase 9): the progress meter left with the request drawer (the card left in Phase 8). A request is a page now, and its details give the percent its memory review read and when (R5.11), with when it started (R5.3) and, once shipped, when (Codex D07).' },
  { id: 'R5.10', section: '5', kind: 'ui', text: 'Work product attached as links (decks, PRs, pages), viewable from the request and goals.' },
  { id: 'R5.11', section: '5', kind: 'ui', text: 'Progress comes from a memory review, not guesses, and shows its evidence.' },
  { id: 'R5.12', section: '5', kind: 'ui', text: 'Deliverables (decks, reports, pages, files the agent made) are linked on the front of the card, one click to open; claude-mem keeps a copy in the project bucket.' },

  // 6. Live behavior
  { id: 'R6.1', section: '6', kind: 'ui', text: 'Runs live off work-state updates.' },
  { id: 'R6.2', section: '6', kind: 'ui', text: "States you can tell apart at a glance: working, done but not yet checked, and so on." },
  { id: 'R6.3', section: '6', kind: 'ui', text: 'Space for people to pick up work.' },
  { id: 'R6.4', section: '6', kind: 'ui', text: 'A real indicator of what is live and what is not.' },

  // 7. Performance, story and self-learning
  { id: 'R7.1', section: '7', kind: 'ui', text: 'Performance and shipping velocity, in human terms, not a raw index.' },
  { id: 'R7.2', section: '7', kind: 'ui', text: 'A real narrative of the build story.' },
  { id: 'R7.3', section: '7', kind: 'ui', text: 'Preferences extracted for how I like to work feed self-learning (My Rules).' },
  { id: 'R7.4', section: '7', kind: 'retired', text: 'Retired 2026-11-28 (My Work design pass, Phase 8): the recap left the focus area page (its hero image was a sample placeholder; no daily image is made from real records). The build story is its own page (Phase 7).' },

  // 8. Where it lives
  { id: 'R8.1', section: '8', kind: 'ui', text: 'Replaces the localhost:377** viewer; fully local and live.' },
  { id: 'R8.2', section: '8', kind: 'retired', text: 'Retired 2026-11-28 (My Work design pass, Phase 8): the sample’s Connect Claude.ai / Connect ChatGPT buttons sat in the area page’s recap, which left. The Cloud Sync offer and Workspace’s account link are the way to cloud sync.' },
  { id: 'R8.3', section: '8', kind: 'process', text: 'Ships as the flagship claude-mem 14.0.0+ open-source release.' },
  { id: 'R8.4', section: '8', kind: 'backend', text: 'Tinybird telemetry on how agents adhere to work state.' },

  // 9. TeamBrain
  { id: 'R9.1', section: '9', kind: 'ui', text: 'TeamBrain is a natural extension of the same GUI, not a separate app.' },
  { id: 'R9.2', section: '9', kind: 'ui', text: 'Team work-state board: work collisions, roles, delegation, everyone in sync.' },
  { id: 'R9.3', section: '9', kind: 'ui', text: '"Who asked" is essential in team mode.' },
  { id: 'R9.4', section: '9', kind: 'ui', text: 'Self-serve PLG: buy the team plan from inside the product.' },
  { id: 'R9.5', section: '9', kind: 'process', text: 'Quality bar: no "colorful mess"; real design attention.', wireframe: 'Grayscale wireframe; color decisions belong to the mockup pass.' },

  // 10. Look and feel
  { id: 'R10.1', section: '10', kind: 'process', text: 'Clarity like Basecamp and Patreon; AI SDK Agents patterns as reference.', wireframe: 'AI Elements and the AI SDK Agents patterns are a design reference, not a required kit; Aceternity components sit alongside them.' },
  { id: 'R10.2', section: '10', kind: 'ui', text: 'Subtle drop shadows that give surfaces texture, not one on everything; nothing harsh.' },
  { id: 'R10.3', section: '10', kind: 'ui', text: 'React on a real UI kit, not plain HTML.' },
  { id: 'R10.4', section: '10', kind: 'ui', text: 'Agent icons on their work; the cmem brain mark is the only logo.' },
  { id: 'R10.5', section: '10', kind: 'ui', text: 'Clean, uncluttered text.' },

  // 11. Design state and process
  { id: 'R11.1', section: '11', kind: 'ui', text: 'Mobile designed for human eyes and thumbs.' },
  { id: 'R11.2', section: '11', kind: 'process', text: 'Visual design goes through image mockups with the UI Redesign skill, run by Codex.', wireframe: 'Superseded on Oct 26, 2026: the owner asked for Aceternity components built straight into the React app, any of them, skeuomorphic included.' },

  // 12. Truth rules
  { id: 'R12.1', section: '12', kind: 'ui', text: 'Real data only, never simulated; empty states instead of invented numbers.' },
  { id: 'R12.2', section: '12', kind: 'ui', text: 'Show what a person needs to decide, not raw counts.' },
  { id: 'R12.3', section: '12', kind: 'ui', text: 'Lead with what matters to the reader.' },

  // 13. Home and on the go
  { id: 'R13.1', section: '13', kind: 'ui', text: 'The same UI runs at home (localhost) and on the go (cmem.ai).' },
  { id: 'R13.2', section: '13', kind: 'ui', text: "Other machines' agents show alongside local ones, already synced." },
  { id: 'R13.3', section: '13.1', kind: 'backend', text: 'Replay rows in write order, then source device and row.' },
  { id: 'R13.4', section: '13.2', kind: 'ui', text: 'Say which agent and machine did the work; device name when the agent is unknown.' },
  { id: 'R13.5', section: '13.3', kind: 'backend', text: 'Groupings, titles, goals runs and rules sync as append-only records.' },
  { id: 'R13.6', section: '13.4', kind: 'backend', text: 'Turn work-state sync on, accounting for clients before 13.29.' },
  { id: 'R13.7', section: '13.5', kind: 'ui', text: 'Changes made on the web are written from a "web" device and pulled down by every machine.' },
  { id: 'R13.8', section: '13.6', kind: 'retired', text: 'Retired 2026-11-28 (My Work design pass, Phase 10): the per-machine freshness list ("MacBook, synced 4 min ago") was the sample\'s, in My Rules\' right rail, which went (Claude D13). Real data records only this computer; Machine and sync shows it and cloud sync.' },

  // 14. My Rules
  { id: 'R14.1', section: '14', kind: 'retired', text: 'Retired 2026-10-27 (My Focus): the nav is MY FOCUS (areas, Other, Suggested), then My Work, then My Rules. Replaced by R16.1.' },
  { id: 'R14.2', section: '14', kind: 'ui', text: 'Learned rules not yet approved wait on My Rules\' Suggestions tab, one at a time with their scope, until the owner decides them.', wireframe: 'Reworded 2026-11-28 (My Work design pass, Phase 10): suggestions left each scope for a tab of their own (Codex D10); the strength chips went (Claude D15).' },
  { id: 'R14.3', section: '14', kind: 'ui', text: 'Rule block: When, Then, Why (dated quotes), Strength, Status.' },
  { id: 'R14.4', section: '14', kind: 'ui', text: 'Replaced rules stay reachable: the rule that replaced them lists them, with the date each was replaced, under Earlier versions.', wireframe: 'Reworded 2026-11-28 (My Work design pass, Phase 10): In use is one row per rule in use (Claude D16), so a replaced rule shows in the opened row of the rule that replaced it.' },
  { id: 'R14.5', section: '14', kind: 'ui', text: 'Grouped by scope: everywhere, then per product or project, then per situation.' },
  { id: 'R14.6', section: '14', kind: 'ui', text: 'Within a scope, rules the owner wrote or approved come first, grouped apart from learned ones.' },
  { id: 'R14.7', section: '14', kind: 'ui', text: 'Then sorted by strength (times seen × recency); newer wins a conflict.' },
  { id: 'R14.8', section: '14', kind: 'ui', text: 'Rules merge request-progress preferences and owner-goals "how they want work done"; source is shown.' },
  { id: 'R14.9', section: '14', kind: 'ui', text: 'Owner can approve, edit, turn off or add a rule.' },
  { id: 'R14.10', section: '14', kind: 'ui', text: 'Machine and sync’s Focus review shows when the owner-goals and request-progress runs last finished, on which machine, the review’s progress, and Review now.', wireframe: 'Reworded 2026-11-28 (My Work design pass, Phase 4): the refresh buttons on My Goals and My Rules became the one Focus review on Machine and sync. Cost part dropped by the owner on Oct 20, 2026.' },
  { id: 'R14.11', section: '14', kind: 'ui', text: 'On the web, Refresh queues a run for the next online machine.' },
  { id: 'R14.12', section: '14', kind: 'ui', text: 'request-progress gets a Refresh button too.' },
  { id: 'R14.13', section: '14', kind: 'ui', text: 'At home, Refresh runs on the local worker, which reads the Claude Code and Codex transcripts; the web cannot.' },
  { id: 'R14.14', section: '14', kind: 'ui', text: 'Strength reads in human terms: times seen, latest date, and whether the owner set it or it was learned.' },

  // 15. Decisions
  { id: 'D1', section: '15.1', kind: 'retired', text: 'Retired 2026-10-27 (My Focus): the combined-progress rule (reviewed requests only) now applies to the area header, and the card chip names the area, Other, or Sorting…. Replaced by R16.2 and R16.5.' },
  { id: 'D5', section: '15.5', kind: 'retired', text: 'Retired 2026-11-28 (My Work design pass, Phase 8): the request card that played an agent-only request’s lines into its human title left with the focus area page’s old board. A request still being named reads "New request, title being written" on its row (R2.6).' },
  { id: 'D6', section: '15.6', kind: 'process', text: 'Each Refresh shows its last run cost; My Rules shows the week’s title cost.', wireframe: 'Owner dropped generation-cost display on Oct 20, 2026: the spend is tiny next to the value. Not shown in the GUI.' },
  { id: 'D7', section: '15.7', kind: 'ui', text: 'Approved rules are written to ~/.claude-mem/MY-RULES.md and loaded with user-level instructions; never project files; approved only.' },

  // Added with the My Goals pass (append only)
  { id: 'R3.8', section: '3', kind: 'retired', text: 'Retired 2026-10-27 (My Focus): mined focus areas become suggested areas, and asks show as Not started rows under their area, each with dated quotes. Replaced by R16.2 and R16.4.' },
  { id: 'R3.9', section: '3', kind: 'retired', text: 'Retired 2026-10-27 (My Focus): request progress rolls up into its focus area header; goals are one sentence on an area. Replaced by R16.2.' },

  // 16. My Focus (added 2026-10-27, append only): focus areas are the top level of My Work.
  { id: 'R16.1', section: '16', kind: 'retired', text: 'Retired 2026-11-27 (My Work design pass, Phase 3): the MY FOCUS rail and its phone chip row are gone. One bar holds the places (src/ui/app-places.ts); focus areas, Other and Suggested are reached from Focus areas.' },
  { id: 'R16.2', section: '16', kind: 'ui', text: 'A focus area’s page: its name, goal sentence and picture; its sub focus cards (or its list); asks with no work yet as Not started rows with the day asked and Copy prompt; "About this area" (why it is here, how often and when I asked, what shipped, sharing); and "Area options" to Rename, Edit goal, Merge into…, reorder, Share and mark Done.', wireframe: 'Reworded 2026-11-28 (My Work design pass, Phase 8; Claude D10, Codex D04): the combined progress, its footnote and "N of N requests reviewed" are gone, and the header’s words, sharing and menu moved to the page’s foot.' },
  { id: 'R16.3', section: '16', kind: 'ui', text: 'Other is a permanent bucket for requests that fit no area, with its own header; it is never an area.' },
  { id: 'R16.4', section: '16', kind: 'ui', text: 'Suggested areas wait in a decision queue with Keep, Rename, Merge and Dismiss; each decision can be undone, and a refresh never overrides it.' },
  { id: 'R16.5', section: '16', kind: 'ui', text: 'Each request shows its area chip: the area\'s name, Other, or "Sorting…" until a refresh places it.' },
  { id: 'R16.6', section: '16', kind: 'ui', text: 'Move to… on a request puts it in another area or Other; my move wins over any later automatic placement.' },
  { id: 'R16.7', section: '16', kind: 'ui', text: 'Past focus holds areas marked done and what I asked for most, month by month.' },

  // 17. Shared focus page (added 2026-10-29, append only): share a focus area as a page people and agents comment on.
  { id: 'R17.1', section: '17', kind: 'ui', text: 'Share a focus area as a page by link (cmem.ai/focus/…), from the area menu; the area shows that it is shared.' },
  { id: 'R17.2', section: '17', kind: 'ui', text: 'People and agents can comment on the shared page; the owner reads and answers the comments from My Work.' },
  { id: 'R17.3', section: '17', kind: 'ui', text: 'When shared, it keeps updating and adding what belongs to the area, but nothing new and unrelated that the people it is shared with would not want to see (situational awareness): only requests placed in that area, never other areas or Other.' },
  { id: 'R17.4', section: '17', kind: 'ui', text: 'Stop sharing at any time; the link stops working for everyone, and sharing again makes a new link.' },
  { id: 'R17.5', section: '17', kind: 'backend', text: 'The shared page carries display text only: no prompts, quotes, transcripts, evidence links, files or machine names.', wireframe: 'to-shared-focus.ts builds the page; cmem.ai keeps only the shared shape (claude-mem-pro src/lib/focus-share/snapshot.ts).' },

  // 18. Account (added 2026-11-05, append only): the cloud viewer is where viewer accounts land, so billing is reachable from it.
  { id: 'R18.1', section: '18', kind: 'ui', text: 'On the cloud viewer only, the Workspace page (the bar’s "…") links "Account & billing" to cmem.ai/account. My Work served from this computer shows no such link.' },
]

export const REQUIREMENTS_BY_ID = new Map(REQUIREMENTS.map((requirement) => [requirement.id, requirement]))
