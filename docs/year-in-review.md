# Your Claude-Mem 2026 Year in Review

Open your recap on the computer where Claude-Mem saved your work. All your supported tools on that computer can contribute to the same recap. You can watch and share for free. Reopen the file to watch again.

| Where you work | How to open the recap |
| --- | --- |
| Claude Code or Grok Build with the full plugin | Type `/2026`. If that name is taken, use `/claude-mem:2026`. |
| Codex with the Claude-Mem plugin | Type `$2026` after installing with `npx claude-mem@latest install`. If the shortcut is missing or taken, use `$claude-mem:2026`. |
| Other clients | Run `npx claude-mem@latest 2026` in a local terminal. |

You need a version that includes the command, Node.js, Bun and eligible local history. For an existing npm installation, run `npx claude-mem@latest update` after release and start a new client session. If you installed through a plugin marketplace, update that plugin too. A client can cache its own copy.

The terminal command works without a running worker. Use `--no-open` to print the local file link without opening a browser. In a hosted agent, container or shared channel, run the command yourself on the original computer.

## What you’ll see

The recap plays automatically. With reduced motion enabled, you go straight to the cards. Choose **Share My Card** to pick a design and size. You can share, copy or save the PNG depending on your browser. You choose where to post it.

[Watch @thedotmack’s public film](https://claude-mem.ai/2026/thedotmack) to see how a published recap works. Choose **Share** to copy the film link. Running the local command creates your recap on this computer. It does not reserve a username or upload a page.

In **Share My Card**, each card has a suggested caption. **Copy caption and link** copies the visible text and the public [Wrapped page](https://cmem.ai/2026). Sharing a PNG never attaches a caption or a link to the local report. **Draft on X** opens the visible caption and public link in a composer. Attach your saved image there if you want it included. Nothing posts automatically.

The private end screen can illustrate a handoff between your top two tools. If you used one tool it shows an example destination. No memories are transferred by watching the recap. A device cannot verify account access on its own. Sign in to check eligibility, connect an existing plan or manage sync. Cloud Sync is 30 days free, then $12/month. Cancel anytime.

The recap can show which tools you used most. It counts distinct eligible sessions by their recorded source. A session with ten memories still counts once, regardless of duration. Legacy sessions can carry a default label. Unrecognized sources are left out of the tool breakdown, and a tie has no single winner.

The recap uses eligible local records from calendar year 2026. Remote copies, imports and explicit recap commands are excluded. A new installation with no qualifying history explains how to get started. By default the report omits saved titles. Only use `--with-titles` if you want them included in the HTML file. The PNG cards omit titles.

## Cloud Sync is optional

Your agents can already share one local history. Cloud Sync makes new memories available to your connected agents wherever you work. After the cards, you can explore a trial, connect an existing account or check sync status. Opening the recap does not start a trial. The website checks your signed-in account after you choose to continue. The cards and the link to Cloud Sync contain no tool breakdown or memory text.

If you set up local memory and have no previous Cloud Sync activity on this computer, the end slide shows **Bring your memory everywhere.** above **Start my free 30-day trial**. Your memory count stays with your active days. You can still choose **Share My Card** to open the card picker. Dismiss the offer to put sharing first for the rest of the recap. Signing in alone won’t start a trial.

## Other plugins

The dedicated Cursor, Grok Bot, Cowork and OpenClaw plugins include instructions for using the terminal command. Each plugin needs its own update. A bot or remote workspace cannot read history from your personal computer through this command.

## Wrapped launch handoff

Keep `plugin/skills/2026/scripts/launch.json` blank until the opening post of the X thread is public.
Set only `postUrl` to the permalink from @Claude_Memory in the form
`https://x.com/Claude_Memory/status/<numeric-id>`. Remove tracking parameters.
An empty or invalid URL disables invitations and the X link. The recap still works.
The file ships with the plugin. Changing it requires distributing an updated build.

Before release, use a test profile with local 2026 history and approved hooks.
Check Claude Code and Codex in a terminal and in their desktop coding sessions.

1. Start a new session. Verify the local memory and active-day counts and try
   `/2026` in Claude or `$claude-mem:2026` in Codex. Use a separate fresh profile
   to test each first impression. For a native panel, the detached helper waits up to 12 seconds for
   local counts without blocking startup. Text-only hosts budget about 180 ms.
   If a full count takes longer, a recent eligible memory can confirm the
   invitation without showing a count. The detached helper checks the latest
   16 observation rows with the recap's normal rules, including privacy,
   deletion and duplicate prompt checks. If none qualify, the full count
   continues in the background. A later session can use the result.
2. If a background startup never showed a panel, try the first invitation
   again at compaction. After a visible welcome, check compaction after 24 hours.
   All hosts using the same local data directory share four opportunities at most,
   one per rolling day. A native panel and a text invitation share one
   reservation. The hook no longer prints a second menu beside a panel.
   A visible panel, a native action or an issued text invitation uses a turn.
   Menu lines issued by older versions still count. When both a line and a
   panel used the same turn, the later time sets the cooldown.
   A background window or an ambiguous failure leaves the turn available
   for a native retry. A crashed helper's reservation expires after 75 seconds.
   When a process or dependency definitely failed before display, the next
   eligible hook within six hours can issue that reminder as text instead.
   It rechecks local history, preferences and dismissal before claiming.
   The command follows the current host, even after switching clients.
   After the welcome and optional compact reminder, follow-ups
   are eligible on days three and seven. Missed slots are skipped.
3. Click the memory count to show keyboard hints on the buttons. Press Enter with the field empty
   to open the first post on X. Type `/2026` and press Enter for the recap.
   Press Esc to permanently dismiss this campaign for the local profile.
   Try the recap button and **×** (permanent dismissal) in each layout. Try **Our year on X** in the dual layout. Check that typing in the host composer
   still works normally. A visible panel has no countdown. Switching apps or windows hides it.
   Returning to the original window restores the same invitation. Closing that
   window retires the panel. The ordinary reminder limits still apply.
4. Verify the thread opens only on request and never likes or reposts anything.
   **Our year on X** opens the community story. The end screen invites a
   voluntary repost next to **Share My Card** while the campaign is live.
   **Repost on X** opens the same post. The user decides what to share on X.
   Choosing X from the invitation or keyboard menu, dismissing it, or
   saving a nonempty interactive recap ends reminders across clients
   sharing this profile. The recap command still works afterward.

### Measuring recap runs

When anonymous telemetry is enabled, the launcher reports one
`wrapped_2026_started` per render attempt after it finds Bun. A saved recap
reports `wrapped_2026_generated`, a saved empty-history page reports
`wrapped_2026_empty`, and a render error or timeout reports `wrapped_2026_failed`.
A saved file does not prove anyone opened or watched it. Delivery is best effort,
so some starts can lack a result. Missing Bun and failures before the launcher
starts are outside these counts.

Filter `trigger` to `skill` for direct agent launches, `cli` for the terminal
command, `menu` for its interactive menu or `popup` for the native button
and shortcut. Each retry is a new attempt. Count distinct anonymous IDs for
reporting installations. Exclude popup clicks and host skill loads from run
totals to avoid double counting. Help, dismissal, opening X, CI, `--no-open`
and reopening the saved HTML do not report runs. Set `DO_NOT_TRACK=1` to
opt out. No report contents, arguments, paths or error text are sent.

### Comparing invitations

Native installations randomly choose one of two layouts with equal probability on first use. Only the choice is saved locally. Claude and Codex share it in the same profile. The single layout shows **Reveal my 2026** and **×**. The dual layout also shows **Our year on X**. Focusing the shortcut field exposes the X destination before Enter acts. Both layouts preserve the keyboard controls, quiet period, maximum invitation count and permanent dismissal.

For each `wrapped_layout` on `wrapped_2026_popup_shown`, count distinct installations with `outcome=view_recap` divided by distinct installations shown that layout. Compare dismissals, passive closures and X opens separately. Exclude events without a layout. Use the same campaign window for each group. Text fallbacks do not enter the comparison. No account or billing identifier is added to client events.

When the popup passes its assigned layout directly to the launcher,
`wrapped_2026_started`, `wrapped_2026_generated` and eligible live actions
carry that same `single` or `dual` label with `trigger=popup`. Other launch
paths and older popups without an assigned layout omit it. The layout stays
out of the saved report, links and checkout.

### Measuring the 2026 invitation

With [anonymous telemetry](https://docs.claude-mem.ai/telemetry) enabled, the native
panel reports one `wrapped_2026_popup_shown` event when it closes. The OS must
report a visible panel or a person must activate a control. Counts can lag by
the time the panel stays open. Background skips, text fallbacks and the manual
menu are excluded. No memory totals, titles, typed text or paths are included.

Count distinct anonymous telemetry IDs for reach. Filter the same event by
`outcome = view_recap` or `outcome = support_x` for button or shortcut use.
The other outcomes are `dismissed` and `closed`. Opening X does not confirm a
repost. Reopening the saved HTML makes no network requests.

For persistent panels, `wrapped_2026_delivery` with `outcome=visible` also
reports the first visible frame, once per panel. Returning to the window
does not add displays. For immediate reach, deduplicate these IDs with
`wrapped_2026_popup_shown` IDs. Do not add the two event counts. Only the
latter supplies final outcomes after an action or window closure.

For builds with `delivery_version=v2`, take the union of this event and
`wrapped_2026_delivery` to count distinct installations reporting an invitation
check. The latter records reasons such as cooldown, no foreground window,
text fallback or empty history. Repeated early skips for the same profile,
host, command, trigger and reason are limited to one per 24 hours. An install
can report a skip and later see the invitation. Never sum those groups.
Checks exclude filtered projects and opt-outs. A check alone does not
establish eligibility. Installer completions use a different ID from
worker updates and popups. Keep those counts separate.

`text_only` records a regular hook message. `fallback_offered` records a
message issued after a confirmed failure before display. Neither proves
that the host displayed the text. Neither counts as a visible panel or
joins the layout comparison. `context_full` means the hook could not
reserve room for a text message. [Claude measures each hook field separately](https://code.claude.com/docs/en/hooks#json-output).
The hook reserves 512 characters in Claude's `systemMessage` even when
`additionalContext` is full. Codex retains a 512-byte reserve in the
serialized result. When space is tight the hook preserves the response
and reminder budget. A native panel can still launch independently.

For `outcome=stats_failed`, both the panel and text hook can include a
fixed `error_category`. A missing file at the initial hook check still
reports `no_database`. A successful scan without qualifying local records
reports `empty`. A scan still running at the deadline stays `text_pending`
or `stats_pending`, even if it encounters an error later.

| Category | What the local check established |
| --- | --- |
| `history_missing` | The history file was missing during the scan. |
| `history_unavailable` | The local file could not be read or opened. |
| `schema_unready` | The file was empty or lacked required tables or columns. |
| `database_busy` | SQLite reported a busy or locked database. |
| `stats_spawn` | The statistics worker could not start. |
| `stats_unknown` | The scan failed without a recognized reason. |

These categories carry no memory counts, paths, process output or error text.
They use the same consent and reporting limits as other delivery checks.

For `outcome=helper_failed`, newer clients can include a fixed `error_category`.
`runner_spawn` means the hook could not start the detached helper.
`native_spawn` means the helper could not start the native process.
On Windows the packaged script sends a startup signal and waits for a
fixed acknowledgement before loading WPF. A silent exit with code 1 before
this handshake is `wpf_start`. It confirms that the panel could not have
appeared. It does not identify the cause. The launcher keeps the system's
script policy and ignores error text.
On Windows, `wpf_load`, `wpf_layout` and `wpf_window` identify a failure while
loading WPF, constructing the layout or preparing the window before display.
`startup_timeout` means the 20-second startup timer expired. `early_exit`
means the process exited unsuccessfully without identifying a stage.
`empty_reply` and `invalid_reply` describe missing or malformed replies.
A category alone cannot establish that a policy blocked the script.
No process output, exception text, paths, exit codes or process IDs are sent.
A malformed final reply after a confirmed visible frame counts as a closure
and cannot trigger a button action.

When telemetry is explicitly enabled, the automatically opened local preview
can report `wrapped_2026_action` once per action for up to three minutes.
`recap_opened` requires a visible, nonempty preview with at least half the
film, personal score or front card in view. `cards_seen` requires at least
half the front card in view. Skipping the film or using reduced motion can
record both without `film_finished`, which means playback reached the end.
These signals measure browser visibility. They cannot tell whether someone
watched. A download or Cloud Sync click records intent.

The live receiver requires explicit permission even where anonymous run
counts are enabled by default. It honors `DO_NOT_TRACK=1` and browser Do Not
Track signals. Browser restrictions, a hidden tab, an expired preview or
an unavailable receiver can leave a generated report without an open signal.
Reopening the saved report is always offline.

Deploy the website redirects for `/2026/sync` and `/2026/sync/popup` before releasing this client. The saved HTML uses these plain URLs. With explicit live telemetry, `cloud_cta_seen` and `trial_offer_seen` require at least half the corresponding button to enter the visible viewport. The latter covers only the explicit trial offer. `trial_offer_clicked` is a subset of `cloud_clicked`. `x_draft_clicked` records a request to open the X composer. None of these actions confirms an external conversion.

The trial offer and **Explore Cloud Sync** use those plain paths. With
evidence of earlier access or partial setup, **Connect another agent**
opens `https://cmem.ai/connect`. With local sync settings, **Check sync
status** and **Manage Cloud Sync** open `https://cmem.ai/account` for plan
and device details. A receipt shows that a memory synced in the past.
The website checks current access after sign-in. The recap sends no
account, device or agent details with any link.

The website assigns the fixed checkout label `trial_entry=wrapped_popup`
to trial links opened from a panel recap. Count distinct accounts on the server's
`cloud_sync_trial_started` event with that entry and `campaign=year_in_review_2026`.
A direct recap keeps `trial_entry=skills`. Account and connection links
carry no checkout label. Compare these aggregate counts
separately. One person can have multiple installations, a trial can start later,
and no account-to-installation join is made.

### Where the popup appears on macOS

In Claude Desktop and Codex Desktop, the popup centers 12 points above
the message box when macOS exposes its position. It follows the box when
you toggle the sidebar. This uses existing Accessibility access to check
control roles and bounds. It never requests permission or reads your draft.
In supported terminals it centers horizontally near the bottom of the
active window, without reading terminal contents. When geometry is unavailable,
the popup falls back to the window or screen center.

### Where keyboard shortcuts work

Claude Code and Codex session hooks can show a message. They don't control
the chat input. The floating panel supports recognized Claude Desktop coding
sessions and Codex Desktop on macOS and native Windows. It also recognizes
Apple Terminal, iTerm2, Ghostty and WezTerm on macOS, and Windows Terminal
and WezTerm on Windows. Windows uses a local WPF view when Windows PowerShell
and local policy allow the bundled script. WSL and restricted hosts can use
the text command. Shortcuts work only while the memory count has focus. It never
types into the host, listens globally or reads the terminal behind a session.
Set `CLAUDE_MEM_WRAPPED_PANEL=off` to use only hook messages.

For other terminals, multiplexers or a hidden panel, run
`npx claude-mem@latest 2026 --menu` **in a local interactive shell** during
the campaign. It supports the same keys. Ctrl+C closes without dismissal.
The normal Codex composer uses `$claude-mem:2026` for the skill.
The hook message depends on the host's display support.

Use `npx claude-mem@latest 2026 --dismiss` to dismiss locally, or set
`CLAUDE_MEM_ANNOUNCEMENTS=off` in the host environment. Both switches also accept "off" in
`~/.claude-mem/settings.json` or the active data directory’s settings file.
An opt-out in either location wins. Timing and cached aggregate counts live in
`year-in-review/announcements-2026.sqlite` under the local profile. Positive
counts are reused for up to a day while the database, SQLite write-ahead log,
time zone and system temporary folder stay the same. A zero expires after five
minutes in case the first memory was timestamped at or just past the cutoff.
Changes during a scan can delay an invitation until a later session. On a busy
profile with only older eligible memories, repeated writes and slow counts can
keep a text invitation from appearing. You can still run the recap command
directly for a fresh read. The campaign ends January 13, 2027 at 08:00 UTC.

### The Personal AI invitation

The same panel can invite people to `/me` instead. `campaigns.cjs` describes both
invitations: address, dates, words and ledger. `announcement.cjs` holds the
limits they share, so both show at most four times, a day apart, and stop for
good when someone dismisses them.

Only one can show. The Personal AI campaign has the spot from December 28, 2026
to February 8, 2027 at 08:00 UTC, while `plugin/skills/me/launch.json` holds
`https://cmem.ai/me`. No other address is accepted. Wrapped's invitation is
silent for that time, and `/2026`, its menu and its recap don't change. Leave
`pageUrl` blank until the page is public. Blank gives the spot back to Wrapped.

An older version of the plugin can still be running in another window. The
Personal AI invitation holds the lease in Wrapped's ledger while it is up, so an
older panel closes and no new one starts. What was shown or dismissed there stays
as it was. Its own record is `year-in-review/personal-ai-invitation.sqlite`.

It needs no history, and anyone who already has a `me.md` isn't invited.
**Watch** and Enter open the page. **Open mine** and `/me` then Enter make the
folder and open the person's own page. Watching ends the reminders, as opening
the X thread does for Wrapped. `npx claude-mem me hide` hides it for good.
`CLAUDE_MEM_ANNOUNCEMENTS=off` turns off both, and `CLAUDE_MEM_WRAPPED_PANEL=off`
keeps both to hook messages.
