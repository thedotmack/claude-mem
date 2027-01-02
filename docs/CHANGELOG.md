# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

## [Unreleased]

### Join a TeamBrain with one command

- **`npx claude-mem@latest install --teambrain '<invite-link>'` takes a computer from nothing to a working TeamBrain seat.** You approve it once in the browser. It installs Claude-Mem, connects the Cloud Sync that comes with the seat and sets up the team's own folders. (#8550)
- Your memory provider stays as it is. Only the team's folders are shared, and nothing you made before is copied to the team. Add `--no-share` to skip sharing. [How it works](https://docs.claude-mem.ai/usage/teambrain)
- If a seat arrives during an ordinary install, Claude-Mem asks before it shares anything.

### Switching accounts keeps earlier work where it was

- **After you leave a TeamBrain seat and sign in with a different account, records from before stay on your computer.** The ordinary install and `sync connect` now do this too. (#8592)

### Installs can be matched to a sign-in, only if you said yes

- **If you opted in to linking your install ID to your cmem.ai account, sign-in now carries that random ID.** It's off by default, and turning telemetry off keeps it off. [What is collected](https://docs.claude-mem.ai/telemetry) (#8581)

### TeamBrain sharing rules follow you to every device

- **Choose once which projects and repositories go to your team, and the choice holds on every computer you use.** Rules saved on one computer by an older version show up as suggestions for you to confirm. Until you do, automatic filing stays paused. (#8596)
- Copying recent work to the team, from your agent or the terminal, now follows the same rules. (#8596)
- Ask your agent which integrations worked recently and how many agents synced. (#8595)

### Memories say where they came from

- **Each memory keeps who wrote it, how it was saved and which model produced it, when that's known.** (#8604)
- When you approve something, the observer saves that as its own memory, with the limits and the reason you gave. (#8611)
- Large lockfiles, minified files and repeated lines no longer reach the observer. The raw record keeps them. Set `CLAUDE_MEM_SANITIZE_PAYLOADS` to `false` to turn this off. (#8608)

### Private stays private in more places

- **A turn that is wholly private stays off your server and the team server, and `<private>` blocks stay out of watched notes.** In OpenClaw it stays private after the chat is compacted too. (#8622, #8623, #8624, #8633, #8658)

### Faster search and an easier viewer

- **Large histories load faster** in search, the timeline, the viewer and at session start. (#8613, #8614, #8615, #8616, #8617, #8618, #8619, #8620, #8625, #8626, #8628)
- In the viewer, copy a link to one memory, save a session as Markdown, open a record's session from the timeline and move between rows with the arrow keys. (#8646, #8647, #8648, #8649, #8650, #8651, #8652, #8653, #8654, #8655)
- Antigravity shows your memories in a panel inside the app. (#8612, #8631)

### More installs finish behind a company network

- **When GitHub can't be reached, the installer gets Bun through your own npm settings.** That covers a private mirror, a proxy and a registry sign-in. Before, it ignored them and stopped. (#8671)

### Smoother Cloud Sync setup and Windows reliability

- **Setup stays recoverable while Cloud Sync checkout is open.** You can go back to switch plans before paying, open or copy the setup link directly, keep your device code visible on reopen, and see clear card and device-code guidance across six languages. (#8976)
- **Setup asks explicitly before linking your install ID to your account, and retries file-lock cleanup on Windows** so antivirus scanners don't interrupt restore or setup state writes. (#8976)

### More keys and passwords are hidden before anything is saved

- **Claude-Mem now recognizes the keys, tokens and webhook addresses of dozens more services**, along with private keys, registry logins and the output of commands that print a stored secret. (#8686, #8687, #8688, #8689, #8690, #8717, #8780, #8781, #8782, #8783, #8784, #8785, #8786, #8787, #8788, #8789, #8790, #8791, #8792, #8793)
- Wire Gateway hides them too, even when a private key was cut short. (#8801, #8802, #8805)
- The reply to a private prompt no longer opens your next session, and a private turn stays private after a long chat is compacted. (#8665, #8709, #8710, #8716, #8750, #8804)
- Projects you excluded stay out in OpenClaw, Hermes and OMP as well. Hermes and OMP also send nothing to a hosted server while capture is off. (#8706, #8746, #8753)
- `npx claude-mem telemetry` says when telemetry is still on, and how to turn it off. (#8715)

### Search finds more of what you meant

- Quoted phrases and `-word` exclusions also apply to search by meaning. (#8708)
- Capital letters, Chinese, Japanese and Korean punctuation, and IDs copied from Claude-Mem's own output all work. (#8697, #8699, #8701, #8719, #8721, #8726)
- When something can't be found, your agent hears which memory or which argument it was. (#8698, #8700, #8702)
- Very long memories no longer push everything else out of a prompt's context. (#8720)

### Code reading covers more languages

- `smart_outline`, `smart_search` and `smart_unfold` read more of Kotlin, Swift, C++, Go, Ruby, Haskell, PHP, Rust, SCSS and TOML, and `smart_search` takes a single file or a pattern. (#8691, #8692, #8693, #8694, #8695, #8696, #8703, #8704, #8730, #8731, #8732, #8733, #8734, #8771, #8773, #8774, #8777, #8778, #8794, #8795, #8796, #8797)

### Viewer and memory board

- Check for updates and send feedback from the viewer. (#8747, #8763)
- The board inside Antigravity comes in eight languages, and keeps your search, cursor and unsaved draft while it refreshes. (#8679, #8728, #8729, #8758, #8806)

### Fixes in the connected apps

- OpenCode, Hermes, OpenClaw, OMP, Kimi and Qwen Code keep repeated prompts apart, tie results to the right prompt and record which files an edit changed. (#8683, #8712, #8735, #8736, #8748, #8749, #8751, #8766, #8768, #8769, #8770, #8772)
- The observer skips more kinds of lockfiles, and notices more commands that change something, such as `curl`, `kubectl`, `terraform` and `gh`. (#8775, #8798, #8799, #8800)
- BuildItOmi is a ready-made choice for the OpenAI-compatible provider. (#8767)
- Antigravity CLI hooks track subagent lineage, filter noisy internal tools, redact secrets before spooling, and scope brain-scratch memories cleanly. (#8977)

### New options, all off until you turn them on

- Skip routine steps before the observer runs, retire memories that a newer one replaces, get a reminder before editing a file, keep `AGENTS.md` updated, keep a local copy when you use a server, or use a smaller search index. [Configuration](https://docs.claude-mem.ai/configuration) (#8600, #8601, #8606, #8607, #8608, #8609)

## [18.4.0] - 2026-12-31

### Access requests in a group chat reach the right agent

- **Someone asks for access in a chat you observe, and the agent of the person they asked hears about it.** "Can you share the repo with Jordan?" goes through TeamBrain with who asked, for whom, for what and in which chat. The rest of the chat isn't sent. (#8589)
- If nobody is named, it goes to the one teammate who shares that project, or else to the person whose chat it is. Only that person can read it.
- **It never gives anyone access.** The person asked decides, and their agent can mark the request as given or declined. [How it works](https://docs.claude-mem.ai/usage/teambrain)

### Top of mind keeps the right things on top

- **Pin a rule or a job, and it stays at the top until you take the pin off.** (#8587)
- The steps under a job show the most used first.
- Imported rules and jobs can carry the dates they came up before, so they start in a useful order.

## [18.3.1] - 2026-12-30

### More installs finish

- **Where GitHub can't be reached, the install now finishes.** Claude-Mem needs Bun, and Bun came only from GitHub's download servers, which often don't answer in China. When that download never arrives, the installer gets the same build from Bun's own npm package, through the npm registry you already use, and checks it before opening it. A download that is stuck gives way after 30 seconds. (#8584)
- **On Windows, a security program that holds the new file no longer stops the install.** This happened most in South Korea and Brazil. (#8584)
- While GitHub can't be reached, code search stays off, and the installer tells you how to add it later with `npx claude-mem repair`.

## [18.3.0] - 2026-12-30

### Connect Claude-Mem to another app without leaving the chat

- **One line draws the connect card inside a chat.** Paste it into any chat that can draw a widget: `<script src="https://unpkg.com/claude-mem/connect.js"></script>`. Pick your app and press one button.
- Claude, Cursor and VS Code open with everything filled in. ChatGPT, Gemini, Grok and Perplexity get the address copied and open at the right page. Apps on your computer get one command to copy.
- The card follows the chat's light or dark colors. It sends nothing anywhere and holds no codes or keys. [How to use it](https://docs.claude-mem.ai/usage/connect-card) (#8540)

### Recent facts stay in new sessions

- When the startup context runs over its limit, the newest facts now stay in. Going over by one character used to drop them all. (#8541, thanks @Screddyice)

### Notes land where the work happened

- Resume a Claude Code conversation from a worktree, and its notes go to that worktree's project. (#8537, thanks @GGGODLIN)
- A timeline with a date range now starts from a note inside that range. (#8535, thanks @fireheartjerry)
- Queue a message in Pi while it is still answering, and the first turn gets its summary too. (#8580, thanks @socaseinpoint)
- `smart_outline`, `smart_search` and `smart_unfold` list React components made with `forwardRef` or `memo`. (#8567, thanks @EZA2405)
- Rules written in Russian apply when the prompt uses the same words in another case. (#8555, thanks @SaneSanders)
- Looking up earlier work no longer misses an older finding when the newest two are about the missed turn. (#8552, thanks @jaymedcx)
- Searching the viewer for a word with a Turkish dotted İ highlights the right text. Repeated log lines expand separately. (#8546, #8566, thanks @tanecoli and @amShivRai)

### Privacy

- Folders in `CLAUDE_MEM_EXCLUDED_PROJECTS` are left out when the setting is written as a list, not only as comma-separated text. (#8536, thanks @Aman4563)
- `claude-mem memory ingest` skips excluded projects as well. (#8562, thanks @Umais-Adeed)
- Keys in colored terminal output are redacted before they are saved. (#8557, thanks @Mort1d)
- Keys in work-state to-do lists are redacted before they are saved. (#8563, thanks @Umais-Adeed)
- `<PRIVATE>` works in any letter case, like `<private>`. (#8573, thanks @DeryFerd)
- Other pages open in a browser on your computer can no longer restart the worker, or read its diagnostics, saved advice or sync status. (#8574, #8579, thanks @DeryFerd)
- Wire Gateway keeps a masked key masked in the fields it never fills back in. (#8575, thanks @DeryFerd)

### Faster file history

- Looking up what happened to a file reads far less from the database when it has a long history. (#8542, thanks @ramizwebti)
- Refreshing a folder's `CLAUDE.md` reads only the notes it shows. (#8554, thanks @ramizwebti)

### TeamBrain sharing

- Joining with an invite sets up a starting set of shared folders for that team. Sharing choices you already made stay as they are, connected apps and older work stay out, and `--no-share` skips it. (#8545, thanks @Screddyice)
- Ask your agent to file new outcomes automatically from one project, one repository or one owner's repositories. It shows you the rule before saving it. (#8547, thanks @Screddyice)
- On hosts that support it, owners and admins can manage shared folders and matching phrases, and see who is syncing and what arrived. (#8548, #8551, thanks @Screddyice)
- Sharing opens the team you picked, and slow or failed reads are tried once more. (#8544, #8560, thanks @Screddyice)
- My Work recognizes ChatGPT, Grok Bot and Cursor, and lists your personal agent access separately from your team's. (#8549, thanks @Screddyice)

### Settings, sync and Windows

- Comma-separated settings also work when they are written as a list. (#8565, thanks @Umais-Adeed)
- One synced record with an impossible date no longer stops everything after it. (#8576, thanks @DeryFerd)
- The sync service stops reading an upload once it passes the size limit. (#8578, thanks @DeryFerd)
- `2026`, `me hide` and `me film` run on Windows when Bun was installed with npm. (#8561, thanks @Lupin133)
- Deleting a key from a settings file with comments keeps the other keys on that line. (#8553, thanks @Kelpy2004)

### Integrations

- The eve template can search and read an Atomic Mail inbox. It is off until you set it up. (#8564, thanks @7supersayin)
- `claude-mem imessage` reads settings and contacts saved with a byte order mark, which some Windows tools add. (#8559, thanks @z1-0)
- Hindsight exports give projects with non-Latin names their own tag. (#8558, thanks @Floopi10)
- Goose no longer keeps the previous project's digest. (#8568, thanks @Afloat16)

### Flatkey

- The setup page and the key hint now show the right key prefix. (#8538, #8539, thanks @AM-young-fun)

## [18.2.0] - 2026-12-30

### More Macs finish updating

- **Updates carry on when Claude Code refreshes another plugin.** Until now, a refresh in the middle of an update made Claude-Mem stop and stay on the old version.
- **A Mac that goes to sleep during an update gets its full time when it wakes.** The time asleep no longer counts. (#8520)

If your Mac stayed on an older version, it gets another try with 18.2.0. You don't have to do anything.

### Send a story's film to my-space.ai

- When you share a story from `/me`, you can watch its film there and choose whether it goes along. The switch starts on for "As it is" and off for "Cleaned", because names inside a film can't be taken out. (#8519)
- Longer films now stay under my-space.ai's 50 MB.
- **Thank you, Mr omi.** The way these films tell a story is inspired by [Claude Animated Shorts](https://github.com/mromidev/claude-animated-shorts), a free skill by Mr omi (MIT license).

### Fewer missed notes on Windows

- The hook now waits up to a second for the worker on Windows, so busy PCs skip far fewer notes. (#8511, thanks @nanami7777777, and @AlexanderKrum666 for measuring it in #8509)

### Endless Mode in the wire gateway

- After `/rewind`, the model sees the turn you kept, not the one you took back. (#8524, thanks @GGGODLIN)
- `CLAUDE.md` rules stay in the conversation when a running turn is folded. (#8525, thanks @GGGODLIN)

### Privacy

- Private tags and secrets are removed from notes saved through the server's `observation_add` and its Postgres memories. (#8529, thanks @Ethan-Wang-dev)

### Notes stay in the right project and branch

- Codex: when a session moves to another project, its corrections, summaries and repeated notes stay with the project they belong to. (#8518, #8483, #8469, thanks @JennyMa11)
- OpenClaw: tool records stay in the agent's own project, and two separate "continue" messages count as two. (#8496, #8472, thanks @JennyMa11)
- OpenClaw: a blocked request no longer picks up the previous answer. (#8489, thanks @JennyMa11)
- Hermes: remote sessions stay in the workspace they name. (#8487, thanks @JennyMa11)
- Cursor, Grok Build and Windsurf rules, and folder `CLAUDE.md` files, leave out notes from branches you haven't merged. (#8493, thanks @JennyMa11; #8495, thanks @ningy904-debug)
- A worktree made from a submodule keeps its own memory. (#8500, thanks @JennyMa11)
- An MCP session goes back to its default folder when its project is removed. (#8522, thanks @Ethan-Wang-dev)

### Search and code reading

- Quoted file names with spaces stay together, and `%`, `_` and `\` count when ranking titles that mix scripts. (#8512, thanks @WongTsunhei; #8501, thanks @liugedragon)
- Short numeric dates are read as timestamps, and long result lists format their times faster. (#8477, #8508, thanks @liugedragon)
- Whole words are found next to Chinese or Japanese text, and the best match stays on top when two notes cite the same event. (#8516, #8507, thanks @JennyMa11)
- Swift, Kotlin and Scala functions that share a name are listed with their parameters. (#8523, thanks @GGGODLIN)
- TypeScript declarations that share a name with an interface are no longer dropped, and generic Go methods are found by their plain name. (#8468, thanks @Ethan-Wang-dev; #8467, thanks @liugedragon)
- Lookups keep working with ripgrep's column options. (#8490, thanks @liugedragon)

### Viewer and My Work

- On phones, the project picker opens on screen. (#8517, thanks @liugedragon)
- The project picker keeps your highlighted project when the list refreshes, and sessions can be found by the name they show. (#8502, #8482, thanks @liugedragon)
- Pasting `#6809` finds that record only, not `#68090`. (#8492, thanks @ramizwebti)
- Jumping to a day shows its first record, and the date range closes when you click outside it. (#8474, #8515, thanks @liugedragon)
- The settings leave prompt goes away when you undo your last edit, copy messages match what you copied, and the context preview counts only real notes. (#8491, #8510, #8494, thanks @liugedragon)
- My Work keeps code in request titles as written, and "Show 10 more" moves to the first new request. (#8505, #8486, thanks @liugedragon)
- Older records with dates saved in seconds show the right day. (#8531, #8532, #8530, thanks @shuhuNB515; #8503, thanks @WongTsunhei)

### Other fixes

- Skipped tools can be written as a list in settings. (#8471, thanks @rtmalikian)
- OpenAI-compatible providers use all three fallback tries. (#8484, thanks @Ethan-Wang-dev)
- Cloud sync keeps its pause and waiting time after a failed check. (#8479, thanks @Ethan-Wang-dev)
- Top of mind learns missing how-to steps from live sessions, as intended. The setting is "Learn missing how-to steps". (#8478, thanks @Ethan-Wang-dev)
- The search index recovers by itself after the database was busy, and helper processes that were stopped are no longer waited on. (#8533, #8528, thanks @Ethan-Wang-dev)
- History import skips the copied opening in Codex forks. (#8476, thanks @Ethan-Wang-dev)
- Recovery: deleting a Codex session no longer blocks recovering a Claude one, and OpenCode 2 tasks replay in order. (#8481, #8527, thanks @JennyMa11)
- Codex gets the full handoff when there is room for it. (#8506, thanks @JennyMa11)
- Open tasks that fit in the response are all shown. (#8485, thanks @liugedragon)
- With title deduplication on, `if (loading)` and `if (!loading)` stay two notes. (#8499, thanks @liugedragon)
- Folder `CLAUDE.md` files skip folders outside a sparse checkout and keep their days in order. (#8480, #8504, #8513, thanks @liugedragon)
- Importing takes one export file at a time and says so, and Markdown exports keep every `--ids` group. (#8488, #8497, thanks @liugedragon)
- Saved Bash previews show colored warnings. (#8498, thanks @liugedragon)
- Goose: digests stay within their size limit, and the 2026 recap counts Goose sessions. (#8526, thanks @Afloat16; #8514, thanks @liugedragon)
- The cost report rounds after adding up. (#8475, thanks @liugedragon)
- `/owner-goals` tells agent-written prompts from yours when they hold Windows paths or tabs. (#8521, thanks @iskhakovzak)

## [18.1.2] - 2026-12-29

### Live capture keeps working with a large history

18.1.1 kept the worker answering, but with a very large history it was still busy counting past turns long after your first session ended, and most new activity in that time was not saved.

- **The worker no longer counts past turns by itself.** To see the count, run `npx claude-mem observer backfill-titans`.
- **A count or backfill you start yourself now takes breaks**, so live capture can get through while it runs.
- Thanks to @AlexanderKrum666 for testing 18.1.1 on a 2 GB history and measuring what was lost. (#8473, for #8430)

If you turned off updates or went back to 18.0.1 because of this, 18.1.2 is the version to try.

### Privacy

- More keys and tokens are redacted: Mapbox, Mailgun, Gemini, Slack browser sessions and new GitHub App tokens. (#8425, #8426, thanks @sameerkali; #8435, #8436, #8437, thanks @SakethKarumanchi)
- The gateway redacts passwords in URLs that have no username or contain an `@`. (#8429, thanks @Ethan-Wang-dev)
- Cleaned stories leave out phone numbers from any country and passwords written as "is:" or "was:". (#8438, thanks @SakethKarumanchi; #8414, thanks @Ethan-Wang-dev)
- Your public page no longer offers private sections whose heading only contains a matching word, such as "Workouts". (#8440, thanks @SakethKarumanchi)

### Search and code reading

- Folder searches match Windows network shares whatever the case, and paths copied from Windows work on Mac and Linux. (#8465, #8443, thanks @liugedragon)
- Smart search keeps symbols in repositories with hundreds of files. (#8444, thanks @praffulomg)
- `.C` and `.H` files are read as C++, and a decorated field no longer sticks to the member below it. (#8459, thanks @liugedragon; #8445, thanks @praffulomg)
- The viewer shows the matching text for searches that mix scripts. (#8451, thanks @liugedragon)
- The timeline rejects malformed observation IDs instead of reading them as dates. (#8446, thanks @liugedragon)
- The repo index counts files with special names or merge conflicts correctly, and no longer repeats paths. (#8454, #8463, thanks @liugedragon; #8457, thanks @liuyinchu)

### Codex, OpenClaw, Hermes and Kimi

- Codex: forked conversations are archived whole, and forks, restarts and imports keep the right turn. (#8464, thanks @Ethan-Wang-dev; #8449, #8450, thanks @JennyMa11; #8422, thanks @xqnode)
- Codex: file context works for routes that start with `+`. (#8448, thanks @liugedragon)
- OpenClaw: agents that share a channel keep separate sessions after a restart. (#8461, thanks @JennyMa11)
- OpenClaw: install allows conversation hooks and remembers the memory plugin it replaces, and uninstall cleans up its allow entry. (#8410, #8411, #8412, thanks @GGGODLIN)
- OpenClaw: `/claude-mem-timeline` reads a single depth as the number of entries before. (#8428, thanks @Ethan-Wang-dev)
- Hermes: a full queue no longer costs extra work, and late turns after a session switch are ignored. (#8452, #8453, thanks @Afloat16)
- Kimi: lookups stay within the current turn. (#8409, thanks @GGGODLIN)

### Other fixes

- Top of mind: a title or a rule's place can be cleared, and importing the same file again writes nothing. (#8462, thanks @Ethan-Wang-dev)
- Viewer: `/` no longer takes focus from an open image, session times stay distinct when clocks go back, and nested project paths stay distinct on Windows. (#8460, #8424, #8458, thanks @liugedragon)
- My Work: finished tasks and work-state calls are credited to the right conversation and agent. (#8413, thanks @GGGODLIN; #8441, thanks @liugedragon)
- Work view: a Chinese or Japanese request's title ends at its first sentence. (#8439, thanks @SakethKarumanchi)
- Cost report: only the time inside the report's window counts, and merges and releases after a heredoc are found. (#8466, thanks @liugedragon; #8433, thanks @SakethKarumanchi)
- Bug reports show session counts and installed versions again. (#8432, #8434, thanks @SakethKarumanchi)
- Projects: the project name follows a changed git origin, and Grok Bot agents named in non-Latin scripts get their own projects. (#8447, thanks @liugedragon; #8442, thanks @amirhsi)
- Standup no longer sees agreement that isn't there in files with Windows line endings. (#8420, thanks @liugedragon)
- Cowork search uses the whole query when `--limit` is left out. (#8431, thanks @SakethKarumanchi)
- Telegram messages format project names in backticks correctly, and the gateway accepts more valid YAML. (#8423, thanks @xqnode; #8427, thanks @Ethan-Wang-dev)

## [18.1.1] - 2026-12-29

### The worker keeps answering with a large history

In 18.1.0, the first session to finish after a start made the worker count every past turn in one go. With a large history it stopped answering, used a full CPU core, and did the same again after each restart.

- **The worker now stays responsive while it counts**, and the count itself is much faster. It still sends nothing to a model.
- Thanks to @AlexanderKrum666 for a report precise enough to find it. (#8455, for #8430)

### Privacy

- Private text and secrets are stripped from imported Claude Code memories and from GBrain pages before they are cut to length. (#8402, #8403, thanks @xqnode)
- More secrets are redacted in sync diagnostics and iMessage text. (#8418, #8419, thanks @xqnode)

### Search and memory

- Date-ordered search with a type filter no longer repeats results across pages. (#8404, thanks @liugedragon)
- A single Chinese character can be found in archived conversations. (#8417, thanks @liugedragon)
- Top of mind shows every match the model names, the same as cmem.ai. (#8399)
- Importing prompts without a matching local session is refused with an error. (#8401, thanks @liugedragon)

### Other fixes

- The installer and `doctor` say when Claude-Mem has no login to write notes with. (#8388)
- Folder context is regenerated under the checkout's own project. (#8408, thanks @liugedragon)
- Pinning a decision suggests the newest checkout. (#8398, thanks @liugedragon)
- Rules match Next.js intercepting routes such as `@modal/(.)photo`. (#8405, thanks @Oscar-Williams)
- `timeline-report` and `weekly-digests` find the project name from a subdirectory. (#8406, thanks @Aman4563)
- The gateway respects `GEMINI_CLI_HOME`, and puts back masked values when a model drops their braces in a plain JSON reply. (#8415, #8416, thanks @Ethan-Wang-dev)

## [18.1.0] - 2026-12-29

### Personal AI stories & short films

- **Share stories on `my-space.ai`** cleaned up or as they are, and turn a story into a short film drawn by your own Claude. (#8363, #8377)
- **Better Personal AI defaults:** Plays the public YouTube upload of the film, reads "family excluded" as a no, classifies 24-hour times and time ranges cleanly, and adds first entries under existing section wording. (#8354, #8358, #8360, #8384)

### Top of mind & memory quality

- **Layer 3 re-observation:** Real memory misses now re-observe automatically through your configured observer with no daily cap or wait, and file under the missed turn by number. (#8244, #8356, #8364, #8369)
- **No silent count cuts & broader agent support:** Rules, tools, and graph nodes are no longer cut off by count limits, and Gemini and Codex both get Top of Mind. (#8385)
- **Source-attributed rules & limits:** Planned-work limits require a source, observations record whose limit they capture, and rules in `CLAUDE.md` only count as yours where your own words ask for them. (#8366, #8373)

### TeamBrain, multi-client parity & observers

- **TeamBrain Phase 2C parity:** Consistent My Work and TeamBoard behavior across Windsurf and OpenClaw, with OpenClaw sending the local API token on TeamBrain requests and no longer creating an exclusive `plugins.allow` list on install. (#8081, #8350, #8379, #8382)
- **Observer reliability & presets:** Added a Wafer preset for OpenAI-compatible observers, auto-fallback to `models_cache.json` when Codex rejects a configured model, and history replay / TITANS backfill / `import chats --apply` now always use your configured observer instead of assuming Ollama. (#8362, #8370, #8371, #8393)

### Privacy, security & reliability fixes

- **Stronger privacy & origin guards:** Strips `<private>` text and secrets from imported Top-of-Mind graphs, removes private text from saved Bash output before truncating, keeps replies to wholly private prompts out of summaries, and guards semantic context and transcript endpoints against foreign browser origins. (#8331, #8332, #8381, #8391, #8392)
- **Installer & updater hardening:** Validates staged dependencies before stopping a working install, honors configured proxies when downloading Bun and `uv`, tolerates short Windows locks after probing Bun, distinguishes first installs from updates when Bun setup aborts, and keeps Cloud Sync approval visible during onboarding. (#7606, #7639, #7817, #8138, #8305, #8306)
- **Search, timeline & client fixes:** Fixes cost-report completion accounting, worktree task closing, Unicode `?` file pattern matching, Windows forward-slash and composed/decomposed search highlighting, GitHub line-anchor file lookups, Endless Mode compaction in Claude Code, and Hermes/account-switch worker recovery. (#8326–#8345, #8352, #8353, #8361, #8368, #8374, #8376, #8378, #8383, #8386, #8389, #8390, #8395)

## [18.0.1] - 2026-12-28

### Memory comes back by itself on macOS

A worker that has been running for a long time on a Mac can lose its connection to the keychain. From then on it can't read your Claude login, and nothing is saved, even though you are still signed in.

- **The next prompt in Claude Code now replaces that worker**, and saving resumes. This happens at most once per outage, and only when macOS confirms the connection is gone. Work from the outage is not sent again.
- **The notice gives the right steps.** In this case `npx claude-mem restart` doesn't help, because the old worker starts the new one. The notice now says to run `npx claude-mem stop`, then `npx claude-mem start`.
- In Codex, the worker is replaced when a file is read, not on the prompt.
- If you set `CLAUDE_MEM_WORKER_AUTOSTART=false`, your worker is left alone and the notice tells you what to do.

Thanks to @TheGuyDangerous for finding the cause and fixing it, and to @kibumpark300-hue and @balaliss for the reports. (#8325, for #5250)

## [18.0.0] - 2026-12-28

### Personal AI: type `/me`

Claude-Mem has always remembered your work. Now it can know you: your stories, the people who matter to you, and what you like and how that changed. It lives in a folder of plain files on your own computer, and you decide what it may look at. (#8320)

- **Open it** with `/me` in Claude Code, `$claude-mem:me` in Codex, or `npx claude-mem me` in a terminal. Your page opens at `http://localhost:<port>/me`. Until you start yours, it shows an example, and its first story has the film.
- **Nothing is read until you say so.** There are 35 parts of a life to open, close or lock, and one line answers all of them: "everyday, no family, never money". The private side opens only when you name a part.
- **It works from what you already have.** With your yes, Claude goes through the old mail, chats, pages and folders you choose, and writes down what it finds with dates. A new taste sits beside the old one instead of replacing it.
- **Your stories have pictures.** Your own photos come first. For the rest you choose free Unsplash photos, simple drawings, your ChatGPT plan through Codex, or your own image key. Only a few plain words for each scene leave your computer.
- **It comes along.** Put `me.md` in top of mind, and asking for dinner in any project brings up what you like. Locked parts stay out.
- **An invitation** shows in Claude Code and Codex at most four times, a day apart, in place of the Wrapped one. **Watch** plays the film right there. Close it once, or run `npx claude-mem me hide`, and it's gone for good. `/2026` still opens your Wrapped.

[How it works](https://docs.claude-mem.ai/usage/personal-ai)

### Top of mind

- The rules and tools you keep coming back to are kept as observations, and what fits a prompt is picked from one cached list. (#8225)

### Codex, OpenCode and other agents

- Subagents: their findings, summaries and replies stay with the right session, branch and turn. (#8241, #8247, #8269, #8270, #8274, #8279, #8289, #8291 by @JennyMa11, #8298 by @LuckVd)
- Codex: a failed prompt submit no longer files later findings under the wrong prompt. (#8322 by @Puipipi)
- OpenCode, Pi and DSH keep memory to the Git branch you have checked out, also when its name holds unusual spaces. (#8245, #8257, #8264, #8266, #8277 by @JennyMa11, #8271 by @Wrestle7, #8324 by @Afloat16)
- A HaryAI preset for the OpenAI-compatible provider, and fewer calls at once to bridges on your own computer. (#8285 by @sunsiyuan, #8226 by @Screddyice)
- Messages between agents stay out of your own turns. (#8284 by @JennyMa11, #8286 by @LuckVd)

### Search and memory

- Chinese, Japanese and Korean words are found in archived conversations, and so are file names with accents saved in another form. (#8310, #8316 by @Elifanny)
- Exact paths and file names come before partial matches, Greek prefixes match, and searches by date keep their keyword scores. (#8287, #8309, #8272 by @liugedragon)
- A date limit given as a month or a year covers all of it. (#8319 by @Elifanny)
- Substring search and neighbor lookups read less. (#8313 by @vieGPT, #8304 by @liugedragon)
- Replies from memory tools stay within their size and keep the answer. (#8275, #8288 by @hyofeng, #8262, #8282 by @JennyMa11, #8280 by @liuyinchu)
- Changing a filter refreshes the memory a new session starts with, and a retry keeps the main agent's findings. (#8263, #8265 by @JennyMa11)
- Imported memories keep their branch, commit and thread. (#8267 by @liugedragon, #8299 by @praffulomg)

### My Work and the viewer

- Request titles are whole: from bash, after a list or a code block, and past an abbreviation. (#8307, #8308, #8314 by @Kelpy2004, #8237 by @mihirr-spec)
- Subagents stay visible, and their work state links to the request that started them. (#8239, #8250, #8254, #8256, #8261 by @JennyMa11)
- Swiping, typing with an input method, keyboard focus, menus and copying behave. (#8258 by @HEOJUNFO, #8242, #8259, #8268, #8273, #8283 by @liugedragon)
- Settings search works in Turkish, files with the same short path are told apart, Windows files are found by the path you see, and errors in the log stay visible. (#8243 by @shuhuNB515, #8238, #8246, #8249, #8253, #8323 by @liugedragon)
- Faster pages. (#8240, #8251, #8318 by @liugedragon, #8252 by @ningy904-debug)

### Safety

- Other websites can't read the context preview, the hosted viewer blocks recovery reads, and Windows agent detection ignores the current folder. (#8292, #8293, #8297 by @DeryFerd)
- The sync service checks sizes, addresses and media before it uses them. (#8296, #8300, #8301 by @DeryFerd)
- A live lock in the Wire Gateway is never taken for an abandoned one. (#8248)

### Everything else

- Exports keep sessions in order. (#8321 by @liugedragon)
- Command line: top-of-mind files with a byte order mark, project filters in exports, extra backup arguments and Codex listing times are handled. (#8255, #8260, #8312, #8315 by @liugedragon)
- Edits to `CLAUDE.md` on Windows land in the right folder across letter case. (#8302 by @liugedragon)
- Setup and the installer follow cmem.ai's wording about cards. (#8311, #8317)
- Cleaner internals and steadier tests. (#8294, #8295 by @DeryFerd, #8278 by @hyofeng, #8276)

### Already in 17.21.0, credited here

These four fixes were merged just before the 17.21.0 tag and ship in it.

- Asking what was used before something puts the earlier choice first, and a number that was corrected later ranks behind its correction. (#8233 by @junnhwan, who also reported it in #8232, #8235 by @Screddyice)
- The viewer groups repeated prompts that differ only in letter case or accent encoding. (#8236 by @liugedragon)
- My Work shows a subagent as active from its latest tool call. (#8234 by @JennyMa11)

## [17.21.0] - 2026-12-27

### Endless Mode: long sessions stay small

A coding agent sends every tool call and result again on every request. Endless Mode takes finished tool work out of the conversation once claude-mem has written an observation for it, and leaves that observation's one-line timeline entry in its place. It is off until you turn it on. (#8222)

- **In Claude Code** it runs inside the plugin, with nothing between Claude Code and its provider. Set `CLAUDE_MEM_ENDLESS_MODE_ENABLED` to `true` in `~/.claude-mem/settings.json`. It needs an interactive session on Claude Code 2.1.347 or later. [How it works](https://docs.claude-mem.ai/endless-mode)
- **In Codex and other agents** it runs in the new Wire Gateway: `claude-mem wire connect codex`, then `claude-mem wire routes endless <route> on`. It understands Codex's code mode, where one script makes many tool calls.
- **Your words and the model's words stay.** Only tool calls and their results fold, and only once an observation exists.
- **Savings depend on the session.** In a saved benchmark the same exercises were solved at $0.42 a session against $1.28, and some short Codex runs cost more. Compare a few of your own sessions.

### Wire Gateway: one memory for agents without hooks

- `claude-mem wire connect <agent>` points an agent at a small relay on your computer. The relay passes each request on with the agent's own key, and can turn the traffic into memories. (#8222)
- `claude-mem wire preview <agent>` shows the change first, `claude-mem wire disconnect <agent>` puts everything back, and `claude-mem uninstall` disconnects every agent before it removes anything.
- Nothing is connected by an install or an update. An agent signed in with a subscription is refused unless you allow it. [Guide](https://docs.claude-mem.ai/wire-gateway)

### Codex capture and recovery

- Two quick turns with the same words, such as `continue`, are kept as two prompts. (#8212 by @Puipipi)
- An observation is saved under the project its work was captured in, even when the checkout changes before the answer arrives, and recovery does the same. (#8213 by @Puipipi, #8219 by @JennyMa11)
- Recovery keeps the original folder and agent, stays within its budget when its context fills, shows what was sent while it runs, and counts gaps per app. (#8201, #8202, #8200 by @Puipipi, #8216 by @JennyMa11)
- Recovery refuses to start when the text it would send changed after you previewed it, for example through a sync. (#8227 by @JennyMa11)
- A timed-out observer client is replaced before its slot is used again, and hooks that fire inside the observer's own session are refused. (#8199, #8197 by @Puipipi)
- The Codex CLI from the Windows Store is found again after a Store update. (#8196 by @Puipipi)
- `CLAUDE_MEM_CODEX_FIELD_CONDENSE_BACKLOG` lets a busy session skip shortening long fields. Off by default. (#8214 by @Puipipi)
- A script compares one Codex session file with what claude-mem captured, without sending anything. (#8215 by @Puipipi)
- When a live event is skipped, the log says why without showing its contents. (#8203 by @Puipipi)

### Privacy

- Keys from 23 more services are redacted before anything is saved: 1Password, age, Apify, Duffel, Neon, ReadMe and Shippo, and 16 more in one change. (#8193, #8195, #8205, #8206, #8207, #8208, #8209, #8210 by @sambam0)

### Search and memory

- Opening an observation names the tool calls behind it. (#8185 by @junnhwan, who also reported it in #8182)
- A session summary keeps the files its turn saved, so searching for a file finds it. (#8186 by @junnhwan, who also reported it in #8184)
- When only some memories were merged into another project, search shows those and no others. Searching a project covers every project merged into it. (#8181 by @dark13b, #8218 by @JennyMa11)
- A relative folder matches only itself. (#8221 by @rtmalikian, who also reported it in #8220)
- Opening a file no longer brings up history from another, unmerged branch, and neither does the memory search beside it. (#8230 by @junnhwan, who also reported it in #8228)
- In Claude Code and Cursor, a turn that ends without a written reply is no longer summarized with the previous turn's answer. (#8231 by @junnhwan, who also reported it in #8229)
- With many worktrees of one repository, a save refreshes at most four of them, and a refresh no longer misses a write to a newly added project. This is the part of #8154 that was still open. (#8211, #8194 by @JennyMa11)

### Everything else

- TeamBrain finds your team again when the saved one is a team you left and you are in only one other. (#8224 by @Screddyice)
- For people working on claude-mem: `npm run eval:retrieval` scores search, the timeline and top of mind for free, and `npm run eval:harness` compares Claude Code and Codex with and without claude-mem on six two-session coding tasks. (#8223)
- A `voight` preset for the OpenAI-compatible provider. (#8192 by @Seenfinity)
- An app that blocks outgoing connections can no longer start or replace the worker everyone else shares. (#8198 by @Puipipi)
- My Work shows a repeated quote once, keeps Chinese and Japanese sentences whole, and never cuts a character in half. (#8189, #8190, #8191 by @liugedragon)
- The viewer shows long file paths in full in search excerpts, and lists long runs of repeated prompts faster. (#8187, #8188 by @liugedragon)

## [17.20.9] - 2026-12-26

### New sessions no longer wait behind background work

On a large database with many branches and worktrees, the worker could sit at full CPU and new sessions could start without memory. @desmond-rai measured why in #8154. This release fixes most of it:

- **Checking whether a project has any memory uses the index again.** Once the database had planner statistics, that check read whole tables. (#8155 by @0xArx)
- **A new session goes ahead of background refreshes.** It no longer waits behind several cached blocks being rebuilt. (#8164 by @xinxuxin)
- **Old commits no longer pile up in the cache.** Every commit, and in repositories with more than 2,000 refs every minute, left another cached block, and each save rebuilt up to 64 of them. Only the newest one per branch is kept. (#8176)
- **Still open:** with many active worktrees of one repository, each save still rebuilds one block per worktree. #8154 stays open for that.

### Failed observer requests are not paid for twice

- When a provider bills a request but its answer is unusable, claude-mem no longer sends the same work again. (#8149 by @ZedingZhang)
- Shortening several long fields at once no longer goes over the limit on paid retries. (#8147 by @ZedingZhang)
- Recovering a turn uses the request from the app and session you picked, even when two apps share a session ID. (#8145 by @wufei-png)
- Gap reports no longer miss work when two sessions reuse a tool ID, and they run faster. (#8139, #8160 by @wufei-png)

### Finding things

- Searching for a file name also finds work that read or changed that file without mentioning it. (#8152 by @tanmaythanvi)
- Paging through results by date no longer skips or repeats any when search by meaning is on. (#8151 by @wufei-png, who also reported it in #8143)
- Opening a session summary from search shows what was done, learned and left to do. (#8159 by @junnhwan, who also reported it in #8158)
- With branch-scoped memory on, the timeline no longer opens around a memory hidden on your branch. (#8150 by @Wrestle7)
- `includeScores=true` on the search API returns each result's distance, so you can pick a cutoff from real numbers. (#8179 by @maxmad64bis)
- `get_tool_uses` shows JSON file contents exactly as stored. (#8156 by @hyofeng)
- Repository trace gives the right line numbers for shortened code. (#8168 by @liuyinchu)

### Starting and forking sessions

- When a new session's memory has to be cut to fit, the latest handoff stays and older session titles go first. (#8162 by @junnhwan, who also reported it in #8161)
- A forked Codex session no longer saves its parent's history again, and its new work is saved under the right session. This needs Codex 0.152 or later. (#8157 by @wufei-png)
- If your worker is managed on another machine or by a service manager, agents ask you to restart it instead of trying themselves. (#8178 by @maxmad64bis)

### Privacy and Cloud Sync

- Fly.io tokens are redacted before anything is saved. (#8153 by @sameerkali)
- Switching Cloud Sync accounts and back keeps memories that were still waiting to upload. TeamBrain matches shared folders by their full repository name. (#8080 by @ajsai47, #8133)
- Telemetry links an installation to one verified Cloud Sync account only. An optional copy of telemetry to Tinybird is off unless you enroll. (#8140, #8137 by @wiesenthal)

### Providers

- **New presets** for the OpenAI-compatible provider: GMI Cloud (#8167 by @puri-adityakumar) and dory2-metal, which runs on your own Apple silicon Mac (#8142 by @maralski).
- Named profiles can list their own `fallbackModels`. (#8180 by @maxmad64bis)
- The Claude options in the viewer say which sign-in method is configured. (#8144 by @wufei-png)

### My Work, the viewer and the iMessage app

- Dates that don't exist, such as Feb 30, stay as written, and Find matches letters like `İ` and accents typed in different ways. (#8165, #8166 by @liugedragon)
- Untitled Windows sessions show the project folder, and importing review cards checks every original first. (#8170, #8171 by @wzxsdf)
- The log view reads files with Windows line endings. (#8175 by @liugedragon)
- The iMessage Mac app explains why some people's names are missing and how to add them. (#8134, #8135)

## [17.20.8] - 2026-12-25

### A stuck worker is replaced right away

- **claude-mem no longer goes quiet after it ends a stuck worker.** It ended the worker, then took the one it had just killed for a running worker and didn't start a new one. Nothing was saved until something else started a worker. The replacement now starts straight away. (#8131, reported and traced by @Mingbling1 in #8128)

### Codex

- After a restart, a Codex subagent's tool calls stay with the project it had moved to, instead of going back to the one it started in. (#8130 by @wufei-png)
- Codex turns now record which model you were using even when Codex hands over the answer directly, and claude-mem reads far less of the transcript to find it. (#8127 by @wufei-png)

### Right project, right filters

- Tools from apps that work without a folder, such as ODS, are saved under the project named when the session started, not under `unknown`. Records saved earlier don't move. (#8126 by @wufei-png)
- `observer gaps --session` now respects the project and start-time filters. (#8125 by @wufei-png)

## [17.20.7] - 2026-12-25

### Long turns no longer stall the worker

- **Saving an event stays fast however long the turn gets.** claude-mem keeps a searchable archive of each turn, and adding one event read every row the turn already had. In a turn with tens of thousands of events, such as one prompt running many subagents, the worker stopped answering and events were skipped. The archive now has an index for that lookup: with 70,000 rows in the turn, one event takes 0.16 ms instead of 155 ms. (#8124, reported and diagnosed by @Mingbling1 in #8123)
- The index is built once, on the first event saved after updating. That took about a second on a 2 GB test database.

## [17.20.6] - 2026-12-25

### Saving keeps up on a busy Windows PC

- **claude-mem no longer starts git for every event.** The worker looked up the project of each event by starting git and waiting for it. On a busy Windows PC those waits piled up, hooks gave up and events were not saved. It now asks git once per folder and asks again when the folder's repository changes. My Work also opens with far fewer git starts. (#8122 by @LuckVd, reported by @Gekkeloetje in #8121 and @Lamona1226 in #8119)

### Setup uploads nothing unless you choose it

- In browser setup, recent conversations and every detected tool now start unticked. The page shows in full what an upload would send and who receives it, and the product-improvement choice starts off. Setup finishes without uploading anything. (#8120)

### Cloud Sync

- On a Mac, Claude Desktop and Codex Desktop can show a small panel after a compaction during a Cloud Sync trial with no card saved. **Not now** hides it, it shows at most three times per trial, and `CLAUDE_MEM_CLOUD_SYNC_PANEL=off` turns it off. On Windows it is off unless you turn it on. (#7747, #7748 by @ajsai47)
- `claude-mem telemetry enable` can link this install's usage data to your Cloud Sync account. It asks first, and the default is no. (#8078 by @ajsai47)

### Secrets stay out of memory

- Redaction now covers Vercel tokens, Square tokens and application secrets, and the key in Azure connection strings, along with the output of more commands that print secrets, such as `sops -d` and `az storage account keys list`. (#8109, #8111, #8113, #8115, #8117 by @KhadeerBasha1232)
- Code and ordinary sentences after `cookie:` are no longer redacted. (#8082 by @tanmaythanvi)

### Search, Pi and skills

- A search limited to files no longer returns every prompt in the project. (#8086 by @mmoore950)
- Repo index traces find files without an extension by name. (#8118 by @liuyinchu)
- In Pi, a turn's summary waits for a retried reply, so it includes the answer you got. (#8079 by @socaseinpoint)
- The agent cost report counts prompts typed in the Claude desktop app, and merges, publishes and reverts run in PowerShell. (#8084, #8085 by @mmoore950)
- `owner-goals` leaves out prompts that a Codex fork copied from its parent. (#8087 by @mmoore950)

### Code outlines

All by @KhadeerBasha1232:

- `.pyi` stubs are read as Python and `.hxx` headers as C++. (#8105)
- Files loaded by Shell, Lua, Zig and PHP scripts are listed as imports. (#8107)
- Outlines also list SQL procedures, Swift macros and associated types, Haskell pattern synonyms and instances, Scala package objects, Delphi helpers and CSS `@scope` blocks. (#8089, #8091, #8093, #8095, #8097, #8099, #8101, #8103)

## [17.20.5] - 2026-12-25

### claude-mem no longer stops other programs

- **Stopping, restarting or updating claude-mem could close an unrelated program.** After a reboot or a crash, claude-mem still had the process numbers of its old helpers on file. If your system had since given one of those numbers to another program, claude-mem stopped that program, on Windows together with everything it had started. It now checks when a process started, and leaves alone any that started after its own record was written. (#8077, reported by @doosexpressy-dev in #8075)

### OMP saves your work again behind an HTTP proxy

- The OMP hook reaches the worker on your own machine directly when a proxy is set. If the proxy could not reach your machine, no prompt, tool call or summary was saved and no memory was added. (#8076 by @socaseinpoint)

### Hooks stay current on every host

- Codex, T3 Code and the other hosts now replace an outdated hook launcher when a session starts, as Claude Code already did. `doctor` compares against the installed plugin, and `teambrain status` shows your local versions. (#8064 by @Screddyice)
- `doctor` warns when a Codex or Antigravity plugin copy is older than your install, and names the command that refreshes it. (#8044 by @nanami7777777)

### My Work, TeamBrain and the observer

- My Work can write its card summaries with your signed-in Claude Code account. Choose **Claude Code** under **My Work summary provider**; it is off until you do. (#8042, #8052 by @mehmetcelik7)
- New settings `CLAUDE_MEM_OBSERVER_EFFORT` and `CLAUDE_MEM_WORK_VIEW_CLAUDE_EFFORT` choose the effort Claude uses. Both are empty by default, which changes nothing. (#8053 by @mehmetcelik7)
- TeamBrain sorts shared folders by recent use and shows how many notes each one has. (#7776 by @ajsai47)
- Rules tied to files also match when text follows the path without a space, as in Japanese, Korean, Thai and Chinese. (#8049 by @LeviReisJs)

### Code outlines and symbol search

All by @LeviReisJs:

- **Descriptions:** comments above multi-line decorators, Rust attributes and C++ `template` lines are found, and so are block comments in Lua, Haskell, Ruby and Pascal, `--` comments and one-line blocks. A CSS `*` rule is no longer read as a comment. (#8058, #8065, #8066)
- **Opening a symbol by name:** `Owner.method` works when the owner sits inside a namespace or module, and `Store::reset` style names work in more languages. A Python function with `@overload` signatures opens its implementation. Haskell operators are found with or without parentheses. (#8048, #8050, #8068, #8069)
- **JavaScript and TypeScript:** functions in an object, functions without a body in `.d.ts` files, interface methods and re-exports are listed. Class headers keep the braces inside them. (#8054, #8061, #8067, #8070, #8073)
- **C and C++:** template specializations, pointer and array typedefs, function-like macros and names in parentheses are listed. (#8047, #8051, #8055, #8060)
- **Functions held in a variable or constant** are listed in Go, PHP, C++, Python, Kotlin, Scala, Ruby, Swift and Lua tables. (#8046, #8056, #8062)
- **More languages:** Go interface methods, SQL materialized views, types and triggers, CSS media queries, Zig error sets, and Haskell type families and foreign imports. (#8045, #8057, #8059, #8073, #8074)

### Skills

- The memory scripts send the local API token, so they no longer get a 401. (#8005 by @KhadeerBasha1232)
- `owner-goals` reads Codex sessions from `CODEX_HOME`. (#7999 by @KhadeerBasha1232)
- The agent cost report takes the PR number and tag from the command, counts merges and publishes that start with a variable, and no longer flags addresses that only end in a denied name. (#8011, #8013, #8017 by @KhadeerBasha1232)

## [17.20.4] - 2026-12-24

### Pi saves your work again behind an HTTP proxy

- **Pi reaches the local worker directly when a proxy is set.** With `HTTP_PROXY` or Pi's own `httpProxy` setting, the Pi extension asked the proxy for the worker on your own machine. If the proxy could not reach it, no prompt, tool call or summary was saved and no memory was added. Requests to this machine now skip the proxy; everything else still uses it. This is the Pi side of the fix in 17.20.3. (#8037 by @socaseinpoint)

### More secrets are redacted before they are stored

- Replicate API tokens. (#8029 by @KhadeerBasha1232)
- RubyGems API keys. (#8025 by @KhadeerBasha1232)
- Netlify tokens. (#8027 by @KhadeerBasha1232)
- Brevo API and SMTP keys. (#8031 by @KhadeerBasha1232)
- Airtable personal access tokens. (#8033 by @KhadeerBasha1232)

### Memory, search and rules

- A memory you save by hand appears in the very next session. (#7968 by @ajsai47)
- Searching by concept returns only matching observations, no longer every summary and prompt in the project. (#7976 by @mmoore950)
- Rules tied to files also match when your prompt puts the path in bold or italics. (#8035 by @mmoore950)
- File history shows the right icons for security observations. (#8023 by @KhadeerBasha1232)

### Integrations

- OMP connects and sends the local API token when the worker listens on `0.0.0.0` or `::`. (#8019 by @KhadeerBasha1232)
- Cowork finds the cloud sync token when `settings.json` keeps its keys in `env`. (#8021 by @KhadeerBasha1232)

### Code outlines and symbol search

- Searching for `Store::reset` finds the method in Rust and PHP projects. (#8034 by @mmoore950)
- A type alias shows the type it stands for. (#7971 by @LeviReisJs)
- Haskell functions after `let` or a nested comment are listed once. (#7972 by @LeviReisJs)
- Methods of a Scala companion object can be opened by name. (#7973 by @LeviReisJs)
- Methods of generic Go and Rust types open by the plain type name. (#7979 by @LeviReisJs)
- Swift subscripts are listed. (#7982 by @LeviReisJs)
- Methods of an anonymous class are no longer listed under the class around it. (#7977 by @LeviReisJs)
- A local function no longer hides a method with the same name. (#7978 by @LeviReisJs)
- Haskell bindings without arguments and operators are listed. (#7980 by @LeviReisJs)
- Scala givens and extensions are listed with their methods. (#7981 by @LeviReisJs)
- Methods in a Ruby `Struct` or `Class` block stay inside its constant. (#7983 by @LeviReisJs)

### Skills

- Installing a mode keeps the rest of your `settings.json`. (#8001 by @KhadeerBasha1232)
- `owner-goals` reads and writes prompts as UTF-8 on Windows. (#7974 by @mmoore950)
- `owner-goals` keeps quotes in Russian, Greek, Japanese and other non-Latin scripts. (#7975 by @mmoore950)
- `owner-goals` hides only its prompts folder from git. (#7997 by @KhadeerBasha1232)
- The agent cost report counts what you type in Codex. (#8036 by @mmoore950)
- The agent cost report matches label keywords as whole words. (#8015 by @KhadeerBasha1232)
- The agent cost report counts a `git revert` that follows another command. (#8007 by @KhadeerBasha1232)
- The agent cost report reads transcripts from `CLAUDE_CONFIG_DIR` and `CODEX_HOME`. (#8009 by @KhadeerBasha1232)
- `standup` keeps headings inside the message that holds them. (#7985 by @KhadeerBasha1232)
- `standup` stops watching when a summation closes the room. (#7987 by @KhadeerBasha1232)
- `standup` keeps the old chat when its file has no `.md` ending. (#7989 by @KhadeerBasha1232)
- `standup` marks the current worktree when run from a subfolder. (#7991 by @KhadeerBasha1232)
- `standup` counts edits to untracked files and files with non-ASCII names. (#7993 by @KhadeerBasha1232)
- `standup` accepts a message that starts with `--`. (#7995 by @KhadeerBasha1232)
- `translate-readme` keeps the closing fence of a final code block. (#8003 by @KhadeerBasha1232)

## [17.20.3] - 2026-12-24

### Prompts are saved again when HTTP_PROXY is set

- **Hooks reach the local worker directly behind a proxy.** With `HTTP_PROXY` set and `NO_PROXY` missing `127.0.0.1`, the hooks asked the proxy for the worker on your own machine. No prompt was saved, and Claude was told to restart a worker that was running fine. The hooks, the worker commands and the transcript watcher now keep requests to this machine off the proxy; everything else still uses it. This needs Bun 1.3.12 or newer. On an older Bun, set `NO_PROXY=127.0.0.1` in your shell. (#7967 by @karthikodes)
- The `owner-goals` skill also sends its local worker requests past the proxy. (#7933 by @Aashutosh-Mahajan)

### Capture keeps going

- Pi keeps recording a turn after it compacts in the middle of a long run, and the summary carries the final answer. (#7963 by @socaseinpoint)
- When writing to the Codex app-server fails, the next turn starts a fresh process instead of failing against the broken one. (#7962 by @VIOLETee0)
- With `CLAUDE_MEM_LOCAL_API_TOKEN` set, OpenClaw, Hermes and OMP send the token, so they record and recall again. (#7937, #7931, #7932 by @Aashutosh-Mahajan)
- With the worker listening on `0.0.0.0` or `::`, Hermes on Windows and the `screenpipe` skill connect to it correctly. (#7935, #7934 by @Aashutosh-Mahajan)
- The transcript watcher moves past trailing skippable frames in zstd transcripts instead of reading them again. (#7949 by @xqnode)

### Privacy and security

- In Cowork, a `<private>` block that contains another one is removed whole before anything is sent. (#7930 by @Aashutosh-Mahajan)
- `claude-mem import chats` leaves out Claude's replies to a fully private prompt. (#7940 by @tanmaythanvi)
- Other web pages open on your machine can no longer read backup status, the snapshot list or capture receipts from the worker. (#7964, #7965 by @DeryFerd)
- The worker's origin check parses addresses strictly, so look-alikes such as `http://127.0.0.1:37777.evil.com` are refused. (#7943 by @xqnode)
- The folder Claude credentials are read from can no longer be changed over HTTP. (#7936 by @mcgrapeng)
- Folder `CLAUDE.md` files and Cursor rules are written through an unpredictable temp file, so a planted symlink is not followed. (#7958 by @LeviReisJs)

### Far fewer disk writes

- Two queries that ran on every context refresh no longer spill sort data to disk. One user measured about 900 GB of writes a day. (#7944, #7947 by @nanami7777777, reported by @forge-it in #7942)

### Search and code outlines

- The repository index picks recent decisions by their actual time, so older ones no longer crowd out the newest. (#7961 by @jaymedcx)
- Repository traces find an indexed file by its exact name or path. (#7953 by @liuyinchu)
- Code outlines list type aliases, unions and enums they skipped, keep a Java enum's methods inside it, show a Haskell function once, and drop the closing hashes of a Markdown heading. (#7954, #7955, #7957, #7956 by @LeviReisJs)

### Providers and integrations

- New Flatkey and Kitool presets for the OpenAI-compatible provider. (#7938 by @AM-young-fun, #7946 by @sweetyknight)
- The MCP HTTP server closes sessions that never finish starting and rejects aborted requests. (#7939 by @VIOLETee0)
- Editing a Codex config that contains multiline arrays no longer breaks it. (#7952 by @xqnode)
- Hindsight addresses with a `#` fragment or a bare `?` are rejected. (#7945 by @xqnode)
- Chat import reads `cleanupPeriodDays` from a `settings.json` saved with a byte order mark. (#7959 by @LeviReisJs)
- My Work keeps its derived projects separate for each database. (#7951 by @xqnode)

### Maintenance

- Linux CI jobs skip an unused CUDA download that kept timing out. (#7941 by @Aashutosh-Mahajan)

## [17.20.2] - 2026-12-24

### MiniMax models work again through a gateway or alias

- **The observer no longer fails on every request to MiniMax M3.1 or M4.** These models always think, so they refuse a request that turns reasoning off with "requires adaptive thinking". Claude-Mem did not recognize that wording, treated it as a fatal error and dropped every observation. It now resends the request once without the reasoning setting, the same recovery it already used for OpenRouter models whose reasoning cannot be turned off. (#7929 by @mcgrapeng)
- The Pi extension now honors `CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES`. With it on, a Pi session starts with memories recorded in your other tools too, as Claude Code, OpenCode and OMP already did. (#7929 by @mcgrapeng)

### Providers and sync

- New Sidehop preset for the OpenAI-compatible provider. The guide notes that Sidehop passes requests on to other model companies, some of which may keep request content under their own terms. (by @hotairbag)
- An IPv6 address only counts as a private local server, which needs no API key, when its whole first group matches a private prefix. (#7875 by @xqnode)
- Cloud Sync hub URLs with a bare `?` or `#` are rejected. (#7927 by @xqnode)

### More secrets redacted before anything is saved

- New token and key types: all GitLab tokens (#7838), all Doppler tokens (#7841), Supabase secret keys (#7843), Telegram bot tokens (#7845), Cloudflare API keys and tokens (#7847), PlanetScale tokens and database passwords (#7868), New Relic user API keys (#7870), Docker organization access tokens (#7900), Google OAuth client secrets (#7909), Figma personal access tokens (#7911) and Tailscale keys (#7913). By @KhadeerBasha1232.
- Cookies passed to curl with `-b` or `--cookie`, including after a quoted path or a continued line (#7849, #7923), AWS credentials passed as a command argument (#7851), a URL password that contains an `@` (#7856) and a private key cut off before its END line (#7858). The output of more commands that print credentials is dropped (#7854, #7915). By @KhadeerBasha1232.

### Folder CLAUDE.md files

- `generate` stays out of excluded folders, honors the local-file setting, includes observations from merged worktrees, cleans generated files in tracked folders it skips by name, and writes to a folder named like its parent and to the top folder of a submodule. (#7825, #7827, #7828, #7836, #7917, #7919 by @KhadeerBasha1232)
- Standalone regeneration includes merged worktree observations, honors local files, handles mixed timestamps and keeps your own Markdown examples during cleanup. (#7829, #7830, #7831, #7832 by @priy-anshugupta)
- A title with a `|` or a line break stays on one table row. (#7826 by @ryrenz)

### Uninstall removes what it added, and only that

- Uninstall now removes the Roo Code MCP server and rules file (#7861), the context section in `WARP.md` and `copilot-instructions.md` (#7864), caches and logs in the folders each OS really uses (#7880), the Grok Build rules file from every installed folder (#7890), the Cursor context rule from every registered checkout (#7892) and the Windsurf context file from every registered workspace (#7894). OpenClaw and OpenCode configs without Claude-Mem in them are left untouched (#7896). By @KhadeerBasha1232.

### Integrations

- Windsurf refreshes its rules file when new memory is saved and keeps saved context when you reinstall with the worker down. (#7884, #7886 by @KhadeerBasha1232)
- Goose follows `XDG_CONFIG_HOME` and `GOOSE_PATH_ROOT`, and keeps capturing when the digest size setting is not a number. (#7888, #7903 by @KhadeerBasha1232)
- Hindsight logs why it rejected an observation. (#7898 by @KhadeerBasha1232)
- OMP keeps recalled memory in the same place in the prompt across turns, so prompt caching keeps working. (#7878 by @anzhen-tech)
- In VS Code, the saved prompt is what you typed, not the file you had open. (#7926 by @tanmaythanvi)
- Hooks recognize internal folders written with a trailing separator or different Windows casing. (#7872 by @xqnode)
- File paths in prompts are matched only between paired quotes. (#7928 by @xqnode)
- Codex config parsing rejects non-scalar Unicode escapes in quoted keys. (#7812 by @rtmalikian)

### Search, viewer and My Work

- Stop words no longer crowd out better `dumb_search` matches. (#7852 by @guosh996)
- File context ranks the sessions that changed a file first, whatever form its path was saved in. (#7921 by @KhadeerBasha1232)
- The viewer lists a merged project once, under its target, and shows observations and summaries from chained merges. (#7807 by @xfurqan0, #7816 by @HEOJUNFO)
- Timeline queries keep the session summary's branch, and tool-use search handles seconds and milliseconds alike across date filters and ordering. (#7808, #7810 by @dark13b)
- Recovered tool uses are ordered and stamped by the actual moment they happened. (#7814 by @shuhuNB515)
- The repository index ranks recent repositories by normalized session time. (#7881 by @priy-anshugupta)
- A submodule inside a linked worktree is filed under its superproject. (#7824 by @KhadeerBasha1232)
- My Work's background sync no longer pegs a CPU core at 100% on large databases. (#7815 by @ajsai47)

### Agent cost report

- Charges are counted correctly: distinct events without API IDs are kept (#7818), distinct model and cache charges survive device imports (#7833), unrelated worktrees stay out of a project's spending (#7839), a merged PR is counted once across repository spellings (#7859) and coverage stops at the provider snapshot time (#7871). By @Afloat16.
- Safer runs: invalid offline rates are rejected before the price table is copied (#7834), a stale print view is refreshed before a PDF export (#7862), the input database is kept when its snapshot folder is reused (#7865), a zero classifier budget sends no requests (#7866), rule outcomes are compared by Pacific calendar day (#7873) and stale labels for reused work item IDs are rejected (#7874). By @Afloat16.
- A Codex fork is no longer charged for its parent's tokens, and a report that crosses a year shows both years. (#7905, #7907 by @KhadeerBasha1232)

### Maintenance

- Anonymous usage telemetry records how long the per-prompt top-of-mind check takes. (#7804)
- Refresh, checkout and scan states each have one definition. (#7809 by @0xArx)
- Steadier tests. (#7813; #7877, #7925 by @KhadeerBasha1232)

## [17.20.1] - 2026-12-23

### Search Claude-Mem before looking elsewhere

- **Start with past work, even for an ordinary lookup.** Claude-Mem now asks connected agents to check memory before searching code, files, apps, the web or another memory system. Agents review the index, check the timeline around relevant hits and read only selected records. They can continue if memory is unavailable or has no relevant hits, and should verify current facts against live sources. (#7805)
- **Carry the rule across agents.** Shared MCP instructions, native integrations and the copy-paste setup prompts include the same search order. Existing settings for MCP memory guidance and user-edited Antigravity rules are preserved. This is guidance for the host agent. It does not block host tools.

## [17.20.0] - 2026-12-23

### Top of mind: your standing rules, checked on every prompt

- **Mark a rule or a tool once, and Claude-Mem brings it up when it fits.** Top of mind is a short ranked list of the rules you keep repeating and the tools you name for a job. Before each prompt, Claude-Mem asks your memory model one quick question, "does anything here apply to this prompt?", and adds only the lines that fit, or nothing. If the check fails or runs out of time, the prompt goes through unchanged. With nothing marked, no model call is made. (#7724)
- **Agents can read and mark the list.** Two new MCP tools, `top_of_mind` and `top_of_mind_mark`, and a new `top-of-mind` skill. An item rises when it is marked, repeated or opened, drops when it is corrected, and fades with time. (#7724)
- **The same list on every computer.** Top of mind travels through Cloud Sync alongside your synced to-do lists, and reaches the Claude Cowork plugin through cmem.ai. To turn the per-prompt check off, set `CLAUDE_MEM_TOP_OF_MIND` to `false`. (#7724)
- **Older computers are left alone.** Computers on earlier versions never receive these rows, so they never show up there as to-dos. cmem.ai, the self-hosted sync API and the self-hosted sync hub all hold them back, and a computer that upgrades catches up once on its own. (#7724, #7732)
- A top-of-mind check stops as soon as the prompt that asked for it is gone or out of time, instead of running on in the background. (#7760 by @VIOLETee0)

### Use Claude-Mem in more places

- **Agent Plugins 1.0.** A package in `integrations/agent-plugins` lets apps that support Agent Plugins 1.0, such as GitHub Copilot CLI, save and search memory through `claude-mem mcp`. It does not capture sessions automatically. (#7780 by @priy-anshugupta)
- **JetBrains Air.** `npx claude-mem install --ide jetbrains-air` adds the MCP server to JetBrains' shared settings and keeps your other servers. It runs only when you choose it. (#7779 by @priy-anshugupta)
- **Claude-Mem Lite 0.20.0 for OpenClaw** works with no extra server, adds a `claude_mem_decisions` tool to list, export and forget saved decisions, and can pass memories to a full Claude-Mem on the same computer when you turn that on. (#7720, #7721 by @ajsai47)
- New guides: a "Works Everywhere" quickstart in the README (#7774 by @ajsai47), an OutSystems memory workflow (#7758 by @wzxsdf) and a NemoClaw sandbox check for OpenClaw (#7759 by @wzxsdf).

### TeamBrain

- When you join or share a TeamBrain, Claude-Mem asks, for each folder you pick, whether its sessions start with the team brief and whether to keep CLAUDE.md files of recent work in its subfolders. The sharing page has both switches for each folder, and `teambrain status` shows them. (#7756 by @Screddyice)

### Local repository index, off by default

- The Memory viewer's repository index page lists your recent Git repositories, so you can turn indexing on or off one repository at a time without a disk scan. A decision card in the feed can be pinned as a repository rule in one click; a repository that is not indexed yet asks first. (#7782 by @ajsai47)
- Searching for an exact symbol name works even when the query has no other keywords. (#7789 by @liuyinchu)

### Safer by default

- The observer and Claude-Mem's other background Claude processes refuse messages sent by other Claude Code sessions on the same computer, so an unrelated message can no longer be stored as memory. (#7784 by @rigel905)
- A public address that only starts like a private one, such as `10.example.com`, is no longer treated as a local model server that needs no API key. (#7716 by @rtmalikian)
- Model servers on Docker service names, Tailscale and `.lan` addresses run without an API key, like other local servers. (#7753 by @LeviReisJs)
- Secret redaction matches word boundaries correctly after escaped spaces. (#7729 by @zhengqiuyang)
- `observer recover` and `backfill-titans` send the local API token, so they work when the worker requires it. (#7744 by @zhengqiuyang)

### My Work records what you actually did

- Commits, branches and pull requests are recorded however the command is written, including inside shell blocks or behind `timeout`. (#7737, #7755 by @LeviReisJs)
- A pull request gets its own `--title`, not an earlier issue's, and a push that was only mentioned in a note or message is no longer listed. (#7741, #7757 by @LeviReisJs)
- Temporary and agent folders are recognized in any Windows path spelling. (#7736 by @LeviReisJs)
- Recent requests saved with older second-based times show up, and subagent results and tool activity line up correctly. (#7790, #7792 by @priy-anshugupta)
- A refresh keeps running when its worker belongs to another user. (#7726 by @karthikodes)
- A tapped suggestion card stays flat on phones. (#7746 by @HEOJUNFO)

### Old and new timestamps agree

- Records saved in seconds and records saved in milliseconds are compared as the same moment for prompts, hook matches, tool activity, observer gaps, the sync recovery preview, prompt retries and capture receipts. (#7728, #7731 by @shuhuNB515; #7765, #7766 by @Aashutosh-Mahajan; #7783, #7791 by @priy-anshugupta)

### File context and rules

- File and memory context follows `cd` and PowerShell `Set-Location` to the file a command reads, and works for wildcard and PowerShell reads. (#7771 by @Jivhesh, #7793 by @priy-anshugupta, #7754 by @LeviReisJs)
- A file's history is found whatever the case of the drive letter. (#7743 by @LeviReisJs)
- A file rule matches when the path is followed by `?` or a line range, and trigger words that start with the Turkish İ match. (#7733 by @LeviReisJs, #7788 by @xfurqan0)
- A project `.claude-mem.json` saved with a byte-order mark is read correctly. (#7735 by @LeviReisJs)

### Folder CLAUDE.md files

- Folder files are written when the path has a space or `#`. (#7725 by @tanmaythanvi)
- Regeneration keeps Unicode folder names, respects a zero observation count, counts direct children before limiting, and matches nested folders on Windows. (#7785, #7786, #7787 by @priy-anshugupta; #7767 by @Aashutosh-Mahajan)

### Codex, Gemini, Goose and Hermes

- Codex: a message sent while Codex is working keeps the turn, files changed by its patch tool are collected, removing the old `mcp-search` server removes only its own lines, and idle clients are recycled correctly. (#7773, #7775, #7769 by @Jivhesh; #7761 by @VIOLETee0)
- Gemini: a queued rate-limit wait can be cancelled without waiting for earlier ones. (#7795 by @VIOLETee0)
- Goose on Windows keeps non-ASCII prompts. (#7762 by @Aashutosh-Mahajan)
- Hermes keeps the project name for non-ASCII folders and reaches the local worker past `HTTP_PROXY`. (#7764, #7763 by @Aashutosh-Mahajan)
- The agent cost report keeps Codex usage across missing totals. (#7722 by @Afloat16)

### Also fixed

- Search no longer skips mixed memory results on later pages, and finds Windows folder records across non-ASCII case changes. (#7752 by @guosh996, #7719 by @Wrestle7)
- Words that start with the Turkish İ are found in viewer filters, knowledge corpora and transcripts, and a title that contains `|` stays in one column of a search results table. (#7797, #7798 by @mubarizmuradov)
- Text recovered from a damaged observation shows `<`, `&` and other characters instead of their `&lt;` and `&amp;` codes. (#7799 by @mubarizmuradov)
- Context keeps emoji whole where text is shortened for a model, and work on the project folder itself is labeled `.` instead of a blank heading. (#7768 by @Jivhesh, #7770 by @karthikodes)
- Smart read parses files on Windows without a C compiler. (#7751 by @tanmaythanvi)
- Deliverables copy files whose Windows path differs in letter case or uses short 8.3 names. (#7717 by @tanmaythanvi)
- Removing the only MCP entry from a JSONC settings file keeps its trailing comments. (#7745 by @zhengqiuyang)
- Transcript parsing removes memory tags before shortening tool-only commands. (#7730 by @zhengqiuyang)
- Settings show a saved Drex key as configured. (#7778 by @rigel905)

## [17.19.0] - 2026-12-23

### Your secrets stay out of memory

- **Recognized secrets are now redacted by default.** API keys, tokens and private keys that claude-mem recognizes are removed before notes and logs are written. To go back, set `CLAUDE_MEM_REDACT_ENABLED` to `false`. (#7650 by @DeryFerd)
- Commands that print a bare credential, such as reading a Kubernetes secret, have their output left out of memory. (#7698 by @vinirib)
- Pages from other local sites can no longer read My Work, setup or TeamBrain data from the worker. (#7638 by @DeryFerd, #7670 by @dark13b)

### Codex settings are safe during install

- Installing claude-mem for Codex no longer deletes unrelated settings that sit below the old `mcp-search` server in `config.toml`. (#7710 by @MaxUaLLM)
- Settings written as dotted keys or inline tables, such as `features = { web = true }`, are updated in place. Before, the install could leave a `config.toml` that Codex could not read. (#7711 by @MaxUaLLM)

### Search finds the current answer

- When a decision has changed over time, a relevance search shows the current choice first. Asking what came before it shows the earlier one first. (#7703 by @ajsai47)
- A search that finds nothing now tries the topic words and their other forms. (#7694 by @ajsai47)
- Upper and lower case match in every alphabet, so `école` finds `ÉCOLE` and `привет` finds `Привет`. (#7684 by @vinirib)
- Searching inside long histories is faster when no note contains every word. (#7632 by @wzxsdf)

### TeamBrain

- `npx claude-mem teambrain backfill` copies recent notes from the projects you share to your team. Once you have chosen which connected apps to include, it goes back only as far as that choice, using the choices saved on that computer. (#6690 by @ajsai47, #7333 by @Screddyice)

### New, off by default

- **Local repository index.** `npx claude-mem repo-index setup` indexes a checkout on your computer, so prompts can point to the right files and show decisions you have reviewed. (#7672, #7695, #7697, #7702 by @ajsai47)

### Also fixed

- My Work on Windows shows commits, branches and pull requests made through PowerShell. (#7707 by @tanmaythanvi)
- Windows settings files saved with a byte-order mark are read correctly. (#7663, #7666 by @fazal-bhinder)
- Windows project paths get the right project name on Mac and Linux workers. (by @xixi-box)
- A to-do can be closed by its ID, and closing a name that was never on the list is refused instead of leaving the original open. (#7689 by @LuckVd)
- Notes that differ only by a minus sign or a long option, such as `-1` and `1`, are no longer merged. (#7685 by @Afloat16)
- Reasoning that ends with only a closing think tag is removed for OpenAI-compatible providers. (#7705 by @ajvikram)
- The updater keeps its repair notice while Claude still loads an incomplete plugin. (#7626 by @ajsai47)
- The Grok Bot script runs on Windows and from folders with spaces. (#7636 by @Aashutosh-Mahajan)
- Wrapped reminders are easier to read and stop once you choose the X thread. (#7614, #7644 by @ajsai47)

## [17.18.1] - 2026-12-21

### Memory capture reliability

- `npx claude-mem doctor` now distinguishes intentionally disabled capture from a refused observer login, even when the worker answers health checks. It gives targeted repair advice without printing the provider response. (#7640)
- Session startup skips a redundant probe when the worker version already matches and readiness is confirmed. This leaves more time for the first prompt to reach the worker. (#7641)
- Claude stream authentication refusals now use the existing access-failure handling and cooldown. This keeps the session available for fresh work after access is restored. (#7642)
- Observer setup failures now point to the correct dependency, including an unavailable working directory. Existing opt-in aggregate error reports distinguish failed starts from inference attempts. (#7643)

If sessions appear without observations, run `npx claude-mem doctor`, resolve any reported setup or access issue, then try a new session. This patch does not re-enable disabled capture or replay missed activity.

## [17.18.0] - 2026-12-21

### Follow a question back to the evidence

- **MemSearch can reuse what it learns from a follow-up.** Start with search, timeline and selected observations as usual. If a deployment note says a rollout succeeded but leaves out which service timed out, ask for a local re-observation. The focused TITANS observer checks existing notes and can revisit the relevant archived text, including turns that never produced a note. It searches the combined findings again and reports which saved notes it considered, which events it revisited and which findings it added. (#7625)
- **Keep the new evidence when you choose.** Preview `reobserve_transcript` to see the scope and maximum model calls. Applying the request uses an installed local Ollama model. Save supported findings explicitly with `save_meta_observation` or the CLI’s `observer dream --dynamic --apply --save`. The local index keeps earlier notes alongside the additions. A later question can combine saved actions and quantities from the same source without sending the original event text to the model again.
- **Check the citations before relying on a total.** The worker checks new quotes against archived text and computes sums from cited quantities. Partial or resumed pages yield no whole-series answer. Coverage is limited to the permitted archive, and deciding whether two accounts describe the same event still takes judgment. [How local re-observation works](https://github.com/thedotmack/claude-mem/blob/v17.18.0/docs/architecture/layer-3-replay.md#reusing-evidence-after-a-clarification)

### More reliable history and knowledge exports

- Session batches and memory exports now put the newest sessions first even when older records use seconds and newer records use milliseconds. (#7604 by @dark13b)
- Request progress orders older prompts correctly, displays their actual dates and can find those prompts when checking the evidence for a request. (#7617 by @LuckVd)
- Knowledge corpora retain files read or changed when an observation stored a single path as plain text or a JSON string. (#7618 by @HEOJUNFO)

## [17.17.0] - 2026-12-20

### Your year in review, at your pace

- **Come back to Wrapped when you are ready.** The native invitation in supported Claude and Codex windows stays open without a countdown. Switch windows to hide it and return to the same window to bring it back. Press Esc or click × to dismiss reminders for this profile. The recap command remains available. If startup could not show a panel, a later startup or compaction can try again. Text-only hosts keep the scheduled message. (#7559, #7561, #7592)
- **Open your private recap** with `/2026` in Claude Code, `$2026` in Codex with the shortcut installed, or `npx claude-mem@latest 2026` in a terminal. The finale illustrates how your tools could share context. Watching it transfers no memories. Eligible visitors can explore a card-free Cloud Sync trial. **Draft on X** opens a composer with the caption and public link. You choose whether to attach your card and post. (#7591)
- Fixed repeat invitations after a restart, reduced window polling on macOS and kept open panels from holding the Windows plugin directory during updates. (#7598)
- **Privacy and measurement.** A local profile gets one of two invitation layouts, with or without a second button for the community post. Anonymous telemetry can report layout, delivery, visibility and outcomes. With telemetry explicitly enabled, the automatically opened local preview can report actions such as seeing an offer or opening a draft for up to three minutes. This excludes memory contents and paths. Saved reports reopen offline. Set `DO_NOT_TRACK=1` to opt out. [How measurement works](https://github.com/thedotmack/claude-mem/blob/v17.17.0/docs/year-in-review.md#measuring-the-2026-invitation) (#7560, #7592)

### Setup, recall and everyday fixes

- The viewer now shows, copies and filters text saved in older observations. (#7602)
- Closing the installer terminal during checkout no longer leaves setup waiting indefinitely. Reopen setup and choose **Retry setup** to request a fresh checkout. A paid checkout is preserved. (#7365, #7600)
- With `CLAUDE_MEM_SEMANTIC_INJECT=auto`, follow-up prompts can recall earlier decisions. Search gives less weight to broad single-word matches, respects branch scope when loading ranked sessions and highlights copied record IDs more reliably. (#7551, #7571, #7580, #7593, #7595)
- Sessions now sort consistently across timestamps recorded in seconds or milliseconds. My Work handles completed and dropped tasks and localized date ranges more consistently. Folder context better matches Windows paths and attributes activity to the correct folder. (#7583, #7599, #7575, #7576, #7573)
- Improved transcript parsing, relative CLI paths, configuration handling and timeline ordering. Added examples for Zapier, Vapi and Perplexity Search. (#7565, #7567, #7568, #7569, #7570, #7574, #7556, #7557, #7558)

## [17.16.1] - 2026-12-20

## Starting a Cloud Sync trial connects this computer in the same step

- **Choosing the free Cloud Sync trial on the setup page now brings this computer along** (#7548 by @thedotmack). Since 17.3.1 the trial opened in a separate tab, and you had to come back to setup and press Connect your device afterwards; most people stopped in between. Now the installer opens the trial with this computer attached: start the trial, type the code the setup page shows when cmem.ai asks, and this computer syncs.
  - The trial never depends on the connection. If the installer can't attach this computer, or no new tab opens within 15 seconds, the setup page offers the direct trial link as before.

## [17.16.0] - 2026-12-20

## A Cloud Sync status line at the top of every session

- **Every session now opens with one line about Cloud Sync** (#7516 by @thedotmack), where the free-trial pitch used to be. It shows whether sync is on, how many memories and computers you have, and when this computer last synced.
  - **On a Cloud Sync trial**, the line shows the days left. Without a saved card it links to https://cmem.ai/add-card, where you can add one for $0 today.
  - **When sync is behind or stuck**, the line says how many records are waiting to upload, or how many need attention.
  - **Without Cloud Sync**, the line offers a 30-day free trial at https://cmem.ai/try-sync. A stopped plan links to https://cmem.ai/restart-sync.
  - The line costs your session no wait: claude-mem asks cmem.ai for your plan at most every 15 minutes, in the background, and never asks any other server.

## Search

- **You can now rank relevance search by meaning alone** (#7542 by @LuckVd, reported by @Sceletor in #7538). Turn off Settings → Search → Hybrid fusion (`CLAUDE_MEM_SEARCH_HYBRID_FUSION=false`) when questions worded differently from your memories put the right one below its first place. Fusion with keyword matches stays on by default.

## Auto-update

- **Auto-update works when claude-mem's worker cannot find `npx`** (#7544 by @thedotmack). A worker started by an app or a service can miss Node.js on its PATH. On macOS and Linux the updater now looks where Node.js usually lives (nvm, Volta, fnm, mise, `~/.local/bin`, Homebrew and `/usr/local/bin`). Windows is unchanged.

Thanks to everyone who contributed: @LuckVd and @Sceletor.

## [17.15.2] - 2026-12-20

## Fixes search by meaning on many Intel and AMD computers

- **Search by meaning finds the right memories again on x86 processors without VNNI** (#7543 by @thedotmack, reported by @Sceletor in #7537). Since 17.5.0, these computers gave nearly every memory the same fingerprint, so the right one often did not come up. This affects AMD Ryzen up to the 5000 series and most Intel desktop processors before the 12th generation. Apple Silicon and other ARM computers were not affected.
  - **Your search index is rebuilt for you** on every Intel and AMD computer, on your own machine and at low priority. It uses no model tokens, and your memories do not change. With a large history it can take a while; until it finishes, some older memories are found by keyword only.

## Auto-update

- **A Mac that goes to sleep during an update no longer has that update cancelled when it wakes** (#7541 by @thedotmack).

## Other fixes

- **The first-memory date in stats is right** for histories that mix older and newer time formats (#7535 by @Boulea7).
- **Less Git work in repositories with branches Git cannot compare**: Claude-mem waits a minute before asking again (#7539 by @LuckVd).

Thanks to everyone who contributed: @Boulea7, @LuckVd and @Sceletor.

## [17.15.1] - 2026-12-20

## Fixes temp folders that could fill a Windows drive

- **Claude-mem no longer fills the Windows temp folder** (#7533 by @thedotmack, reported by @DamienLaw in #7531). Since 17.14.0, in a large Git repository with unmerged branches, reads could leave `claude-mem-merge-tree-*` folders behind. One computer collected 96 GB in 22 hours. A Git check that ran over its 5-second limit was never fully stopped, so its folder couldn't be deleted, and the next read started another one.
  - **The leftover folders are deleted for you.** The worker starts removing them 5 minutes after the update. A large backlog can take hours.
  - A slow check is now stopped completely and not repeated on every read. This also ends the extra disk and processor use.

## New

- **QwenCloud preset for the OpenAI-compatible provider** (#7526 by @kwy404). Pick `qwencloud` and add your key; the address and model are filled in.

## Search and context

- **Titles in Chinese, Japanese and other languages without spaces rank properly** in quick search (#7520 by @JennyMa11).
- **Transcript search finds words that were split in storage** (#7521 by @Boulea7).
- **The note shown after compaction keeps long requests with many lines** (#7524 by @Boulea7). This note is off unless you turned it on.

## Excluded projects

- **Windows project paths match whatever their upper and lower case** (#7527 by @kwy404), and **Hermes and OMP follow the same rules as everything else in hosted mode** (#7530 by @thedotmack).

## Your 2026 year in review

- **On macOS, the reminder sits above the message box** (#7525 by @ajsai47).
- **The free trial link opens on the 30-day trial with no card** (#7528 by @ajsai47), as the recap says.
- **Anonymous telemetry now counts the reminder, the button that closed it** (#7532 by @ajsai47), **and whether a recap was made** (#7536 by @ajsai47). It never includes your stats, titles or paths, and it follows your [telemetry setting](https://docs.claude-mem.ai/telemetry).

## Integrations

- **OpenCode: shortened tool output keeps whole characters and emoji** (#7523 by @kwy404).
- **Hermes: the plugin declares every hook it uses**, so it passes the catalog's check (#7529 by @ajsai47).
- **Hermes recall trial results are published** (#7522 by @ajsai47).

Thanks to everyone who contributed: @ajsai47, @Boulea7, @DamienLaw, @JennyMa11 and @kwy404.

## [17.15.0] - 2026-12-19

## Cloud Sync starts the moment you connect, plus better search and about 40 fixes

- **Cloud Sync starts as soon as your computer is connected** (#7514 by @thedotmack). Setup said "connected", but the worker only picked up the connection once every remaining setup screen was finished. If you closed the page or the terminal first, nothing synced until the worker next restarted. Now it starts within seconds.
  - **Already connected and seeing nothing sync?** Updating restarts the worker, which picks up your saved connection. You can also run `npx claude-mem restart`.

## New

- **Your 2026 year in review gets an invitation** (#7438 by @ajsai47). Until January 13, Claude Code and Codex sessions can show a small reminder with your own counts, at most four times and no more than once a day. The recap opens on your computer, and nothing is posted for you. To stop it for good, click × or run `npx claude-mem@latest 2026 --dismiss`. To never see it, set `CLAUDE_MEM_ANNOUNCEMENTS` to `off` in `~/.claude-mem/settings.json`.
- **Record Goose sessions** (#7457, #7461 and #7462 by @ajsai47). A Goose plugin saves your sessions, including tool calls that fail, and searches your memories. See the [Goose guide](https://docs.claude-mem.ai/goose-integration).
- **Connect more agents to your memories with CC Switch** (#7456 and #7461 by @ajsai47). One-click links add memory search to MCP-capable agents. They add search only; they don't record sessions. See the [CC Switch guide](https://docs.claude-mem.ai/cc-switch-integration).
- **The startup timeline and memory instructions are in Chinese for Chinese modes** (#7473 by @Boulea7).
- **Use your own embedding service for search by meaning** (#7500 by @DEAN-Cherry). It is off unless you set it up in a private file, works with OpenAI-compatible services, and can cost money there: it sends your saved memories and prompts from every project to the service you choose.
- **New examples:** Paperclip (#7483), TealTiger (#7495), Omnigent (#7496) and Amazon Bedrock AgentCore (#7517), and a recall check for Copilot in VS Code (#7482), all by @priy-anshugupta.

## Search

- **Searching a date uses your local calendar day** (#7481 by @xinxuxin, fixes #7480). In Los Angeles, a search for December 18 used to return the evening of December 17.
- **Transcript results show the part that matched** (#7515 by @JennyMa11), and the text is no longer cut in the middle of a character (#7458 by @HEOJUNFO).
- **File and folder searches find more of what's there:** paths that mix slashes and backslashes (#7472 by @kremnyi), repeated slashes (#7478 by @JennyMa11) and Windows paths recorded with different casing (#7513 by @JennyMa11).
- **Deep search finds punctuation and emoji** such as `->` or `&&` (#7509 by @rtmalikian, fixes #7508).
- **Transcript search keeps vowel marks** in languages that use them (#7503 by @kremnyi), and **the viewer's filters match accented text** however it was typed (#7504 by @kremnyi).
- **Text after a NUL character can be found** (#7475 by @kremnyi).

## The newest item really is the newest

Some older records store time in seconds and newer ones in milliseconds, which could put old items first. This is fixed in:
- the startup context's recent sessions (#7479 by @JennyMa11)
- My Work's latest activity (#7489 by @JennyMa11)
- the session list's titles (#7487 by @kremnyi)
- file history (#7484 by @Wrestle7)
- Drex exports (#7486 by @kremnyi)
- knowledge corpora (#7518 by @JennyMa11)

## Privacy

- **Secrets are removed from two more log entries:** tool inputs in the observer audit (#7467) and the observer reply preview (#7464), both by @DeryFerd.

## Windows

- **Claude-mem no longer mistakes unrelated processes for its own when it stops one** (#7497 by @thedotmack). Windows reuses process numbers, so it could try to stop a system process.
- **iMessage setup can run npm and npx** (#7488 by @yehonatanshalit).

## Fixes

- **OpenCode: My Work refreshes no longer pay for a title request** (#7460 by @nanami7777777).
- **The previous Claude reply still shows after you save a manual note** (#7510 by @JennyMa11).
- **Project rules match more file paths in your prompts:** paths followed by a line and column (#7474 by @kremnyi), paths between contractions like `don't` (#7505 by @kremnyi) and paths with `[id]` or `(group)` folders (#7498 by @JennyMa11).
- **My Work finds the project when a folder path has `&` or parentheses** (#7506 by @kremnyi).
- **Git remotes with an IPv6 address get the right project name** (#7507 by @kremnyi).
- **A memory that contains context tags no longer ends the saved block early** (#7463 by @DeryFerd), and **folder timelines keep titles that look like token counts** (#7476 by @kremnyi).
- **The timeline's days are in order** (#7469 by @Boulea7).
- **Prompt histories that start with a byte-order mark import** (#7490 by @kremnyi), and **compressed transcripts with skippable frames are read** (#7454 by @rtmalikian).
- **Retry dates without a time zone are read as UTC** (#7493 by @kremnyi).
- **Shortened text keeps whole characters and emoji** in code outlines (#7502), GBrain exports (#7477) and Hindsight exports (#7492) by @kremnyi, iMessage tapbacks (#7511 by @kstanghere) and integration errors (#7485 by @z1-0).
- **Notion exports count each concept once, whatever its casing** (#7494 by @kremnyi).
- **A malformed attachment ID is refused before any cloud request** (#7447 by @DeryFerd).
- **The UberLLM preset has its new name, MartLLM** (#7455 by @al-global-tech).

## Tests

- #7449, #7450 and #7451 by @DeryFerd; #7499 by @JennyMa11; #7491 and #7501 by @thedotmack.

Thanks to everyone who contributed: @ajsai47, @al-global-tech, @Boulea7, @DEAN-Cherry, @DeryFerd, @HEOJUNFO, @JennyMa11, @kremnyi, @kstanghere, @nanami7777777, @priy-anshugupta, @rtmalikian, @Wrestle7, @xinxuxin, @yehonatanshalit and @z1-0.

## [17.14.1] - 2026-12-18

## The new conversation archive works on databases from early claude-mem versions

17.14.0 had a bug for people whose database dates back to an early claude-mem version. Such a database still has an unused table with the same name as the new archive.

- **The conversation archive now works on those databases** (#7443 by @thedotmack). In 17.14.0 nothing was archived there, and the log repeated `Optional transcript archive write skipped`. Saved memories, summaries and search were not affected.
- **Cloud Sync can merge two records of the same session on those databases** (#7443). In 17.14.0 that merge failed with `no such column: session_db_id`.
- The old table is kept, renamed to `legacy_transcript_events`. New installs never had it.

If you skipped 17.14.0: it fixes memory for OpenRouter users on the default model. This release includes that too. See the [17.14.0 notes](https://github.com/thedotmack/claude-mem/releases/tag/v17.14.0).

## [17.14.0] - 2026-12-18

## Memory works again for OpenRouter users on the default model, plus a local conversation archive and 23 more fixes

- **Memory works again for OpenRouter users on the default model** (#7441, reported by @NotAFlightRisk in #7440). OpenRouter stopped serving `meta/muse-ember-1.1:free`, the default since 17.4.1, so from about December 16 requests on it failed and nothing was saved. The default is now `nvidia/nemotron-3.5-super-vl:free`, which is also free.
  - **What to do:** update. A saved copy of the old default is switched the first time claude-mem loads your settings. Can't update yet? Set `CLAUDE_MEM_OPENROUTER_MODEL` to `nvidia/nemotron-3.5-super-vl:free`.
  - A custom endpoint, a fallback list or any other model you chose is left alone.

## New

- **Claude-mem keeps a local archive of your conversations, on by default** (#7392 by @thedotmack). Each turn's messages, tool inputs and tool results are saved compressed on your computer, so a later question can use details the first summary left out. Archiving makes no model calls and syncs nothing. Turn it off with **Archive transcript events** in Settings, or set `CLAUDE_MEM_TRANSCRIPT_ARCHIVE_ENABLED` to `false`. It also stays off when **Keep conversation transcripts** is off.
- **Conversation signals can be filled in for older conversations** (#7393 and #7395 by @thedotmack). After a session ends, a local pass goes through your earlier conversations without calling a model. Running it through your provider is a separate command with a spending cap and a preview.
- **`npx claude-mem doctor` shows the package cache, and `prune --npx` clears old copies** (#7351 by @maxmad64bis). Preview with `--dry-run`.
- **Type `$2026` in Codex for your Year in Review** (#7362 by @ajsai47). The recap and its help now explain how to share it if you want to (#7364 by @thedotmack).
- **A Cheaper Inference preset for the OpenAI-compatible observer** (#7394 by @fab-keak).
- **Self-hosted server: audit rows record the request ID** (#7426 by @DeryFerd).

## Windows

- **Setup recovers from a broken Bun or uv** (#7379 by @thedotmack). A broken copy earlier on PATH no longer hides a working one, and install no longer needs uv.
- **Setup works when Bun came from npm** (#7372 by @thedotmack, refs #3604).
- **A stopped or restarted worker really ends** (#7408 by @GitBakko, fixes #7404). It could stay alive, using a whole core.

## Fixes

- **Slow context reads no longer pile up and use more and more CPU** (#7403 by @thedotmack and #7407 by @LuckVd, reported by @GitBakko in #7399).
- **Follow-up requests reach the live summary** (#7383 by @xinxuxin, fixes #7382). A second question sent while the observer was still working was summarized without its text.
- **Condensed fields keep only the requested text** (#7375 by @xixi-box, fixes #7373 reported by @omriariav), not the model's commentary.
- **The observer can skip a summary when there is nothing to say** (#7405 by @rezian33, fixes #7400 reported by @aryatafvizi).
- **The observer is told the right name for the working directory** (#7402 by @shu-chen-dot-ca, fixes #7401 reported by @aryatafvizi).
- **Fewer false "overconfident" flags** (#7415 by @LuckVd, fixes #7412 reported by @MarcoMue).
- **Skipped events are counted** (#7366 by @shuhuNB515), so you can see when capture missed something.
- **A failing endpoint stays paused between requests** (#7388 by @VIOLETee0), so fallback models on it aren't tried again right away.
- **Remote workers get the memory server's queued events right away** (#7439 by @AL-knows).
- **A worker address on your own machine uses local delivery** (#7434 by @maxmad64bis, fixes #7432).
- **Branch view shows kept branches whose changes already landed** (#7410 by @xinxuxin, fixes #7409).
- **Timeline and search put older records in the right order** (#7370 by @ZedingZhang, fixes #7369; #7385 by @HEOJUNFO).
- **Transcript search finds Chinese, Japanese and Korean words** (#7396 by @HEOJUNFO and #7406 by @liuyinchu).
- **One bad preference no longer fails a My Work refresh** (#7371 by @purwaren).
- **Pi: secrets are removed from tool results before they are saved** (#7389 by @DeryFerd).
- **OMP: saved memory goes before your latest message** (#7386 by @xixi-box, fixes #7384 reported by @baishaking), so the model doesn't take old next steps for the current task.
- **OpenCode 2.6: no more empty replies in summaries** (#7414 by @nanami7777777, fixes #7413 reported by @maxmad64bis).
- **DSH:** every field is shown (#7416 by @rezian33), the timeline's declared fields match what it returns (#7398 by @rezian33), and repeated ids are sent once (#7390 by @DeryFerd).
- **An unsupported Node version gets a clear message** (#7350 by @maxmad64bis) instead of a crash.
- **Setup warns when the image library can't load** (#7376 by @liuyinchu).

## Docs and tests

- The work-state tool states its 2,000-character limit (#7433 by @maxmad64bis, fixes #7418). The import page describes the duplicate rules the code uses (#7363 and #7367 by @thedotmack).
- Tests: #7377 and #7378 by @Lupin133; #7420, #7421, #7423, #7428 and #7430 by @DeryFerd; #7411 and #7417 by @thedotmack.

Thanks to everyone who contributed: @AL-knows, @ajsai47, @aryatafvizi, @baishaking, @DeryFerd, @fab-keak, @GitBakko, @HEOJUNFO, @liuyinchu, @LuckVd, @Lupin133, @MarcoMue, @maxmad64bis, @nanami7777777, @NotAFlightRisk, @omriariav, @purwaren, @rezian33, @shu-chen-dot-ca, @shuhuNB515, @VIOLETee0, @xinxuxin, @xixi-box and @ZedingZhang.

## [17.13.0] - 2026-12-16

## Choose which connected apps go into TeamBrain folders, plus 5 fixes

- **TeamBrain: choose which connected apps are part of the folders you share** (#7328 by @Screddyice). Joining a TeamBrain now opens a **TeamBrain sharing** page in the local viewer that lists your folders and the apps (MCP connections) on your account. You pick which of each the team gets. Every app starts left out: in a shared folder, claude-mem saves nothing a left-out app returns, not even to personal memory. The first time a new app is used in a shared folder, you get one line with a link to the page. `teambrain share` asks the same questions in the terminal and takes `--apps <a,b>|none`; `teambrain status` shows the choice and `teambrain leave` clears it. Members who already share see no change until they save the page or choose apps in the terminal.

## Fixes

- **Windows: `npx claude-mem start` and `hook` work when Bun came from npm** (#7352 by @Aashutosh-Mahajan, refs #3604). npm installs Bun as a `bun.cmd` shim, and Node refuses to start a `.cmd` file directly, so every command that launched Bun died with `spawn EINVAL`. Those launches now go through `cmd.exe` for `.cmd` shims. `bun.exe` and macOS/Linux are unchanged.
- **The search model download logs each file and keeps a verified file whose download never ends** (#7347 by @LuckVd, fixes #7343 reported by @chris-yyau). A file that arrived complete but never signalled its end is kept when it matches its pinned SHA-256, instead of failing on every retry. The worker logs one `Downloading search model file` line per file, so a stuck download shows in the log.

## Security and safety

- **Plain-http inference: only real private IP addresses count as private** (#7358 by @thedotmack, follows #7313 by @DeryFerd). The plain-http refusal added in 17.12.0 treated names that only start like a private range, such as `192.168.attacker.com` or `10.example.com`, as private, so an API key could still go over plain http to a public host. The 10/8, 172.16/12, 192.168/16, 169.254/16 and 100.64/10 ranges now match only dotted-quad IPv4 addresses. `.local`, single-label names like `ollama`, and the `.internal`, `.lan` and `.home.arpa` suffixes keep working, so LAN, Tailscale and Docker setups over http are unaffected. 17.11.0 allowed plain http to any host, so 17.12.0 was not a regression.
- **The file tools turn off when the workspace is your home directory** (#7307 by @DeryFerd). `smart_outline`, `smart_unfold` and `smart_search` already refused the filesystem root; with the workspace set to `~`, they could read `~/.ssh` and every other file you own. They now refuse it, including through a link to home. Search, timeline and work state are unaffected.
- **The file tools check missing files and dangling links before the workspace check** (#7308 by @DeryFerd). A path to a file that does not exist yet, under an in-workspace link that points outside, or a dangling link to an outside path, is now refused.

## Tests

All by @LeviReisJs, for the Windows test run:

- **The server-mode context test expects the home-shortened rules pointer** (#7357).
- **The Windsurf hook tests run the installed hooks in PowerShell on Windows** (#7356).
- **Four SQLite suites retry temp-directory removal on Windows** (#7359).

Thanks to everyone who contributed: @Screddyice, @Aashutosh-Mahajan, @LuckVd, @chris-yyau, @DeryFerd and @LeviReisJs.

## [17.12.0] - 2026-12-16

## Search by meaning starts again, plus 24 community fixes and features

- **Search by meaning works on Bun 1.3.x again** (#7348 by @LuckVd, fixes #7342 reported by @chris-yyau). Since v17.5.0 the search runtime shipped a lockfile that only Bun 1.4 can read. On Bun 1.3.x the runtime never installed, and search quietly stayed keyword-only. The lockfile now ships in the format every supported Bun reads. If your Bun is still too old for a future lockfile, the installer now says `Run bun upgrade, then retry` instead of a bare exit code.
- **The search model download no longer hangs after the last byte** (#7345 by @xixi-box, fixes #7343 reported by @chris-yyau). A download could receive every byte and still never finish, so the embedding host was restarted every 5 minutes and nothing was ever indexed. A download that goes 120 seconds without progress now fails and is retried, instead of hanging.

## New

- **Drex can pick the memories added to each prompt** (#7327 by @chichengmessi). Opt in with `CLAUDE_MEM_SEMANTIC_INJECT_RETRIEVAL=drex`. Drex scores your session summaries, keeps the 5 most likely sessions, and picks from their observations together with search's top 20. Any Drex failure falls back to the normal search result.
- **The worker feeds page past 10,000 rows** (#7315 by @DeryFerd). The observations, summaries and prompts feeds take a `?cursor=` and return the next cursor, so a paging loop reaches every row.

## Fixes

- **Summaries stop coming back as observations at high reasoning effort** (#7325 by @LuckVd, fixes #7321 reported by @Gekkeloetje). On the OpenAI-compatible and OpenRouter providers, summary turns now cap reasoning effort at low. In replays this raised summaries from 17% to 80% and used about half the output tokens.
- **Dropped live observer events are now logged as a warning** (#7323 by @LuckVd, fixes #7320 reported by @Gekkeloetje). When the live buffer is full, you see which limit filled, at most once a minute per limit.
- **Chinese, Japanese and Korean keyword search matches the same way on the worker and the server** (#7334 by @liaopinghua).
- **Emoji no longer break search and timeline results** (#7329 by @HEOJUNFO). A long prompt cut in the middle of an emoji returned half a character, which the API refused.
- **Concept keywords used as a type are filed as discoveries** (#7319 by @elephino), so those notes load at session start again.
- **MCP tools on the server runtime only advertise arguments the server accepts** (#7336 by @mbkkong).
- **iMessage notices new messages right away on macOS** (#7330 by @Screddyice).
- **Windows: the Codex model check finds its model list under `USERPROFILE`** (#7298 by @armanberkcan), so a model your login does not offer is caught before `codex exec` refuses it.
- **Windows: a drive root written as `C:/` gets the same project name as `C:\`** (#6687 by @adityajai119).
- **Corpus agent calls respect `CLAUDE_MEM_MAX_CONCURRENT_AGENTS`** (#7312 by @DeryFerd). Extra calls get a clear 429 that names the setting.

## Security and safety

All by @DeryFerd:

- **Plain-http inference endpoints on public hosts are refused** (#7313). Local, LAN, Tailscale and Docker hosts keep working over http.
- **The credentials `.env` is written atomically with owner-only permissions** (#7305).
- **Server: rate limits and quotas fail closed when their storage is down** (#7303), so an outage cannot turn into uncapped spend.
- **Server: API keys with no scopes no longer pass routes with an empty scope list** (#7310).
- **Server: sign-in sessions are signed with a persistent secret** (#7309) instead of a public default.
- **The settings secret mask is derived from the settings schema** (#7316), so a new secret cannot be left out of it.
- **Sync conflict-repair and TeamBrain replies have size caps** (#7302, #7306).
- **CI workflows run with read-only tokens and a hash-pinned Bun installer** (#7318).

## Docs

- **Platform integration docs use the `haiku` alias** (#7317 by @DeryFerd).
- **Contributor docs for the changelog and the community sweep are corrected** (#7340, #7341 by @MicroMilo, fixing #7337, #7338 and #7339).

Thanks to everyone who contributed: @LuckVd, @xixi-box, @chris-yyau, @Gekkeloetje, @DeryFerd, @chichengmessi, @liaopinghua, @HEOJUNFO, @elephino, @mbkkong, @Screddyice, @armanberkcan, @adityajai119 and @MicroMilo.

## [17.11.0] - 2026-12-15

## Two fixes for workers that would not start, plus 19 community fixes

- **Windows: the worker starts again after an upgrade** (#7277 by @xixi-box, fixes #7276). After a worker stopped, `netstat` could keep listing the dead worker as the owner of port 37777. The launcher then reported the port as still in use, repeated the "Reclaiming a legacy Chroma listener" warnings on every try, and never started a worker. A port held only by a dead process now counts as free.
  - **Same issue, second path** (#7284 by @LuckVd): the wedged-worker reclaim gets the same rule, and orphaned Chroma process trees are now swept on Windows too.
- **Codex provider: the default `codex` is found under a minimal PATH** (#7288 by @LuckVd, fixes #7281). On macOS and Linux, a worker started from a GUI app or `launchd` often has a PATH without `~/.local/bin` or `/opt/homebrew/bin`, so launching `codex` failed with `ENOENT` even though it was installed. When PATH has no `codex`, the worker now checks the usual install locations. `doctor` checks the same places.

## Also in this release

- **OpenCode: subagents can skip memory** (#7294 by @maxmad64bis). New opt-in setting `CLAUDE_MEM_SKIP_SUBAGENT_CONTEXT` (off by default) keeps startup memory and recall out of spawned subagent sessions. OpenCode now also honors `CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS`.
- **OpenCode: recall attaches to the user turn** (#7292 by @maxmad64bis), so the system prompt stays the same between prompts and the model's prompt cache keeps working.
- **`/2026` recap plays on its own** (#7251 by @ajsai47). An 18-second private recap autoplays and ends on your card, with one-click sharing and an optional Cloud Sync link.
- **Semantic recall respects `<private>` and source scope** (#7264 by @LI-VIOLIENT). `<private>` text is stripped before recall searches, `save_memory` records which host saved a note, and disabling the plugin in one host no longer disables it in others.
- **Codex: summaries from nested rollouts, wider read recall, safer PostCompact** (#7263 by @LI-VIOLIENT). Also better Codex Desktop detection in `doctor`.
- **Antigravity: correct turn boundaries and packaging** (#7262 by @LI-VIOLIENT).
- **Search stops on time** (#7289 by @wzxsdf). The search deadline now covers index warm-up and scoring, and falls back to keyword matches when it runs out.
- **`npm run worker:tail` follows the log past UTC midnight** (#7290 by @wzxsdf).
- **Sessions no longer stay "active" forever** (#7271 by @VIOLETee0). Sessions that end without a generator, or that a worker shutdown drops, are now finalized.
- **`GET /api/stats` no longer returns the database file path** (#7269 by @DeryFerd), which exposed your username and home folder layout.
- **A Claude Code hook payload with no session id is skipped with a clear log line** (#7270 by @DeryFerd) instead of failing with a 400 from the worker.
- **Backfilled telemetry counts read tokens correctly** (#7274 by @FazeelUsmani). It used a column live capture never fills, so it counted zero.
- **`npx claude-mem` ingest finds notes in a named Claude Code project folder** (#7287 by @xinxuxin, fixes #7286).
- **Project mode files: stop folders reached through a link are respected** (#7279 by @shuhuNB515), which matters on macOS where `$TMPDIR` is a link.
- **GBrain import cuts long fields on whole characters** (#7278 by @shuhuNB515), so an emoji at the cut no longer makes the provider reject the request.
- **Memory instructions are scoped to the runtime and shorter** (#7293 by @maxmad64bis).
- **New test: the real Claude CLI starts the observer with no tools** (#7280 by @dinesh1301).
- **Provider guide: UberLLM is now MartLLM** (#7291 by @nhocqn).

Thanks to everyone who contributed: @xixi-box, @LuckVd, @maxmad64bis, @ajsai47, @LI-VIOLIENT, @wzxsdf, @VIOLETee0, @DeryFerd, @FazeelUsmani, @xinxuxin, @shuhuNB515, @dinesh1301 and @nhocqn.

## [17.10.0] - 2026-12-15

## Search your GBrain with mem-search

- **New `gbrain` mode and `claude-mem gbrain import`** (#7273). The command reads the pages in your [GBrain](https://github.com/garrytan/gbrain) brain and sends each new or changed page to the local worker as one observation. The observer reads them in the new `gbrain` mode, which records people, companies, projects, meetings, decisions, ideas and facts and cites each page's slug. The notes land in a `gbrain` project, so mem-search finds them next to your coding memory.
  - **Preview first:** without `--apply` it only counts new, changed and unchanged pages and sends nothing. `--apply` sends at most 50 pages unless you pass `--limit N` or `--all`, because each page is one observer call.
  - **Only what changed:** a state file per destination project remembers each page's revision, so a rerun sends only new or changed pages. Overlapping runs keep each other's progress.
  - **No loop with GBrain export:** pages that claude-mem's own export wrote to GBrain are never read back.
  - **Filters:** `--project`, `--type` and `--slug-prefix`. Pages are sent in sessions of 20 with no summary calls, and the import waits while the worker's queue is busy.
  - **Private details stay out:** the mode tells the observer never to record anyone's health, family matters, money troubles or home address.
- **Known limit:** if your AI provider is out of quota or signed out while an import runs, the worker can drop pages it already accepted, and the import still counts them as done. Delete that project's state file under `~/.claude-mem/gbrain-import/` to send them again.

## [17.9.0] - 2026-12-15

## Group chats get their own mode

- **iMessage group chats are recorded in a new `group-chat` mode** (#7248). The iMessage observer used to take notes on a group chat in the coding mode, looking for bug fixes and features. It now records what matters in a conversation: decisions, commitments, requests, plans, ideas, updates and shared links.
  - **Private details stay out:** the mode tells the observer never to record anyone's health, family matters, relationships, money troubles, where someone lives, or anything said in confidence.
  - **A project mode still wins:** a mode set in the project's `.claude-mem.json` is used instead.
  - **Startup context and a restarted observer keep the chat notes,** so iMessage sessions see their own decisions and commitments.
- **Context filters only narrow the modes they are written for** (#7248). A type or concept filter written for coding notes, such as `bugfix,decision,discovery`, no longer hides group-chat notes when both kinds are shown together.
- **A failed session-mode save is tried again** (#7260). If the worker couldn't save which sessions run in a project or GStack mode, the next mode set saves it again instead of waiting for the next real change.

## [17.8.0] - 2026-12-15

## A mode for each project, and GStack mode

- **Each project can record in its own mode** (#7247, brings back #1468 and closes #2037). Put a `.claude-mem.json` file in a repo, such as `{"mode": "code--chill"}`, and sessions in that repo are observed in that mode. Two projects with different modes can run at the same time.
  - **Pick one with `/set-mode`:** it lists the installed modes and writes the file for you. `install-mode.mjs --project <dir>` installs a mode for one project only.
  - **Falls back safely:** a missing or broken file means the project uses your global mode, the same as before.
  - **Startup context follows the project's mode,** including when the worker runs on another computer.
- **GStack sessions are recorded as GStack work.** When a session runs the GStack preamble, claude-mem switches that session to the new `code--gstack` mode, which keeps code notes and adds GStack's strategy notes. It never overrides a mode the project picked.
  - **New bundled modes:** `code--gstack`, `gstack` and `gstack--chill`.
- **A worker restart keeps each session's mode** (#7258). The worker saves which sessions run in a project mode or GStack mode, so a session keeps its mode after a restart.
- **New endpoint:** `GET /api/modes` lists the installed modes and where each came from.
- **Known limits:** the viewer's mode chips and the status line still show the global mode.

## [17.7.0] - 2026-12-15

## Memory that follows your git branch

- **Each checkout now sees only its own branch's memories** (#7249, brings back #1246 and #2038). When you work on two branches of the same repo, what claude-mem learned on one no longer shows up in startup context or search on the other until it is merged.
  - **What gets left out:** only memories learned on commits that sit on another live local branch and are not in your current branch's history. Merged work, work on deleted branches, and anything learned outside git stay visible everywhere.
  - **Shows everything when it can't tell:** detached HEAD, a shallow clone, an unreadable checkout, or a git error or timeout all fall back to showing every memory.
  - **Covers startup context, search, timelines and observation search.** The viewer still lists every branch's memories, and each row now shows the branch it was learned on, including rows that arrive live.
  - **Older memories stay visible.** Only memories saved from this version on carry a branch, so nothing you already have disappears.
  - **It's on by default.** To turn it off, switch off **Branch-scoped memory** under **Settings → What the next session receives**, or set `CLAUDE_MEM_BRANCH_SCOPED_MEMORY=false`.

## [17.6.0] - 2026-12-14

## See the conversation behind a memory

- **Search can show the words that led to a memory** (#7250, brings back #1661 and closes #2025). claude-mem now keeps each turn's user and assistant words on your machine, in its own database. When a memory isn't enough, ask for the conversation behind it with the new `get_transcript_segment` tool, or with `POST /api/transcript/segment` on the worker.
  - **Full or focused:** ask for the whole turn, or only the parts that match what you're looking for. Separate passages are marked with `[…]` so they never read as one quote.
  - **Stays on your machine:** the words are kept only locally. Private turns and excluded projects are never kept, and deleting a session, prompt or summary deletes its words too.
  - **It's on by default.** To stop keeping the words, turn off **Keep conversation transcripts** under **Settings → Budget and capture filters**, or set `CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED=false`.
  - **Long turns are capped** at 200,000 characters per speaker per turn.

## TITANS: notes about the conversation itself

- **claude-mem notices moments in the conversation, not just in the code** (#7250). After each turn, one small extra observer call looks for corrections, promises, frustration, insights, links to earlier moments, strong feelings, and claims stated without support. What it finds is saved as memories you can search and filter like any other.
  - **It costs one extra observer call per turn** on the model you use for summaries, and it never retries a failed call. At most two run at once, and a turn is never checked twice.
  - **It's on by default.** To turn it off, turn off **Conversation signals** under **Settings → Budget and capture filters**, or set `CLAUDE_MEM_CONVERSATION_OBSERVER_ENABLED=false`.

## Other changes

- **Choose which agent refreshes My Work** (#7245). Settings now shows the My Work refresh agent, so you can use Codex without Claude Code. If one agent can't run, the other may be used and count against its quota.
- **Windsurf events with no session id are skipped** (#7246, thanks @DeryFerd). Before, they failed later at the worker with a log line nobody could act on.

## [17.5.0] - 2026-12-14

## Critical fix

- **claude-mem starts again on macOS 12** (#7219, thanks @xinxuxin; reported by @yo2dw1 in [discussion #7125](https://github.com/thedotmack/claude-mem/discussions/7125)). From v17.2.2 to v17.4.1, one database update used SQL that the SQLite built into macOS 12 (3.37) doesn't understand. Setup ended with an HTTP 503 and the worker logged `near ">>": syntax error`.
  - **Who is affected:** Macs on macOS 12 Monterey. Newer macOS versions, Windows and Linux were not affected.
  - **What to do:** run `npx claude-mem@latest install`. The update that failed runs again by itself.

## Search by meaning, in any language

- **Search finds memories by what they mean, without Python, uv or Chroma** (#6828, thanks @ojungo69). A question in Chinese or Japanese can find a note written in English. The old search ran a separate Python program next to the worker. The new one uses a small multilingual model on your machine and keeps its index in claude-mem's own database.
  - **The first search starts it.** claude-mem then downloads about 200 MB (the model and what runs it) and indexes your saved memories in the background, newest first. After that, search works without a network. Your memories are not sent anywhere for this.
  - **A large history can take hours to index.** Until it finishes, search uses keywords plus whatever is indexed so far, and says so. Progress is in **Settings → Search → Search by meaning**.
  - **It uses memory only while it works.** The model runs in its own process, which exits after five minutes without use.
  - **To stay on keyword search,** turn off **Search by meaning** in the same place. If you had turned Chroma off, it stays off.
  - **If you used a remote Chroma server:** that is no longer supported. You move to keyword search and see a warning. Set `CLAUDE_MEM_SEARCH_BY_MEANING=true` to use the new local index.
  - **If you had set `CLAUDE_MEM_SEARCH_MAX_DISTANCE`:** it is reset once, with a warning, because the new index measures distance differently.
  - **The old index stays on disk** until you remove it with `npx claude-mem cleanup --chroma`. `npx claude-mem doctor` shows its size. If you go back to an older version without removing it, text you edited in the meantime stays out of date in the old index.
  - Anonymous telemetry, if you have it on, now reports whether the local index answered a search instead of whether Chroma did. It never includes your search text.

## Also new

- **OMP (Oh My Pi) can search your memory.** `npx claude-mem install --ide omp` now adds the claude-mem search tools as well as capture. `/clear` fetches fresh memory, and memory lookups are no longer saved as new work (#7182, thanks @ojungo69).
- **TeamBrain briefs for one team.** An app on your computer can ask the worker for one team's brief. The worker first checks that both are using the same account. This does nothing until cmem.ai supports it (#7166, thanks @ajsai47).

## Fixes

**Search and reading code**
- Memories imported with older timestamps in seconds now sort and filter by their real date (#7168, thanks @Afloat16).
- `smart_unfold` no longer includes a line starting with `@` that belongs to other code, such as `@@mutex = Mutex.new` in Ruby or `@media` in CSS (#7180, thanks @xinxuxin).

**Saving memories**
- With a reasoning effort set on an OpenAI-compatible endpoint, thinking gets its own token budget and no longer uses up the answer's. Short rewrites skip it (#7172, thanks @LI-VIOLIENT).
- On Antigravity CLI 1.5, claude-mem sees what each tool returned, including failed shell commands, and records the model (#7171, thanks @LI-VIOLIENT).
- When an import rejects a session, its prompts are no longer saved without one or attached to a different session (#7183, thanks @shuhuNB515).
- A malformed `Retry-After` no longer causes an immediate retry (#7165), and media uploads follow a `Retry-After` date or a wait longer than a day, up to 24 hours (#7164). Thanks @sarankumar1325 for both.
- Retries to Hindsight no longer start the same job twice when the answer gets lost (#7169, thanks @Afloat16).
- The terminal preview no longer cuts an emoji in half (#7175, thanks @DeryFerd).

**Sync, My Work and the viewer**
- Two renames of the same session made while offline now reach your other devices in the right order (#7207).
- Saves to the shared work files made by another tool are far less likely to be overwritten, and My Work notices them sooner (#7193, #7194, #7195).
- The viewer's status and log pages, and `worker:logs --follow`, update when something changes instead of checking on a timer (#7196, #7199, #7209).

## For contributors

- The worker's large packages are built into their own file, so a worker change is a small diff (#7185, thanks @ojungo69).
- `npm run build-and-sync` installs with `--ignore-scripts`, like every other install path (#7173, thanks @DeryFerd).
- The error-handling detector reports empty catch blocks again, and its command matches what it prints (#7235). The community sweep checks the right changelog (#7232). Thanks @nanami7777777 for both fixes and @MicroMilo for both reports (#7228, #7230).
- A test that changed settings for the files after it now cleans up (#7178, thanks @shuhuNB515), and a flaky My Work test is fixed (#7191).
- @wzxsdf also made filtered Chroma searches faster (#7176). The new search replaces that code, so the change is not in this version. Thank you for the work and the measurements.

Thanks to every contributor in this release: @xinxuxin, @ojungo69, @ajsai47, @Afloat16, @LI-VIOLIENT, @shuhuNB515, @sarankumar1325, @DeryFerd, @nanami7777777 and @wzxsdf, and to @yo2dw1 and @MicroMilo for the reports.

## [17.4.1] - 2026-12-13

## Critical fixes

- **Memory works again for OpenRouter users on the default model** (#7184, thanks @LuckVd, co-authored by @xixi-box; reported by @xinxuxin in #7179). OpenRouter stopped serving `cohere/north-mini-code:free`, the model claude-mem used there by default. Every request failed with a 404, so nothing new was saved. The default is now `meta/muse-ember-1.1:free`, which is free and served by two providers.
  - **Who is affected:** people who chose OpenRouter with their own key and kept the default model. If you picked another model, nothing changes for you. The cmem.ai gateway and custom endpoints are not touched.
  - **What to do:** update. A saved copy of the old default is switched to the new one the first time claude-mem loads your settings. Can't update yet? Set `CLAUDE_MEM_OPENROUTER_MODEL` to `meta/muse-ember-1.1:free`.
  - Work from while the model was down is not processed later.
- **An interrupted dependency install is tried again** (#7190, thanks @ajsai47). After a plugin update, claude-mem installs its missing packages when a session starts. If that install failed or was cut off, it was never tried again for that version, and memory stayed off until you ran the installer again. It now tries again, at most once every five minutes. Two sessions no longer install at the same time, and a package that is only partly installed counts as missing.
- **A stuck `git` no longer freezes the worker, and a frozen worker can be recovered when its PID file is gone** (#7187, thanks @ajsai47).
  - Looking up a project's name asks `git`, and that had no time limit. It now stops after 5 seconds and uses the folder name for the next 30 seconds.
  - A running worker puts its PID file back if something deletes it. If the worker is frozen and the file is missing, claude-mem can now prove the process is its own before replacing it. If it can't prove that, it leaves the process alone and tells you to run `npx claude-mem doctor`.
  - This recovery needs a worker started by 17.4.1 or later. A worker from an older version that is already stuck still has to be stopped by hand.
  - Anonymous telemetry, if you have it on, now includes which of six fixed reasons stopped the worker from being reached. It never includes a port, command, process ID or error message.

## Also in this release

- My Work catches up by itself after a missed update, a failed background sync or a busy database, instead of waiting for the next periodic check (#7163, #7170, #7177, #7186). It also notices sooner when an older tool changes the shared work files (#7188).
- My Work on cmem.ai keeps saying it is catching up while a board is still being rebuilt, instead of showing an unknown status (#7189).
- When the checkout step of browser setup fails, anonymous setup telemetry now records which of eight fixed reasons caused it, such as an expired code or cmem.ai not answering. The message on screen is never sent, consent works as before, and the setup page looks the same (#7192).
- Searching tool history finds rarer Japanese Hiragana and Katakana characters (#7162, thanks @mertkayacs).
- `claude-mem backup run` shows `1.0 GiB` instead of `1024.0 MiB` for a backup just under 1 GiB (#7161, thanks @mertkayacs).

Thanks to every contributor in this release: @LuckVd, @xixi-box, @ajsai47 and @mertkayacs, and to @xinxuxin for the report.

## [17.4.0] - 2026-12-12

### Added

- Codex guided capture check, terminal launcher, and startup recall improvements (#7108).
- My Work: show local conversation and folder evidence on rule quotes, and let owners choose which similar rules to merge (#7128, #7130).
- Opt-in context note after compaction describing what the thread was asked to do (#7147).
- Opt-in project/file-scoped saved rules for agents; Pi and OMP refresh matching rules as files change (#7131, #7132).
- Opt-in preview of large Bash results that retains visible failures (#7148).

### Fixed

- Keep suggested preferences tied to owner evidence and scope (#7129).
- Work View shows build-story reviews in consistent order (#7158).
- Hosted Work View uses coherent publication cursors to show actual catch-up lag without requiring a device-download lane (#7159). Local replica checks and freshness expiry remain unchanged. This is a presentation correction, not a projection performance fix.
- Search recognizes Hangul jamo and extended Myanmar tool evidence (#7151).
- Codex discards live observer inputs when ChatGPT login is missing (#7155).
- Share the live paid-send budget across Claude SDK exits and fallback (#7153).
- Worker and CLI imports reject children of failed sessions (#7157).

## [17.3.8] - 2026-12-12

## Critical fixes

- **Security: opening a project in Codex can no longer run a server file that came with the project** (#7137, thanks @DeryFerd; #7149). claude-mem's search server is started by a small launcher. Codex does not tell that launcher where claude-mem is installed, so it looked in the open project's folder before the installed copy. A project containing a file with the right name could have its own code run when Codex started. The launcher now only uses installed copies, and stops with `claude-mem: mcp server not found` if there are none.
  - **Who is affected:** people who use claude-mem with Codex, on any version up to and including 17.3.7. Claude Code tells the launcher where the plugin is installed, so it was not affected in normal use.
  - **What to do:** run `npx claude-mem@latest install --ide codex-cli`, then restart Codex. Until you have updated, don't open projects you don't trust in Codex.
  - **What changes for contributors:** running Codex inside a claude-mem checkout now uses the installed server, not the checkout's.
- **My Work reads reuse one background thread instead of starting a new one each time** (#7140, thanks @xixi-box, co-authored by @LuckVd). Memory from each finished thread stayed in the worker. On macOS with Bun 1.3.14, 200 reads grew the worker process from 48 to 259 MB before this change; it now stays flat at about 50 MB. Each waiting read also gets its own deadline.
  - **Windows is not measured yet.** The memory growth reported on Windows in #7121 (@nandonakis, with figures from @maxmlnfschr) and #7143 (@raka08) may have other causes, so both issues stay open. Numbers from 17.3.8 on Windows are very welcome there.

## Also in this release

### New

- `npx claude-mem connection <harness>` shows what the latest session in this project really saved: the prompt, the tool event and the note. Made for Codex, Cursor, Devin, OpenCode, Hermes and Grok Build. Grok Bot is accepted too, but live capture there is not confirmed yet. New status checks: `grok bot-status`, `hermes status` and `devin connect --status <build-id>` (#7104, thanks @ajsai47).
- Cursor chats get the project timeline exactly once, at the start of the chat, with no setup (#7104, thanks @ajsai47).
- Local tools can search a team's shared TeamBrain memories through the worker and open one by its ID (#7119, thanks @ajsai47).

### Fixes

- Pi's memory tools wait long enough for the worker's keyword fallback on large databases, instead of failing after 5 seconds (#7122, thanks @jimweller).
- A prompt, tool event or summary is sent once when the worker's reply is lost, instead of being sent again by older Bun versions. Covers Pi, OMP, OpenCode and DSH (#7127, thanks @LI-VIOLIENT).
- Turning off automatic refresh in My Work takes effect even while a check is already running (#7145, thanks @liuyinchu).
- Duplicate detection orders old records stored in seconds by their real time, so a repeated memory is counted on the right original (#7126, thanks @shuhuNB515).
- The star count in the viewer reads `1.0M` instead of `1000.0k` just below a million (#7124, thanks @sarankumar1325).
- The OpenClaw installer script in this repository writes `gemini-flash-latest`, the Gemini model the worker accepts, instead of a retired one that made the worker log a warning and fall back (#7118, thanks @NotAFlightRisk). The copy served from install.cmem.ai is updated separately and does not have this change yet.

### Hardening

- One compressed session-log frame can no longer expand without limit in memory. A frame past the limit is skipped, and the ones after it are still read (#7136, thanks @DeryFerd).
- Cloud sync reads replies from the server under a size limit and asks for smaller pages when one is too big (#7139, thanks @DeryFerd).
- The viewer never adds the local API token to a link that points to another site. No existing link did; this closes the gap (#7138, thanks @DeryFerd).

### Docs and licensing

- The request-progress script ships with Zod's MIT licence notice (#7134, thanks @LuckVd; reported by @lesgyn in #7133).
- The cloud sync docs explain what happens to existing history when you connect two computers (#7123).

Thanks to every contributor in this release: @DeryFerd, @xixi-box, @LuckVd, @ajsai47, @jimweller, @LI-VIOLIENT, @liuyinchu, @shuhuNB515, @sarankumar1325 and @NotAFlightRisk, and to @nandonakis, @maxmlnfschr, @raka08 and @lesgyn for the reports.

## [17.3.7] - 2026-12-11

## Critical fix

- **My Work refresh no longer hangs forever when gemini-cli is installed with an expired Google sign-in** (#7112, thanks @ryrenz; #7117, thanks @LuckVd, co-authored by qac; reported by @voxxit in #7111). The refresh checked every installed agent before it started, including Gemini, even when it was only allowed to run on Claude Code. With an expired Google sign-in, gemini-cli 0.60.0 stopped at its `[Y/n]` re-authentication prompt and never exited, so the refresh stayed `running` and each worker restart left another stuck `gemini` process behind. Now:
  - A refresh checks only the agents it may use, so a refresh pinned to Claude Code (`CLAUDE_MEM_PROVIDER=claude` or `CLAUDE_MEM_WORK_VIEW_AGENT=claude-code`) never starts gemini-cli.
  - The Gemini account check runs with `NO_BROWSER=true`, so an expired sign-in makes gemini-cli exit with an authentication error instead of waiting at the prompt. The check reports "Gemini is installed, but its Google sign-in has expired; run `gemini` in a terminal to sign in again", never opens a browser login, and logs when it starts and how it ended.

## Also in this release

### Fixes

- The timeline and `CLAUDE.md` folder headings keep `facts` and `files` values that were stored as a plain string (a single file path or a CJK fact) instead of dropping them, so such an observation is no longer filed under `General` (#7080, thanks @rtmalikian, who also reported it in #7079).
- The project merge-map lookup keeps only distinct names before its `UNION`, so it no longer sorts every merged row of the database. This finishes the SQLite temp-file fix from 17.3.6 (#7092, thanks @LuckVd, co-authored by qac; reported by @chris-yyau in #7090).
- The worker's MCP loopback self-check now closes the MCP server process it started when the check times out, instead of leaving it running for the life of the worker (#7114, thanks @DeryFerd).
- On fish, the installer now writes the `~/.local/bin` PATH line as one quoted word, so a home folder with a space or a `$` or `(` in its name is added to PATH correctly and nothing in the name runs at shell start (#7113, thanks @DeryFerd).

### Security and tests

- Every GitHub Actions step in the CI, Windows and release-bundle workflows is pinned to a commit instead of a movable tag, and a test keeps new steps pinned (#7116, thanks @DeryFerd).
- One test suite pins the worker's guard rules: the local API token policy, Host and origin checks, the listing offset cap and `<private>` tag stripping (#7115, thanks @DeryFerd).

Thanks to every contributor in this release: @ryrenz, @LuckVd, qac, @rtmalikian and @DeryFerd, and to @voxxit and @chris-yyau for the reports.

## [17.3.6] - 2026-12-11

## Critical fixes

- **Observer capture no longer fails with "Not logged in" before each OAuth refresh when `CLAUDE_MEM_OBSERVER_CLAUDE_CONFIG_DIR` is set** (#7099, thanks @xixi-box, co-authored by @LuckVd and qac; reported by @victor-ferreira-fai-ufscar in #7098). With that setting, the observer and Work View run with a transcript-only Claude config folder that holds no login. In the 15 minutes before the stored OAuth login expired, claude-mem stopped passing the login to the observer and left the refresh to the Claude CLI, which could not reach the login from that folder. Every observation and summary in that window failed with `Not logged in` until an interactive Claude Code session refreshed the login. Now claude-mem only leaves the refresh to the CLI when the CLI can actually reach the stored login; otherwise it keeps passing the still-valid login. Default and explicit credential profiles behave as before.
- **The worker no longer writes hundreds of GB a day of SQLite temp files on large databases** (#7091, thanks @shu-chen-dot-ca; reported by @chris-yyau in #7090). The lookup that finds every spelling of a project's name sorted every observation, summary and session row of the project on each call, which spilled to `etilqs_*` temp files once a project was large (the report measured about 230 GB a day; a reproduction measured about 31 MB per observation batch). Each part of that lookup now keeps only distinct names before sorting, so it sorts a few rows. Results are unchanged.

## Also in this release

### Fixes

- SessionStart context and the Grok Bot newest-memory feed now pick the newest memories correctly on databases that store some dates in seconds and others in milliseconds. Before, a newer memory stored in seconds could be dropped in favour of an older one stored in milliseconds. Stored records are unchanged (#7085, thanks @Afloat16).
- A slow Chroma search no longer restarts chroma-mcp when the delay is only other reads queued ahead of it; it restarts only when chroma-mcp has answered nothing since the read was sent. The time a search waits on Chroma before falling back to keyword search is now the `CLAUDE_MEM_CHROMA_SEARCH_BUDGET_MS` setting (default 20000, from 5000 to 25000 milliseconds) (#7083, thanks @joeblackwaslike).
- Telegram: a flood-control refusal (HTTP 429 with a retry delay) is retried up to twice within the original 15-second send deadline, so a short refusal no longer drops an observation alert or a session wrap-up. Network errors and other failures are still never repeated (#7089, thanks @Afloat16).
- Hindsight: a temporary failure while creating a missing bank now uses the observation's normal retry budget instead of dropping the observation (#7088, thanks @Afloat16).
- Titles and other fields that some local observer models wrap in their own label (`[**title**: X]` or `**title**: X`) are now unwrapped when parsed, and older stored titles are shown without the label in injected context and the viewer (#7075, thanks @maxmad64bis).
- Sizes now use binary unit names and step up instead of showing `1024`: `claude-mem backup` (#7101), captured-file cards in My Work (#7102), and the `claude-mem memory --dry-run` report, which now goes up to MiB and GiB (#7103) (thanks @shuhuNB515).

### Features

- `claude-mem doctor` shows a `Chroma index lag` warning row when rows are still waiting to be added to the Chroma index, naming how many rows are behind, across how many projects, and which project lags most (#7078, thanks @maxmad64bis).

### Tests

- Context timeout route cache fixtures are isolated (#7087, thanks @Afloat16), and the Windows Cowork port parity test uses a folder whose hash moves the port (#7105, thanks @shuhuNB515).

Thanks to every contributor in this release: @xixi-box, @LuckVd, qac, @shu-chen-dot-ca, @Afloat16, @joeblackwaslike, @maxmad64bis and @shuhuNB515, and to @victor-ferreira-fai-ufscar and @chris-yyau for the reports.

## [17.3.5] - 2026-12-11

## Critical fix

- **Windows: a launcher that was already in place before Smart App Control blocked it now switches the hooks to Node too** (#7068, thanks @LuckVd; reported by @sahajanandp9-code in #7060 and @naveaalfredo-cell in #5451). This finishes the Smart App Control fix from 17.3.4 (#7063). In 17.3.4, if `claude-mem.exe` had been placed before Smart App Control (or a WDAC / App Control policy) started refusing it, claude-mem treated the blocked file as someone else's program and left it alone. Every hook kept running into the block, and Windows Security kept showing a notice for each one (#5451 counted 152 in one hour). Now session start recognises the blocked file as ours (it carries the claude-mem launcher bundle), removes it, switches the installed Claude Code hooks to run the same launcher through Node (which is signed), and asks you to restart Claude Code. **Restart Claude Code once** when it asks. After that, hooks run through Node and `npx claude-mem doctor` shows the Hook launcher row as `ok`. You can keep Smart App Control on.
  - A blocked file that does not carry the claude-mem launcher bundle is still left alone.
  - Expired and revoked image certificates (`0xC0000605`, `0xC0000606`) now count as a block too, alongside `0xC0000428`.
  - If you set `CLAUDE_MEM_LAUNCHER` to `node` as a workaround on 17.3.4, you can leave it set; hooks keep running through Node.
  - **Not yet tested on a real machine with Smart App Control enforcing.** The tests simulate the block, including on the Windows CI runner. If you are on Windows 11 with Smart App Control, please tell us on #7060 whether the switch to Node works after updating. See [Windows Smart App Control](https://docs.claude-mem.ai/troubleshooting#windows-smart-app-control-blocks-the-launcher).

## Also in this release

### Fixes

- With `CLAUDE_MEM_REDACT_ENABLED=true`, notes saved through `save_memory` and the Markdown note bridge are now redacted before they are stored, so cloud sync, Chroma, Notion and the other exports only see the cleaned copy. A note too large to scan is refused instead of stored unscanned. With redaction off (the default), notes are stored exactly as before (#7072, thanks @maxmad64bis).
- OpenCode's native memory search now waits as long as the MCP search tool does, so a slow search falls back to keyword results instead of wrongly saying the worker is offline (#7070, thanks @ajsai47).
- After a restart, the Chroma backfill now starts with the projects that have the least left to index and keeps three projects going at once, so small projects become searchable by meaning without waiting behind the biggest one. The startup log lists each project's remaining count (#7071, thanks @maxmad64bis).
- Shared Work state now updates as soon as a prompt, observation, summary or work-state change is saved, or a synced change arrives, even with no Work view open. The periodic sweep stays as a backup (#7069).

### Features

- OpenCode: claude-mem's MCP server is now registered in the form your OpenCode version reads (`mcp.servers` on OpenCode 2, `mcp` on OpenCode 1). A hand-written or custom entry is kept and reported instead of overwritten, duplicate definitions (including in `opencode.jsonc`) are named with their file path, uninstall removes our entry in either form, and a server you disabled stays disabled (#7073, thanks @maxmad64bis).

Thanks to every contributor in this release.

## [17.3.4] - 2026-12-10

## Critical fix

- **Hooks fall back to Node when Windows 11 Smart App Control blocks the new launcher** (#7063, thanks @xixi-box; reported by @sahajanandp9-code in #7060). claude-mem compiles its hook launcher on your machine, so it is not signed, and Smart App Control (or a WDAC policy) refused to start it. Every claude-mem hook failed, and each session start compiled the launcher again and hit the same block. Now, when the session-start check is blocked while placing a newly compiled launcher, it records the refusal in `~/.claude-mem/launcher-node-fallback.json`, switches the installed Claude Code hooks to run the same launcher through Node (which is signed), and asks you to restart Claude Code. **Restart once after updating** when it asks; the first session may show the block notice one more time. After that, hooks run through Node, the unsigned launcher is not compiled or started again, and `npx claude-mem doctor` shows the Hook launcher row as `ok`. You can keep Smart App Control on.
  - The new `CLAUDE_MEM_LAUNCHER` setting (`auto`, `node` or `compiled`, in `~/.claude-mem/settings.json` or the environment) lets you choose yourself; `compiled` goes back to the compiled launcher and clears the recorded refusal. See [Windows Smart App Control](https://docs.claude-mem.ai/troubleshooting#windows-smart-app-control-blocks-the-launcher).
  - **Not every Smart App Control install is covered yet.** The switch runs when the launcher is blocked at placement. If `claude-mem.exe` was already placed before Smart App Control started blocking it, this release treats the blocked file as someone else's program and does not switch to Node. A follow-up for launchers placed before the block is in progress (#7068). Until then, set `CLAUDE_MEM_LAUNCHER` to `node` in `~/.claude-mem/settings.json`: the next session start switches the hooks to Node, and you restart once when it asks.
  - **Not yet tested on a real Smart App Control machine.** The tests simulate the block on macOS and Linux. If you are on Windows 11 with Smart App Control, please tell us on #7060 whether the switch to Node works after updating.

## Also in this release

### Fixes

- A Claude quota or auth pause is now tied to the credential that hit it. Switching between a subscription and an `ANTHROPIC_API_KEY`, rotating the key, or changing `ANTHROPIC_BASE_URL` in `~/.claude-mem/.env` lets capture resume on the next event instead of waiting out the old pause. Work dropped during the pause stays dropped (#7062, thanks @xixi-box; reported by @ahmed-hassan19 in #7059, who also reviewed it).
- A page on another localhost port can no longer read the worker's settings, live event stream, log or Chroma status, or trigger the deep Chroma probe. The viewer, hooks, CLI, MCP and `curl` keep working (#7052, #7053, @DeryFerd).
- A provider reply that is not streamed is refused past 32 MiB as an output failure, so the worker no longer buffers it whole; the send is not retried or replayed (#7055, @DeryFerd).
- New installs create the `logs` folder owner-only, like the data folder. An existing `logs` folder keeps its current mode (#7057, @DeryFerd).

### Features

- Opt-in Hindsight export: with `CLAUDE_MEM_HINDSIGHT_ENABLED=true`, each new observation is also saved to a Hindsight bank, so pi with Epimetheus can recall work captured in Claude Code. Off by default, and it never slows capture (#7065, @LuckVd; #5938).

Thanks to every contributor in this release.

## [17.3.3] - 2026-12-10

## Critical fixes

- **Long relevance-search prompts no longer freeze the worker** (#7021, thanks @Afloat16; reported by @GitBakko in #7019). After Chroma answered, relevance fusion still ran its SQLite keyword query on the worker's main thread, so a long prompt could stall `/api/health` and every session's hooks. Fusion keyword reads, and the empty-category top-up, now go through the existing read-only context worker, with its queue bound and timeout.
- **My Work auto-refresh no longer blocks the worker on large databases** (#7012, thanks @LuckVd, and #7050; reported by @godslive in #7003). On a multi-GiB database the "what is due" check and the refresh run itself walked the database on the worker's event loop for minutes, so health checks timed out, hooks reclaimed the worker as wedged and it rebooted into the same read. Both now read in a separate read-only thread with a 20-minute deadline. A Refresh now that lands during a scheduled check no longer starts a second run, and a scheduled refresh cut off by a restart counts as a failed run instead of starting again on every boot.
- **Scheduled My Work refreshes stop after 3 failed runs in a row** (#6993, thanks @xixi-box; reported by @gianzortea in #6992). Failed background runs used to retry forever, every 10 minutes up to every 4 hours, and could use up a Claude subscription's session limit while you were away. After 3 failures in a row scheduled refresh pauses; a timer, restart or quota reset does not resume it. Pressing Refresh tries once, and a success clears the pause.
- **The Claude observer gets its instructions as the system prompt** (#7042, thanks @xixi-box; reported by @fizzpopmedia-bvd in #7041). Since 17.3.0, Claude Haiku refused many end-of-session summary batches because the summary request arrived as a user turn next to the observed session's text, which it read as an injected instruction. The observer's framing is now the Claude SDK system prompt, and the observed assistant message is wrapped and marked as data.
- **Windows Codex copy-mode login stays in sync after a token refresh** (#7051, thanks @LuckVd, and #7046, thanks @xixi-box; reported by @ea2399 in #7044). On Windows without Developer Mode, the observer keeps a copy of `~/.codex/auth.json`. Codex refresh tokens work only once, so whichever side refreshed first left the other with a spent token, and either the observer or your own Codex sessions failed until a new `codex login`. The two files are now reconciled around every turn, newer wins, written atomically, and a refresh is published back before the observer's private home is removed.

## Also in this release

### Fixes

- Custom worker ports are kept on a fresh install, and the Codex plugin check during setup is scoped to the Claude-Mem marketplace and capped at 10 seconds (#7043, @ajsai47).
- Code Mode REPL `edit()` calls are no longer blocked by the File Read Gate, and the gate's deny message leads with the reason (#7048, @xixi-box).
- An MCP server whose workspace is the filesystem root refuses it with a message that says how to give it a project (#7009, @wzxsdf).
- Windows: the session-start self-heal repairs a lost user Path (#7036, @LuckVd), and a trailing backslash in a cmd.exe argument is quoted correctly (#7028, @DeryFerd).
- The worker logs its boot phase every minute while background init is stuck (#7037, @LuckVd).
- Cursor: recalled memories stay out of observation capture (#6983), and newly saved Cursor prompts are found by meaning (#6980) (@xinxuxin).
- Private tags are stripped from the two remaining tool-input log lines (#7001, @shuhuNB515).
- Auto-update retries a failed read after wake at 1, 5 and 15 minutes (#7027, @maxmad64bis) and bounds the release-switch answer before parsing it (#7030, @DeryFerd).
- Smart read refuses a tree-sitter asset download past the size cap (#7029, @DeryFerd) and keeps batch source paths out of command arguments (#7024, @Afloat16).
- `MY-RULES.md` no longer names a fixed port in its header (#7039, @ZedingZhang).
- Markdown memory import keeps polling past the first 500 files (#7014, @ZedingZhang).
- Notion export stops queued exports after append permission failures (#7018, @Afloat16).
- My Work falls back when a gateway rejects `response_schema` (#6995, @xixi-box).
- SessionStart shows saved summaries for a project with no observations (#6984), and the Claude Code banner counts only timeline entries (#6978) (@xinxuxin).
- Viewer: sessions (#6982) and prompts (#6977) from merged projects show up (@xinxuxin); the legacy prompt retry window works across epoch units (#7016, @ZedingZhang).
- Sizes step up a unit when rounding reaches it, in the viewer, doctor and My Work (#7010, #7008, @shuhuNB515).
- Text is cut on whole characters in OpenCode guidance (#6990), My Work `cleanText` (#6988) and stored tool errors (#7002) (@shuhuNB515).
- Export: session lookups split at the worker request limit (#7007, @Afloat16), and memory archives honor observation type selectors (#6985, @xinxuxin).
- Search and timeline show legacy seconds rows at their real time (#6991, @HEOJUNFO).
- Cloud Sync uploads observations with legacy fact and concept values (#6976), and OpenCode v1 prompts are saved without expanded file contents (#6979) (@xinxuxin).

### Features

- `claude-mem messages enable|disable|status` turns the in-session Claude-Mem messages on or off and shows their state (#7040, @LuckVd).
- Opt-in per-session observer account: with `CLAUDE_MEM_OBSERVER_ACCOUNT=session`, each session's observations bill to that session's own Claude account, with one quota pause per account (#6997, @xixi-box).
- Drex as an optional decision model for My Work, beside Jev; off by default (#6989, @chichengmessi).
- Export selected memories to an agrasandhany vault (#7047, @LuckVd).
- Amp MCP recall client (#7011, @xixi-box).

### Performance

- Search streams prompt ranking through a bounded result window (#7020); JSONL import parses exports without buffering the whole file (#7026); shared sync manifests are sized without reserializing (#6999) (@Afloat16).
- My Work hashes each shared record head once per read (#6998), bounds branch lookups when linking commits to pushes (#7006), derives missing group roots from loaded sessions (#7005) and lets SQLite count activity (#7017) (@Afloat16).

### Docs, tests and CI

- The README leads What You Get with My Work and its screens (#7000).
- The release workflows pin the actions they run (#7031, @DeryFerd).
- New regression tests for the due-work check's event loop (#7004) and the semantic context keyword leg (#7023) (@xixi-box), an invalid corpus name (#7033) and the SQLite runtime's project scope on /v1 (#7032) (@DeryFerd).

Thanks to every contributor in this release.

## [17.3.2] - 2026-12-09

## Critical fixes

- **Shared My Work refreshes work again for multi-device Cloud Sync users** (#6953, thanks @xixi-box; reported by @ljishen in #6952). When two synced devices wrote different display copy or build story for the same record, the shared ledger marked it as a conflict that nothing could resolve, and then refused every later refresh that touched it, so `save_goals` failed on every device. Copy and story are machine-written, so these heads now resolve automatically and refreshes go through.
- **Pi and DSH capture again when the data directory is set in `settings.json`** (#6942, thanks @xinxuxin). With `CLAUDE_MEM_DATA_DIR` set in `~/.claude-mem/settings.json`, the Pi and DSH helper read the local API token from the old directory, so a token-protected worker answered 401 and capture stopped. The helper, the request-progress CLI and the `save_goals` and agent-cost-report scripts now find the data directory the same way the worker does.
- **A full-history export can no longer overwrite your archive with an empty one** (#6951, thanks @Afloat16). When the running worker was older than the CLI, a full-history export accepted the worker's unsupported-format reply, wrote an empty archive over the existing file and reported success. Every export now checks the reply and stops with "update the worker" before touching the file.

## Also in this release

### Fixes

- The v79 database upgrade keeps the observation ID counter, so a memory saved after deleting your newest memories and upgrading no longer reuses a deleted memory's ID (#6975, @xinxuxin).
- Agents now carry out the worker restart a claude-mem outage notice asks for, once per outage, and see the worker-unreachable notice too (#6946).
- Search: page filter-only and Chroma-off mixed-kind text results as one list (#6906) and return one page of prompts when paging relevance search with an offset (#6937) (@xinxuxin); keep relevance pages stable across candidate windows (#6948, @Afloat16).
- My Work: retain completed GitHub connector pull requests (#6969), include published products in request activity (#6970), recognize Git global options before product commands (#6971), exclude failed publisher calls from work products (#6972), load request owners for captured deliverables (#6973) and keep goal quote order across year boundaries (#6949) (@Afloat16).
- Capture keeps tool uses on session-memory source files (#6938); imported worktree prompts stay in their project (#6941); `observer gaps` on the CLI rejects the same arguments as its HTTP route (#6939) (@xinxuxin).
- OpenCode history import tells v1 from v2 (#6974, @GGGODLIN).
- Chroma rebuilds stale watermarks when the fact mode changes without an existing collection (#6956, @liuyinchu).
- Observer recovery context keeps UTF-8 characters whole (#6945, @Afloat16); legacy observer spool entries that are discarded are reported above DEBUG (#6954, @lumpen-mya).
- Cursor `mcp.json` and the project registry are written atomically (#6958); Codex `config.toml` rewrites keep the rest of the line (#6960); a rule's evidence quote is cut on whole characters (#6965); the protocol payload cap is named in the units it counts (#6964) (@shuhuNB515).

### Features

- `claude-mem work-state recover --from opencode`: an explicit, dry-run-first workflow that restores lost `work_state_write` calls from an OpenCode database, with no inference or network calls (#6887, @maxmad64bis).
- The Cursor plugin manifest includes the Claude-Mem Cloud OAuth connector (#6940).

### Performance

- Coverage scans no longer load response bodies (#6943), request projections index agent ownership (#6968), and matching image variant encodes are reused (#6944) (@Afloat16).

### Docs and CI

- Hermes One recall verification (#6966, @priy-anshugupta); the hook development guide matches the shared CLI (#6967, @wzxsdf).
- The postinstall allowlist guard runs in every artifact build workflow (#6955, @DeryFerd).

Thanks to every contributor in this release.

## [17.3.1] - 2026-12-08

## Critical fixes

- **The observer works behind a TLS-intercepting proxy** (#6928, thanks @nanami7777777; reported in #6927). The observer copied the proxy variables from Claude Code settings but dropped `NODE_EXTRA_CA_CERTS`, so every observer request through a corporate proxy failed certificate verification and nothing was saved. The CA bundle now travels with the other proxy settings (#6934 adds a test that locks this in).
- **Installs still pinned to an old Sonnet model capture again** (#6936; reported by @DCSdevelop in #6927). `claude-sonnet-4-5` and then `claude-sonnet-4-6` were the shipped observer model before Haiku, and settings load wrote the default to disk, so long-time installs still carry them. The API now rejects both IDs, so every observer call failed with `model_unavailable`. A settings migration moves exactly those two shipped IDs to the `sonnet` alias, which keeps the install on the Sonnet tier. Gateway installs are left alone, as with the earlier Haiku migration.

## Also in this release

### Fixes

- Smart search reports file paths from the workspace, so `smart_outline` and `smart_unfold` can open files from a search narrowed by `path` (#6905, @xinxuxin).
- Smart read: keep preprocessor lines and private fields out of `smart_unfold` (#6900, @ryrenz); disambiguate overloaded C++ definition bodies (#6911) and Python property accessor bodies (#6910) (@Afloat16).
- Search: rank file matches across pages before metadata pagination (#6916, @GGGODLIN); order shallow context across mixed epoch units (#6912, @Afloat16).
- Hooks: strip private tags from the PostToolUse log (#6902, @nanami7777777); the hook spool drops a stale `session_end` for a session that never started (#6907, @goul4rt).
- OpenAI-compatible profiles: mask profile settings on the settings GET and bind session keys to their destination (#6904, @maxmad64bis).
- Observer gaps summary counts only matching rows (#6903, @xinxuxin); transcripts no longer latch the blank chunk fallback on skipped records (#6918, @GGGODLIN); a saved corpus is kept on duplicate create (#6925, @ZedingZhang).
- The monthly Cloud Sync trial no longer depends on pairing (#6913).

### Features

- Explicit, budget-bounded observer coverage recovery command and loopback API (#6795, @maxmad64bis).
- `CLAUDE_MEM_HOOKS_MODULE_DISABLED=true` turns off the Claude Code hooks module, for Team and Enterprise accounts that see "hook was skipped" lines (#6932, @abat-kek).
- Inference.net (#6917, @atbe) and Atlara (#6929, @sachinkrgarg) presets for the OpenAI-compatible provider.

### Docs and tests

- Dify workflow for Claude-Mem handoffs (#6935, @priy-anshugupta); the private-tags promise is scoped to automatic capture (#6909, @Ethereal49).
- CI guards every shipped source root against a direct `typescript` import (#6923) and scans every tsconfig for a removed `moduleResolution` (#6922) (@DeryFerd); Windows temp-file cleanup retries in the storage and project merge tests (#6930, #6931, @Lupin133).

Thanks to every contributor in this release.

## [17.3.0] - 2026-12-08

## Critical fix

- **Windows installer sign-in and checkout links open in the browser again** (#6914, thanks @ajsai47). Since 17.1.1 the NPX installer opened links on Windows with `explorer.exe <url>`, which opens a bare URL but silently does nothing for a URL with a query string. Every sign-in (`/login?next=...`) and checkout link has one, so Windows installer sign-ins fell from 48% completed to 14%. Windows now opens links with `rundll32 url.dll,FileProtocolHandler <url>`, which delivers the full URL, query string included. TeamBrain join and sync setup use the same opener. Only `http:` and `https:` URLs are opened, each passed as a single argument with no shell.

## Also in this release

### Features

- Settings page organized by task, with plain descriptions, search and presets (#6822); observer token usage and estimated cost in settings (#6821); search all saved memory from the Memory page (#6827) (@ojungo69).
- Observers can opt into paid Claude subscription usage (#6775, @stanislavromanov).
- Observer multi-scope cooldowns, an opt-in OpenAI-compatible failover pool and read-only gap diagnostics (#6794); named OpenAI-compatible endpoint profiles (#6896); opt-in OpenRouter observation batching (#6810); all built-in providers in the server's custom provider helpers (#6889) (@maxmad64bis).
- The worker drains live observer work before a restart and records anything lost (#6780); search exposes privacy-safe tool error qualification (#6897) (@maxmad64bis).

### Fixes

- OpenRouter: one temperature retry path, reasoning-tag stripping and batching tip (#6895); OpenCode names the arguments the host silently drops from claude-mem calls (#6779) (@maxmad64bis).
- Haiku 5.5 observer calls no longer think when thinking is disabled (#6820, @ojungo69); direct MiniMax M4 requests use a supported effort (#6802, @octo-patch).
- Search keeps chronological text order across files (#6891); Kiro keeps claude-mem's own memory tool results out of observations (#6894) (@xinxuxin).
- Smart read retains wrapped function initializers (@Afloat16).
- Tests: environment-sensitive tests are hermetic (#6817, @maxmad64bis).

Thanks to every contributor in this release.

## [17.2.6] - 2026-12-07

## Critical fixes

- **Observations are saved again on older databases** (#6837, thanks @nanami7777777; reported in #6836). Databases created before the observation types grew still had a `CHECK` that allowed only six types, so every `security_alert`, `security_note` and `sensitive` observation failed to insert. Migration v79 rebuilds the `observations` table without that constraint, copies every column and recreates its indexes and triggers.
- **Hooks send the local API token when the data dir is set in settings** (#6846, thanks @nanami7777777; reported in #6845). If `CLAUDE_MEM_DATA_DIR` was set in `~/.claude-mem/settings.json` rather than the environment, hooks looked for the token in the wrong file and every worker request got 401. The token and remote-host opt-in are now read from the worker's own data-dir settings file, once per process.
- **OpenAI-compatible models that reject `temperature` work** (#6833, thanks @nanami7777777; reported in #6832). Models such as fixed-temperature reasoning models, and Claude models behind LiteLLM, answer 400 to `temperature: 0.3`. claude-mem now recognizes that refusal (including LiteLLM's `does not support parameters: ['temperature']`), resends once without the field, and remembers it per endpoint and model for observations, Work View summaries and agent steps.
- **SessionStart installs missing plugin dependencies** (#6777, thanks @xixi-box; reported in #6776). When a plugin version folder was missing its dependencies, the SessionStart self-heal now runs the Setup installer, at most once per version folder, guarded by an exclusive marker so a failing or hanging install blocks only one session start and two sessions never install at once.
- **`backup-setup` skill no longer crashes skill loaders** (#6804, thanks @nanami7777777; reported in #6803). Its unquoted `argument-hint: [setup|restore|status]` was parsed as a YAML array, which crashed clients that expect a string. The hint is now quoted.

## Also in this release

### Fixes

- Worker: strip Windows backslash project paths in pagination (#6883, @rtmalikian); prevent automatic downgrades during version recycle (#6785, @liuyinchu); give the detached auto-update hop its own exit budget (#6885, @maxmad64bis).
- Search: rank prompt search by BM25 relevance (#6816, @shaojunying); reserve the prompt deadline for scoped keyword fallback (#6856, @POWDER-RANGER); scope `obs_type` to observations (#6873, @nanami7777777); scope `/api/search/observations` through project read keys (#6844, @xinxuxin); sort supplemented partial pages by date when no order is given (#6805, @Sinfinal); substring matching for CJK terms on Postgres BM25 (#6852, @nanami7777777); shallow recall keeps each record's creation time, including legacy Unix-second timestamps (#6886).
- Smart read and search: unfold native declaration source ranges (#6843), match C++ scoped symbol queries (#6860), keep Ruby, Swift and Scala special method names (#6842) and C++ conversion operators (#6840) (@Afloat16).
- Windows: quote cmd.exe arguments for the bun shim (#6824) and SDK observer spawns (#6825), resolve the Antigravity 8.3 short path safely (#6773) (@DeryFerd); compare real paths with on-disk casing in skills (#6808, @adembilge).
- Security hardening: require `wss://` for remote realtime grants (#6823), run `sqlite3` via `execFile` in bug reports (#6826), refuse redirects from the media cloud API (#6798), bound the Codex answer-file read (#6797), pin the Claude workflow's third-party action (#6774) (@DeryFerd).
- Sync: keep a push pending when the epoch changes in flight (#6853) and compare `pendingUpload` in My Work sync (#6851) (@nanami7777777).
- Redaction: read custom patterns saved as a JSON array (#6781, @chuenchen309); compile custom patterns once and warn once per bad pattern (#6790, @ZedingZhang).
- Imports and capture: canonicalize history-import workspace paths (#6806, @Sinfinal); scope Codex prompts to the current turn's workspace (#6857, @Afloat16); keep complete Markdown deliverable paths from Codex transcripts, including Windows drive paths (#6877, @Afloat16); resolve the memory ingest source from the repository root (#6872, @nanami7777777); stop recording failed Gemini replace and read_file calls as file evidence (#6847, @xinxuxin); qualify failed tool calls across Pi and DSH (#6782, @maxmad64bis).
- Also: timeline report uses the active installation database (#6854, @POWDER-RANGER); order selected memories by normalized dates (#6859), cost-report snapshot and export fixes (#6831, #6830), Unicode single-character project globs (#6839) (@Afloat16); SessionStart lists the two oldest summaries oldest first (#6867, @xinxuxin); installers bake the runtime behind a PATH-only bun on POSIX (#6784, @firrae); iMessage observer quarantines a corrupt state file (#6799), OpenClaw escapes Markdown in notifications (#6801), `.env` quoting (#6772), SQLite `/v1/info` drops `authMode` (#6796), Cowork settings path HOME fallback (#6800) (@DeryFerd); MCP declares worker filters and rejects projectId-only recall (#6791, @GGGODLIN); hook stdin is parsed only when a chunk can complete the JSON (#6789, @ZedingZhang).

### Features

- Kiro hook capture integration (#6792, @rochafialvin).
- Japanese localization for the viewer, settings, setup and My Work (#6809, @ojungo69).
- OpenAI-compatible generation provider for the server (#6880), shared chat-completions helpers (#6879), unified OpenRouter base URL and doctor checks (#6878), OpenCode validation guidance (#6778) and work state across compaction (#6811) (@maxmad64bis).
- RuAPI (#6875, @RuAPI-ai) and Nodecode (#6783, @ThomShark) presets for the OpenAI-compatible provider.
- Tunable observation-fact granularity for Chroma indexing (#6819, @xixi-box).
- One-command organization-wide Devin setup (#6813) and custom Bun installs in Devin cloud hooks (#6812).
- Work View shows the $99 annual Cloud Sync trial upgrade (#6881); the website's trial code reaches cmem.ai at sign-in (#6829, @ajsai47).

### Docs

- OpenHands Agent Canvas recall guide (#6793, @GGGODLIN) and `get_observations` project note (#6884); Windows-compatible skill diagnostics (#6855, @POWDER-RANGER); real worker log file name and removed `/api/sessions/complete` route (#6866, #6865, @kevinWangSheng).

Thanks to every contributor in this release.

## [17.2.5] - 2026-12-07

### Cloud Sync trial signup

- Start the 30-day, card-free Cloud Sync trial independently of connecting a computer. If the device handoff fails, the installer offers a direct account signup link instead of losing the trial selection (#6869).
- Keep the independent trial link available during browser setup, with a mobile-sized touch target. Respect telemetry consent when carrying optional setup attribution. Device approval, annual checkout and existing entitlements remain separate.

## Onboarding

- Restore the pre-November 29 onboarding screens and Cloud Sync checkout presentation, while keeping the new My Work viewer, existing card-free trial terms, and later setup recovery fixes.
- Preserve browser URL validation and the Windows shell-injection fix.

## [17.2.4] - 2026-12-04

## Onboarding

- Restore the pre-November 29 onboarding screens and Cloud Sync checkout presentation, while keeping the new My Work viewer, existing card-free trial terms, and later setup recovery fixes.
- Preserve browser URL validation and the Windows shell-injection fix.

## [17.2.3] - 2026-12-04

## Critical fix

- **My Work keeps updating once your request grouping passes 512 records** (#6753, thanks @ajsai47). `request-groups.json` becomes one shared record per group and per ignored conversation, and all of them were saved in one call that refuses more than 512 updates. Once a grouping grew past that, every review failed with `Shared My Work: too many updates`, nothing was saved, and My Work, focus areas and request titles stopped updating for good, because the grouping only grows. Records are now saved in batches of 512 inside the same transaction, so a refusal in any batch still rolls back everything. The 512 limit, conflict handling and per-record checks are unchanged.

## Fixes

- **`project merge`, `cleanup` and `adopt` reject unknown flags** (#6751, thanks @kevincommits). A typo such as `--dryrun` used to run the real action. Each command now exits 1 with `Unknown argument: <flag>` and its usage line before touching data.
- **Server runtime honors `CLAUDE_MEM_SKIP_BASH_PATTERNS`** (#6750, thanks @kevincommits). With `CLAUDE_MEM_RUNTIME=server`, a command the pattern should keep out of memory still reached the server. The hook's server branch now applies the same matcher as worker ingest, including per-segment mode.
- **Dedup keeps observations about opposite conditions apart** (#6747, thanks @Afloat16). With `CLAUDE_MEM_DEDUP_ENABLED=true`, titles such as `retries > 0` and `retries < 0` were merged into one row. Standalone comparison operators are now part of the title's identity.
- **Setup leaves observer child sessions out of your token usage** (#6764, thanks @Afloat16). Transcripts from observer children under `observer-sessions/<id>` were counted as your usage and as evidence of your history window.
- **Hybrid search tie-break handles legacy timestamps** (#6748, thanks @Afloat16). When two results tied on relevance, an older row stored in milliseconds could beat a newer legacy row stored in seconds.
- **`searchSessions` no longer crashes on a `concepts` filter** (#6717, thanks @rtmalikian; reported in #6716). Direct callers hit `no such column: s.concepts`.
- **History import finds a wrapped ZIP export when the archive has a root `.DS_Store`** (#6704, thanks @ZedingZhang; reported in #6703).

## Docs

- Folder-context docs drop the `--project` flag the regenerate script ignores (#6760), and three pages drop npm scripts that `package.json` does not define (#6756) (thanks @kevinWangSheng).

## [17.2.2] - 2026-12-04

## Fixes

- **Refused cloud uploads no longer retry every pending screenshot with its full body** (#6755). When the server refuses an account (HTTP 402, 403, or 409), every pending observation-media upload pauses instead of being retried about once an hour. Images an older worker had already parked as failed are queued again so they can upload later if the account is paid up.
- **Import** keeps the destination of renamed export projects (#6706).
- **Uninstall** leaves a pre-set `CLAUDE_CODE_DISABLE_AUTO_MEMORY` in place (#6710, #6714).
- **Launcher** forwards the complete hook JSON before stdin closes (#6736).
- **Transcripts** strip a UTF-8 BOM before parsing JSONL records (#6743).
- **Backup** includes committed WAL rows in the CWD remap snapshot (#6732).
- **Skills** use the same default port as the Windows worker (#6726).
- **Sync hub** refuses redirects when proxying in forward mode (#6741).
- **OpenCode** refreshes installed plugins during unconfigured updates (#6722).
- **Docker quickstart** starts `run.sh` in shell mode so a shell actually opens (#6712).
- **CLAUDE.md / folder lists** reads folder-list settings that were saved as a JSON list (#6720).
- **Weekly digest** keeps the saved timeline when a fetch fails (#6727).

## [17.2.1] - 2026-12-03

## Critical fixes

- **Observers are no longer revoked by a login close to expiry** (#6697, thanks @KhadeerBasha1232; reported by @ChunkyTortoise in #6650). An observer received the stored Claude login as an environment token, which it cannot refresh. Claude Code refreshes the stored login in its last few minutes and revokes the old token, so an observer spawned shortly before expiry failed with `OAuth token revoked` and its batch was lost. A stored login that expires within 15 minutes is now left to the CLI, which reads and refreshes it itself.
- **Linux: closing one session no longer kills the shared worker** (#6698, thanks @KhadeerBasha1232; reported by @luidpivetta in #6686). When Claude Code runs in a transient systemd user scope (for example T3 Code), stopping that scope at session end also stopped the worker it had spawned, and every other session lost it. The worker now starts in its own scope through `systemd-run --user --scope --collect`. Windows, macOS, containers, login sessions and cgroup v1 hosts launch exactly as before.

## New, off by default

- **Cap injected observations per session** (#6699, thanks @Boulea7; asked for by @maxmad64bis in #6630). Set `CLAUDE_MEM_SEMANTIC_INJECT_MAX_PER_SESSION` to a positive number so per-prompt context shows at most that many observations from any one session. The default `0` keeps today's output.

## Fixes

- **Backup restore recovers observations this device synced after the snapshot** (#6654, thanks @ZedingZhang; #6653). They were skipped by the same-device echo guard. A bounded catch-up now applies them with their original IDs.
- **Imported observations stay eligible for Chroma backfill while their first write is queued** (#6734, thanks @ZedingZhang; #6733).
- **Per-session OpenAI-compatible endpoints** (#6689, thanks @maxmad64bis): the summary model is translated through the endpoint's model map, a provider is stored only with the model it arrived with, an error that merely names a `deprecated` parameter is no longer read as a model retirement, and `modelMap` entries are validated.
- **Telemetry opt-out applies on the next check** (#6735, thanks @mertkayacs). A running worker no longer keeps sending for up to 30 seconds after `claude-mem telemetry disable`.
- **Setup at 98%** names the refresh step it is waiting on, and Continue ends the wait right away while the refresh keeps running (#6700, thanks @Zhong-fan).
- **Setup** excludes shortened observer transcript directories (#6729, thanks @Afloat16).
- **By-file search** honors an explicit `isFolder=false` (#6702, thanks @ZedingZhang; #6701).
- **`CLAUDE_MEM_EXCLUDED_PROJECTS`** matches a pattern written with a trailing slash (#6694, thanks @kevincommits).
- **Zed** JSONC edits keep inline comments on literal values and trailing members (#6693, thanks @kevincommits).
- **Server job listings** reject an unknown `status` or `source_type` instead of dropping the filter, and `server jobs failed` rejects an invalid `--limit` (#6692, #6695, thanks @kevincommits).
- **Cowork** strips a UTF-8 BOM before parsing `config.json` (#6742, thanks @DeryFerd).
- **Docker (self-hosted server)**: the Postgres image builds with pg_textsearch 1.6 after 1.5 was removed upstream, and existing databases upgrade the extension in place (#6718).

## Performance

- Privacy tag stripping no longer allocates per character (#6728), and history-import excerpts no longer build grapheme arrays (#6713) (thanks @Afloat16).

## Docs and tests

- Configuration defaults corrected (#6707), Docker health check uses the composed port (#6745) and the Turkish version badge is synced (#6746) (thanks @DeryFerd); Codex migration from bundled hooks documented (#6688, thanks @Puipipi); Work View review-retry coverage (#6663, thanks @0xABCD01).

## [17.2.0] - 2026-12-02

### Automatic Review Stack

- Open Review Stack in My Work to swipe through files your agent made, published deliverables and requests waiting for your decision. Claude-Mem adds cards from the work it has already recorded.
- Open a captured file on the worker that saved it or follow a published link from either viewer. Codex sessions can contribute confirmed files. Agents connected to a remote worker send file cards with the filename and version while keeping the local file and its path on the source machine.
- With Work View sharing enabled, review cards and your Seen, Saved and follow-up actions are available across devices. You can turn on image previews for captured files in Settings.
- Decision cards show what the request needs from you. When newer activity clears that decision, it leaves the active queue. You can still find your earlier review actions in History.

## [17.1.3] - 2026-12-01

## Critical fix

- **Images are captured again after install, repair and Setup** (#6667, thanks @Afloat16; #6685; reported by @vladasru-alt in #6657). Install and repair ran `bun install --omit=optional`, and that flag also dropped sharp's native platform packages (`@img/sharp-<os>-<cpu>` and libvips). sharp's JavaScript still resolved, so the install check passed, but every image observation was then skipped with `decoder_unavailable`. The server embedder now lives in its own `server-runtime` workspace, and install, repair and the Setup hook install only the `claude-mem-plugin` workspace, so sharp's platform packages are kept and the ~300 MB embedder still stays out for plugin-only users. Install now loads sharp during its critical-module check, so a missing decoder fails visibly. The Setup hook warns and names `npx claude-mem@latest repair` if the decoder can't load. If your images were being skipped, run `npx claude-mem@latest repair` once after updating.

## New, off by default

- **Semantic distance cutoff for search** (#6649, thanks @Afloat16; asked for by @abt16v in #6642). `CLAUDE_MEM_SEARCH_MAX_DISTANCE` drops semantic matches above that distance before fusion, so unrelated nearest neighbours stop reaching per-prompt context. Exact keyword matches are always kept.
- **Choose which observation types and concepts per-prompt context injects** (#6651, thanks @Afloat16; asked for by @maxmad64bis in #6629). `CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_TYPES` and `CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_CONCEPTS`. Empty keeps today's output.
- **Synap preset for the OpenAI-compatible provider** (#6666, thanks @weare-linkrra).
- **Route each OpenCode session to its provider's OpenAI-compatible endpoint** (#6659, thanks @maxmad64bis). OpenCode now sends the host provider beside the model, and `CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS` maps a provider id to a base URL and model map. Empty by default; only used when the session model opt-in is on. A 410 that says a model is retired is now treated as a model refusal.

## Fixes

- **Folder context refreshes without Chroma** (#6656, thanks @ZedingZhang). Folder `CLAUDE.md` refresh no longer fails with HTTP 500 when Chroma is down.
- **`claude-mem restore` refuses extra arguments** before it stages anything (#6660, thanks @ZedingZhang).
- **Transcript watcher memory stays bounded**: sessions that never reach `session_end` are evicted after 4096, oldest idle first (#6678, thanks @DeryFerd).
- **Sync edge**: forward mode now enforces the same 8 MB push-body limit as hub mode (#6677, thanks @DeryFerd).
- **A UTF-8 BOM in a settings or state file no longer breaks parsing** in the launcher (#6673, thanks @shuhuNB515), Cowork (#6679, thanks @DeryFerd) and the iMessage observer (#6680, thanks @DeryFerd).
- **Hook installers** for Devin (#6668), Z Code (#6669) and Windsurf (#6670, #6671) refuse a hooks file they can't read and keep keys they don't own (thanks @shuhuNB515).
- **Emoji-safe text**: the Windsurf rules file (#6674), the AGENTS.md context block (#6675) and the observer audit input (#6672) are cut on a code point boundary (thanks @shuhuNB515).
- **OpenAI-compatible observer** logs provider prompt-cache usage (#6648, thanks @JasonOA888).
- **JSONL parser** skips non-object lines instead of failing (#6643, thanks @wanghao-SunSky).
- **My Work** review retry drops a bad level, a non-list review list or a move on a closed request instead of failing the refresh (#6647, thanks @seonwooj0810; reported by @raka08 in #6645).
- **Auto-update** logs the detached updater hop before it starts the supervisor, to diagnose stalls (#6641, thanks @Golden007-prog).
- **iMessage (macOS)** commands complete after exit and pipe EOF (#6652, thanks @Afloat16).
- **Messages** chat list shows names, supports hiding and sorts newest first (#6633); usage telemetry covers Corpus, Messages and the remaining features (#6634).

## Tests

- Server auth HTTP boundary coverage (#6683, thanks @DeryFerd); each Bun test run is isolated from the real application data root (#6662, thanks @ZedingZhang).

## [17.1.2] - 2026-11-30

## Critical fixes

- **macOS: the observer finds your Claude login again** (#6598, thanks @AlkaidSTART). The macOS keychain can hold two "Claude Code-credentials" items, one under your user name and one under `claude-code-user`, and only one of them may carry the live login. claude-mem read a single account, so the observer reported "Not logged in" and capture stopped. It now checks `$USER` first (as Claude Code does), falls back to the other account when the first one has no usable login, and treats `security` exit code 44 as "not found" on every macOS language.
- **Hooks work right after a `/plugin` update** (#6597, thanks @AlkaidSTART). After updating through `/plugin` and `/reload-plugins`, every hook could fail with `Executable not found in $PATH: "claude-mem"` until Claude Code was restarted, because the launcher self-heal ran only on a fresh start. It now also runs on resume, `/clear` and `/compact`. When the launcher is already in place it does nothing.
- **A backup restore can no longer lose a write made during the restore** (#6609, thanks @ZedingZhang). On macOS and Linux, a commit from another process between the safety copy and the database swap was lost. The restore now holds an exclusive SQLite lock from the checkpoint until the swap is done.
- **A restore stops when its checkpoint helper fails unexpectedly** (#6611, thanks @ZedingZhang). An unexpected exit from the checkpoint helper was reported as a successful restore, which could reuse observation IDs. The restore is now refused, the live rows are kept and the staging files are removed. Busy, locked and damaged-database results still follow their existing paths.

## Fixes

- **Auto-update**:
  - Open sessions no longer tell you to run `npx claude-mem restart` while an automatic update is restarting the worker (#6599, thanks @AlkaidSTART).
  - When the update supervisor never starts, `doctor` shows the manual update command for the promoted version (#6632, thanks @Golden007-prog).
  - A leftover `CAPTURE_BROKEN` marker is cleared once the worker passes its readiness check (#6639, thanks @zhangkom).
- **Cloud Sync and setup**:
  - A TeamBrain seat can run `claude-mem sync setup` and import its workspace prompts (#6621, thanks @Screddyice).
  - Setup records the account's plan when it connects through Cloud Sync, so complimentary Pro and TeamBrain seat installs are no longer treated as free (#6620, thanks @Screddyice).
  - Setup no longer sits at 98% for up to 20 minutes. It waits at most three minutes, then moves on while My Work keeps refreshing in the background (#6618, thanks @Screddyice).
  - A 402 or 403 from cmem.ai during "Bring your existing memory" now shows the server's reason and a link to your account instead of "try again" (#6617, thanks @AlkaidSTART).
- **Search finds exact matches again with Chroma on** (#6602, thanks @shaojunying). Relevance search ranked by Chroma alone, so an observation holding the exact identifier you searched for could fall off the page. Chroma and keyword results are now merged by reciprocal rank fusion, as the server runtime already does.
- **Observer cost and output**:
  - Field condensing on the Claude provider can be capped with `CLAUDE_MEM_FIELD_CONDENSE_MAX_THINKING_TOKENS` and `CLAUDE_MEM_FIELD_CONDENSE_MAX_REPLY_CHARS` (both off by default). A capped reply falls back to head and tail trimming without a CLI retry (#6600, thanks @AlkaidSTART).
  - Observer sessions have a fixed title, so Claude Code no longer makes an extra request to name each one (#6624, thanks @harpreetkbadhan).
  - Small observer models no longer copy `**title**:`-style labels into stored titles, subtitles and narratives (#6638, thanks @SajjadPSavoji).
  - A summary model the endpoint refused is reported instead of silently dropped (#6612, thanks @shuhuNB515).
- **Privacy: a fully private turn's tool output no longer reaches the observer** (#6563, thanks @shuhuNB515). Such a turn saved no prompt row, so its tool uses were checked against the previous public prompt. Private turns now have their own marker, outside the prompts table.
- **Token totals are no longer double counted** when one turn stores several observations; the turn's tokens are now split across them (#6567, thanks @vinirib).
- **Worker port** (thanks @shuhuNB515 unless noted):
  - An invalid `CLAUDE_MEM_WORKER_PORT` is refused with a clear error instead of producing `127.0.0.1:NaN` (#6557).
  - The worker port can no longer be changed from the viewer, which used to start a second worker on the same database. Set it in `settings.json` (#6564).
  - The OpenClaw installer (#6562), the sync recovery CLI (#6556, thanks @KhadeerBasha1232) and the Cowork links (#6527, thanks @zhangkom; #6575) use the configured port instead of 37777 or 37700.
- **Queue**: a parked batch no longer takes live-buffer space, so later events in that session are not dropped (#6554, thanks @shuhuNB515).
- **Backup** settings edited by hand keep the same limits the settings screen enforces (#6565, thanks @shuhuNB515).
- **My Work**:
  - A review answer with an empty "landed" entry, or a first review the retry left out, no longer fails the refresh (#6570, thanks @0xABCD01; #6596, thanks @AlkaidSTART).
  - A story with more than 30 preferences keeps the strongest 30 on retry instead of failing (#6569, thanks @seonwooj0810).
  - One unreadable conversation key no longer blanks the whole page (#6606, thanks @shuhuNB515).
- **Dates**: a few hundred older rows stored in seconds no longer show as January 1970 in the viewer, the knowledge corpus and other readers (#6577, #6578, thanks @shuhuNB515).
- **Faster worker start on large stores**: worktree adoption no longer re-reads every adopted document from Chroma at each start (#6466, thanks @JuanRdBO).
- **Windows**: transcript watching finds existing tailers and avoids full rescans (#6574, thanks @Mengzeovo); `doctor` skips quoted npx PATH entries (#6636, thanks @Boulea7); smart-read checks that a tree-sitter binary exists (#6614, thanks @shuhuNB515).
- **OpenCode**: the host model is read from every OpenCode config location with the usual precedence, and an unreadable file is named (#6523, thanks @maxmad64bis); invalid claude-mem tool calls get schema hints (#6547, thanks @maxmad64bis).
- **Smaller fixes** (thanks @shuhuNB515): AGENTS.md is written through the shared atomic writer (#6555); a work-product title cut at 140 characters keeps a whole emoji (#6613); the installer prints `1M` instead of `1000K` (#6605); MiniMax Code install refuses a malformed `hooks.json` event instead of rewriting it (#6603), and its status reports a missing hook or MCP server (#6604).
- **Agent cost report** leaves claude-mem's own observer sessions out of agent usage (#6584, thanks @vinirib).
- **Server Beta**: retrying a job that a worker still holds no longer leaves it queued forever (#6607, thanks @HEOJUNFO).

## Features

- **MiniMax Code support** (#6525, thanks @SaladDay). `npx claude-mem mcode install` (or `install --ide mcode`) adds hooks and MCP recall to MiniMax Code.
- **Choose or turn off the observer's implicit default model** (#6526, thanks @maxmad64bis) with `CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL`. Empty keeps today's behavior; `none` uses no implicit default.
- **LLMTR preset** for the OpenAI-compatible provider (#6551, thanks @knowhycodata).
- **Cloud Sync from your current workspace** (#6553). `claude-mem sync setup` reuses your worker and account and imports the last 30 days of prompts for the open project. Testers wanted.
- **Import recent chats as dated observations** (#6552). `claude-mem import chats` previews local Claude Code and Codex sessions or a ChatGPT or Claude export, and with `--apply` uses your local Ollama model to save exact, dated excerpts. Testers wanted.

## Docs and tests

- Recovery docs point at the live processing endpoints (#6538, thanks @DeryFerd); the Cursor Gemini page uses the setting the worker reads (#6559, thanks @cvas22; #6573, thanks @shuhuNB515); `CLAUDE_MEM_WELCOME_HINT_ENABLED` is documented (#6589); README fixes and a Turkish README update (#6637, #6640, thanks @stickno).
- Local test runs no longer open Chrome unless `CLAUDE_MEM_BROWSER_TESTS=1` (#6626); a slow-runner timeout for the iMessage Mac app test (#6522).

## Contributors

Thank you to @AlkaidSTART, @ZedingZhang, @Screddyice, @shuhuNB515, @zhangkom, @Golden007-prog, @shaojunying, @harpreetkbadhan, @SajjadPSavoji, @vinirib, @KhadeerBasha1232, @0xABCD01, @seonwooj0810, @JuanRdBO, @Mengzeovo, @Boulea7, @maxmad64bis, @HEOJUNFO, @SaladDay, @knowhycodata, @DeryFerd, @cvas22 and @stickno for the work in this release.

**Full changelog**: https://github.com/thedotmack/claude-mem/compare/v17.1.1...v17.1.2

## [17.1.1] - 2026-11-29

## Critical fixes

- **Pro, trial and TeamBrain seat accounts can finish setup on a Cloud Sync pairing** (#6531, thanks @Screddyice). On a computer with no Pro settings yet, setup offers only the Cloud Sync plans. When cmem.ai answered with a Pro account (paid, trial or complimentary) or a TeamBrain seat, the installer refused it with "The account did not return the selected Cloud Sync connection", so the checkout never finished. A complimentary Pro account hit this on every new machine. The installer now accepts that account's Cloud Sync connection and keeps your current memory provider. Hosted memory credentials are still never written or turned on by a Cloud Sync pairing.
- **On Windows, the Pro checkout link opens whole** (#6536, thanks @DeryFerd). The installer opened links with `cmd /c start`, and `cmd.exe` cuts a URL at `&`, so the checkout page opened without its query string. Links now open through `explorer.exe` as one argument, and only `http:` and `https:` links are opened at all.

## Fixes

- **Authored instructions survive a failed context write** (#6540, thanks @Afloat16). The Aider, MCP and Antigravity installers rewrote instruction files in place, so a full disk mid-write could cut a file down to its first line. The file is now written to a temporary copy and swapped in only when complete. Symbolic links and file permissions are kept.
- **Advisor and deliverable capture read the whole transcript window** (#6541, thanks @Afloat16). A short read left zero bytes at the end of the window, so later advisor results and confirmed file writes were dropped. The reader now keeps reading until the window is full or the file ends.
- **Pi no longer sends the same summary twice after a failed handoff** (#6545, thanks @Afloat16). A refused or lost summary request left the turn eligible again, so a later compaction, shutdown or agent end sent it again once the worker came back. The turn is now marked as handed off before the request, as the observer lifecycle contract requires.
- **iMessage** (thanks @Afloat16):
  - A conversation whose summary handoff fails still gets its end-of-session record (#6543). No summary is retried.
  - A withdrawn tapback is removed from the open observation window instead of reaching memory as a reaction (#6560).
  - Messages keep their arrival order across Photon subscriptions, so a group rename is no longer overtaken by a later message (#6542).
  - A chat-to-project mapping that failed to save is saved again on the next observation, so a renamed group no longer splits into a second project after a restart (#6561).
  - Importing a full contact book no longer slows down with each entry, and name changes to existing contacts still apply once the 20,000-contact cap is reached (#6546).
  - The Mac chat picker reads all chat members in one query instead of one query per chat (#6544).
- **Claude Code's own notices stay out of standalone replies** (#6520, thanks @harpreetkbadhan). Messages Claude Code writes as the `<synthetic>` model, such as an API error, were treated as model text. They are no longer stored as condensed field text or sent as the Telegram wrap-up.
- **JSON import and export use `CLAUDE_MEM_WORKER_URL`** (#6529, thanks @ZedingZhang). Both scripts built the address from host and port even when the worker URL pointed elsewhere, so an import could land in the wrong database. An invalid URL now stops the command before the first request.
- **A failed keyword search no longer replaces a good export** (#6533, thanks @ZedingZhang). A read error during a keyword export produced exit code 0 and overwrote the existing archive with empty or partial results. The export now fails and leaves the old archive as it was. A search with zero matches still produces an empty archive.
- **Server Beta: the SQLite API-key prefix lookup is capped at 8 keys, like Postgres** (#6535, thanks @DeryFerd), so a known prefix cannot trigger unbounded key-derivation work.
- **Unreadable JSON columns are no longer copied into the log** (#6534, thanks @DeryFerd). A corrupt row logged its raw value, which can hold observation text and tool input, to `~/.claude-mem/claude-mem.log`. The warning now logs only the value's length.
- **Agent cost report** (thanks @vinirib):
  - Sessions that started before the report window but worked inside it are counted, with their observations, summaries and cost (#6580).
  - Codex transcripts join their claude-mem session by the Codex session id, so their cost comes from the transcript instead of an estimate, and `--session <codex id>` finds them (#6582).
- **Tests and CI**: a `npm run test:coverage` script on the fast lane (#6537, thanks @DeryFerd); the doctor, cleanup-v12_4_3 and hosted-intent suites pass on Windows (#6549, #6550, thanks @Lupin133).

## Features

- **Muse Code support** (#6585, thanks @rochafialvin). `npx claude-mem install --ide muse-code` adds hooks and MCP recall to Muse Code. It captures prompts, tool calls, subagent work and turn summaries, injects context at session start and after compaction, and adds a file's memory timeline before a read. Tested on Muse Code 1.4.25 on macOS.
- **Grouped work-state writes** (#6548, thanks @maxmad64bis). With `CLAUDE_MEM_WORK_STATE_BATCH_ENABLED=true`, `work_state_write` takes an `items` array of up to 25 entries in one call. Every entry is checked before the first write. It is off by default, so nothing changes unless you set it.

## Contributors

Thank you to @Screddyice, @DeryFerd, @Afloat16, @harpreetkbadhan, @ZedingZhang, @vinirib, @Lupin133, @rochafialvin and @maxmad64bis for the work in this release.

**Full changelog**: https://github.com/thedotmack/claude-mem/compare/v17.1.0...v17.1.1

## [17.1.0] - 2026-11-29

## My Work, redesigned

My Work, Memory and setup now look and work like one app. (#6587, @thedotmack)

- **One top bar everywhere:** My Work, Focus areas, Requests, Review Stack and My Rules, then Find work (Cmd K or Ctrl K), Memory and "…". On a phone the places sit in a bottom bar. Every page has its own address, so Back works.
- **Home answers one question first:** how many requests are waiting on you. The first one leads with the thing to do.
- **Requests** is its own page, with tabs for All, Needs you, Working, Idle and Shipped.
- **Focus areas** has three tabs: Current, Suggested and Past focus. A big focus area opens into sub focus cards. You can rename or merge them, and move requests between them.
- **A request is one page:** whose move it is, then Conversation, Records and Deliverables. The reply box appears only on the session you chose.
- **My Rules** has three tabs: In use, Suggestions and Dismissed. A rule you reject is no longer proposed again in other words.
- **Memory** uses the same bar and look. Its timeline has one row per record, sessions are named from their own evidence, and settings and logs are full pages. Memory and My Work share one theme choice.
- **Setup** follows dark and light, and every price comes from one place.

## What changes on upgrade

- **Reviews now record when a request waits on you.** Older requests show as waiting on you only after their next review. Nothing re-reviews old requests on its own.
- **One grouping question per focus area.** Each focus area with 4 or more requests gets one grouping question on the next refresh. It is asked again only when that area's requests change.

## Fixes

- **Vector search stops building a new Python environment on every dependency release** (#6474, thanks @chris-yyau). chroma-mcp is now launched with `uvx --exclude-newer` and a cutoff that ships with the release, so uv reuses one environment instead of building a new one (about 400 MB) each time any of its dependencies publishes. `CLAUDE_MEM_CHROMA_EXCLUDE_NEWER` sets your own cutoff, and an empty value turns it off for a package mirror that does not publish upload times. An exported `UV_EXCLUDE_NEWER` is used as it is.

## New

- **Keep the installer out of your shell rc files** (#6521, thanks @chck, who also asked for it in #6455). Set `CLAUDE_MEM_SKIP_SHELL_RC=1` (or `true`) and neither the installer nor the session-start launcher check edits `~/.zshrc`, `~/.bashrc` or fish config. You then keep `~/.local/bin` on `PATH` yourself. Any other value, including `0`, keeps today's behaviour.

## Contributors

Thank you to @chris-yyau and @chck for the work in this release.

**Full changelog**: https://github.com/thedotmack/claude-mem/compare/v17.0.2...v17.1.0

## [17.0.2] - 2026-11-26

## Setup fixes

- **Setup no longer ends in dead ends** (#6501, @thedotmack). A few setup paths could never finish, or finished without syncing:
  - When cmem.ai refused a new install for a clear reason (rate limit or daily limit), the next run kept failing without asking again. That refusal is now cleared, so the next run asks again. Anything less certain keeps today's behaviour, so no second identity is made.
  - After you approved Cloud Sync, a worker that was already running without sync settings only printed a warning, so nothing synced until some later restart. Setup now waits for background work to finish (up to 5 minutes) and restarts the worker once. A worker run by your own process manager (`CLAUDE_MEM_WORKER_AUTOSTART=false` or `CLAUDE_MEM_WORKER_URL`) is left alone, and you are told to restart it there.
  - Right after checkout, setup showed the $30/month hosted plan before you had a single synced memory. That step is gone. My Work shows it as a banner you can dismiss, only after this computer's first memory syncs, and never to people who kept Pro or already have a hosted observer.
  - The "sign in later" link at the end of install started a pairing nothing ever checked, so it never worked. It is removed.
  - If you chose "This computer", My Work shows a Cloud Sync offer you can dismiss after three days.

## Fixes

- **Search finds prompts that hold every word you typed** (#6513, thanks @shaojunying). Prompt search matched the whole query as one exact string, so "auth bug" missed "fix the bug in the auth module". It now matches prompts that hold every term, like observation and summary search already did.
- **A reply that mentions a session limit no longer pauses capture** (#6511, thanks @shaojunying). An observer reply such as "The application session limit is configurable." was read as a quota notice, so the worker paused capture and dropped that session's buffered work. Only a real limit notice at the start of the reply counts now.
- **`save_memory` accepts a folder path as the project** (#6462, thanks @maxmad64bis). An absolute path passed as `project` is turned into the project name. The import refusal for an excluded project now names both causes, the folder and `--project`, and how to get past each.
- **Restore refuses a file that isn't a claude-mem database** (#6460, thanks @ZedingZhang). A snapshot with no version stamp skipped the table check, so an unrelated SQLite file could replace your database. It now has to hold the worker tables, and your current database is left as it was.
- **The launcher recognizes more ways of writing `~/.local/bin`** (#6472, thanks @JayPokale). `${HOME}/.local/bin`, `~/.local/bin` and a trailing slash on `PATH` now count, so install no longer adds a duplicate line to your shell profile.
- **Server: `CLAUDE_MEM_MONTHLY_TOKEN_CAP` works without `CLAUDE_MEM_USAGE_METERING=1`** (#6514, thanks @kevincommits). With only the cap set, token usage was never recorded, so the cap was never reached. Setting the cap now records token usage.
- **OpenCode Go and OpenCode Zen presets use the new `/inference` addresses** (#6463, thanks @maxmad64bis).
- **Updating no longer aborts while the old worker is still shutting down** (#6453, thanks @maxmad64bis). The installer waited a flat 10 seconds for the old worker to exit, less than the worker's own shutdown can take, so a manual update aborted on any worker that hit its drain deadline. It now waits out the worker's full shutdown (25.5 seconds, 35.5 seconds on Windows) after one stop request.
- **Test runs on macOS no longer end in exit 134** (#6479, @thedotmack). After every test passed, a run that had loaded the embedding model crashed on exit with "A C++ exception occurred". The test setup now releases that runtime before the process exits.
- **My Work refresh no longer fails when the model skips a group** (#6515, @thedotmack). A group still unreviewed after the retry failed the whole refresh, so titles, focus and the story never ran. Now the refresh carries on, says how many groups were left without a review, and asks for them again next time.

## New

- **Skip Bash commands segment by segment** (#6504, thanks @zhangkom). Set `CLAUDE_MEM_SKIP_BASH_PATTERNS_MATCH_EVERY_SEGMENT=true` to skip a compound command only when every part of it matches `CLAUDE_MEM_SKIP_BASH_PATTERNS`. It is off by default. See the configuration docs for the trade-off.
- **ZCode support** (#6487, thanks @rochafialvin). `npx claude-mem install --ide zcode` adds ZCode hooks and MCP recall, and status reports a disabled or incomplete setup.
- **Per-prompt memory in OpenCode** (#6454, thanks @maxmad64bis). With `CLAUDE_MEM_SEMANTIC_INJECT=true`, OpenCode gets the observations that best match each prompt.
- **OpenCode can use the session's own model for the observer** (#6493, thanks @maxmad64bis). Set `CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_SESSION=true` and the OpenAI-compatible observer uses the model picked in that OpenCode session. It is off by default.
- **Turn off the oversized-field condense call** (#6516, thanks @harpreetkbadhan). Set `CLAUDE_MEM_FIELD_CONDENSE_ENABLED=false` to skip the model call that shortens an oversized tool field; the field then goes straight to head and tail trimming. It is on by default, so nothing changes unless you set it.
- **Rapid-MLX, Straitly and TeamoRouter presets** for the OpenAI-compatible provider (#6502, thanks @raullenchai; #6498, thanks @HashimSyedUBC; #6451, thanks @2867297362mjb-sketch). The TeamoRouter docs state what its privacy policy says it records.
- **Docs:** a verified Kiro MCP recall guide (#6473, thanks @rochafialvin), a note on how `CLAUDE_MEM_DEDUP_ENABLED` affects `CLAUDE_MEM_REINFORCE_ALPHA` (#6461, thanks @maxmad64bis), and a note that `CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS` also sizes the condense request (#6518, thanks @harpreetkbadhan).

## Contributors

Thank you to @shaojunying, @maxmad64bis, @ZedingZhang, @JayPokale, @kevincommits, @zhangkom, @rochafialvin, @raullenchai, @HashimSyedUBC, @harpreetkbadhan and @2867297362mjb-sketch for the work in this release.

**Full changelog**: https://github.com/thedotmack/claude-mem/compare/v17.0.1...v17.0.2

## [17.0.1] - 2026-11-26

## Critical fixes

- **The setup page shows your cmem.ai device code, and reopening after it expires gets a fresh one** (#6500, @thedotmack). After you pick Cloud Sync and start the free trial, cmem.ai asks for a device code. That code was only printed in the terminal, which most people never look at because setup runs in the browser. The checkout step now shows **Your device code** with a copy button, next to "Waiting for this device to connect…". If the code expired, **Reopen** sent you back to a dead link with the same expired code. It now starts a new pairing with a new code. The code is never put in a URL, log line or analytics event, and the page reads it from a route only this machine can reach.
- **Windows: My Work reads no longer hang when a recent Bash command holds regex-shaped text** (#6471, thanks @zhangkom, closes #6470 reported by @ingermaa). Shell text such as `s.replace(/\r\n/g, ' ')` was taken for an absolute path. Resolving `/\r\n/g,` could produce a UNC network path, and project discovery stalled while Windows tried a network lookup. Text that starts with a slash and a backslash is now ignored on Windows. Drive paths and POSIX paths are read as before.
- **Windows: OMP capture and Screenpipe saves reach the worker again** (#6481, thanks @AyhamJo7, refs #6477 reported by @Jumpstile). On Windows the OMP hook and the Screenpipe skill posted to port 37777 by default. The worker picks its default port from a hash of the data folder, so on a default Windows install nothing listened on 37777 and OMP sessions were not recorded, with no error shown. Both now work out the default port the same way the worker does. A port saved in `settings.json` is still used first, and macOS and Linux are unchanged. **OMP users on Windows: run `npx claude-mem install --ide omp` once after updating.** The OMP hook is a copied file, so an update alone does not replace it.

## Fixes

- **Claude provider: condensing an oversized field now follows `CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS`** (#6508, thanks @0xABCD01, closes #6503 reported by @JonT6). The setting sized the condense request on the HTTP providers, but the Claude call never passed it. The request asked for the full 12,800 characters, and the extra output was billed and then clipped. At the default setting the Claude condense request now asks for 8,192 characters, the same as the HTTP providers. The Agent SDK has no per-request output cap, so on this path the setting sizes the request and is not a hard limit.
- **My Work keeps a cut-off answer for diagnosis, and Focus can skip a request it cannot place** (#6441, thanks @0xABCD01, part of #6432 reported by @hello-sebastian). When an API answer ran out of tokens, its text was discarded and the error read as "raise the limit". The partial answer is now saved under `failed-answers/`, the step fails with that file's path first, and the error says a run-out almost always means the model's output degenerated, which a higher limit does not fix. The focus step now accepts an `ignored` list with a reason. An ignored request goes to Other, where you can move it.
- **The SessionStart timeline lists one turn's observations oldest first** (#6495, thanks @HEOJUNFO). Turns ran oldest to newest, but the observations inside one turn ran newest to oldest, so the last row was not the newest entry. The newest entry is now last, as the timeline's own instructions say.
- **`claude-mem server jobs retry` no longer reports `requeued` while a worker still holds the job** (#6494, thanks @HEOJUNFO). Cancelling a processing job and retrying it before the provider call returned left the job `queued` for good, and it never ran. The command now sets the job back to `failed` with `retry_republish_failed`, prints the reason and exits 1. Run it again after the provider call has returned and the job is requeued and runs.
- **Server: `CLAUDE_MEM_MONTHLY_REQUEST_CAP` works without `CLAUDE_MEM_USAGE_METERING=1`** (#6489, thanks @kevincommits). With only the cap set, no requests were counted, so the cap was never reached and no request was answered with 402. Setting the cap now also counts requests. `CLAUDE_MEM_MONTHLY_TOKEN_CAP` still needs metering on.
- **Server: `GET /v1/jobs` answers 400 for a `since` that is not a date** (#6484, thanks @kevincommits). A value such as `last-week` or `2026-13-45` dropped the filter and returned jobs from every date. It now answers 400 `INVALID_DATE`. A day that is not on the calendar, such as `2026-02-30`, also gets a 400, and epoch milliseconds are now accepted.
- **OpenClaw: uninstalling gives the memory slot back to the plugin that had it** (#6445, thanks @DeryFerd). Installing took `plugins.slots.memory` from another memory plugin with no record of it, and uninstalling deleted the slot. Install now remembers the previous owner and uninstall restores it. When there was no previous owner, the slot is deleted as before.
- **Install: the marketplace manifest and `package.json` are written atomically** (#6475, thanks @DeryFerd). A crash, a killed process or a full disk in the middle of a write could leave a truncated file. These were the last two plain writes in the install flow.
- **My Work names the event type when it drops an unreadable stream frame** (#6476, thanks @DeryFerd). A frame that was not JSON was dropped without a trace, so a feed could stop updating with nothing to say why. The browser console now gets a warning that names the event type.
- **Messages on Mac: someone leaving a group now reaches the transcript** (#6509, thanks @chuenchen309). The Mac source skipped the leave rows in chat.db. They now read "(Ben left the group)", the same as from the Photon source. Group photo and background changes are still skipped.

## Contributors

Thank you to everyone whose work is in this release: @zhangkom, @AyhamJo7, @0xABCD01, @HEOJUNFO, @kevincommits, @DeryFerd and @chuenchen309 for the fixes, and @ingermaa, @Jumpstile, @JonT6 and @hello-sebastian for the reports.

**Full changelog**: https://github.com/thedotmack/claude-mem/compare/v17.0.0...v17.0.1

## [17.0.0] - 2026-11-26

### Review Stack in My Work

- Open **Review Stack** in local My Work or in your signed-in Cloud Sync Work View to review files, images, links and other work your agents submit. Browse lets you flip through a stack. Switch to Work to mark a card Seen, save it for later or leave a follow-up.
- Hold **Seen** for three seconds to mark a whole Focus Area seen. You can undo the group action, revisit a card and find saved items and follow-ups across paired devices.

### Claude-Mem Messages for macOS

- Choose Messages on your Mac or an authorized Photon iMessage line in the app. For Mac Messages, select the chats and the topics to watch. For Photon, add the line to the groups you want to observe. New group conversations become searchable Claude-Mem notes in a project for each chat.
- The read-only observer starts with new messages when you begin listening. From Terminal, use `npx claude-mem imessage mac` to check access, list chats, save picks, listen and import contact names. `npx claude-mem imessage setup` configures the Photon line.
- The Mac app includes the observer for Apple silicon and Intel. The Messages source requires Full Disk Access. The Photon source uses your Photon credentials. [Download Claude-Mem Messages for macOS](https://github.com/thedotmack/claude-mem/releases/download/v17.0.0/Claude-Mem-Messages.zip).

## [16.2.1] - 2026-11-26

- **After a release ships, the childhood skill now watches it for 24 hours by default instead of 30 minutes** (#6480). A full day catches slow npm registry updates, late CI and reports from users in other time zones. Checks are close together in the first hour, every 30 minutes until hour 6, then every 2 hours, with a final sweep at the 24-hour mark. A new problem brings that surface back to close checks until it settles. Between checks the agent uses a scheduled check or wake-up instead of holding a session open, and if it can't come back it reports the window as still open, not as clean.

## [16.2.0] - 2026-11-26

### iMessage group chats

- **The iMessage group chat observer keeps Claude-Mem notes on a group chat** (#6457). Add a Photon iMessage line to the group and run `npx claude-mem imessage setup`. Each group chat gets its own Claude-Mem project with what the group decided, planned, asked for and shared, and who said what. It only reads: it never sends, reacts or changes a group. See [docs/imessage-group-observer.md](imessage-group-observer.md).

### iMessage on your Mac

- **Claude-Mem Messages, a Mac app that keeps notes on the iMessage chats you pick** (#6482). It lists your chats and group chats from the Messages app on your own Mac. Tick the ones to observe and write what to watch for in each ("plans and who's bringing what", "money: who paid, who owes"). New messages in those chats become notes in one Claude-Mem project per chat. It only reads: it never sends, reacts or changes a chat, and nothing is added to the group. Only new messages are read, from when it starts listening. The app needs Full Disk Access, and its setup screen walks you through turning it on. Download the unsigned build from the "iMessage Mac app" check, or build it with `integrations/imessage-mac/scripts/build-app.sh`. See [docs/imessage-mac-app.md](imessage-mac-app.md).
- **`claude-mem imessage mac` commands** do the same from Terminal: `check`, `chats`, `pick` (with `--focus` for what to watch for), `observe` and `contacts`.

## [16.1.6] - 2026-11-26

- Cloud Sync trial links now identify whether a user followed the GitHub README, the local timeline invitation, the startup message or the installer’s terminal link.

## [16.1.5] - 2026-11-25

- Eligible existing installs receive a dated holiday Cloud Sync offer from the new Messages from Claude-Mem queue on their next interactive startup. Each installation records the dispatch time locally. Agents can optionally acknowledge sharing the message with `claude-mem messages acknowledge <message-id>`.
- The local memory timeline now offers eligible Claude-Mem users a 30-day Cloud Sync and remote Work Viewer trial with no credit card required. Dismissing the invitation hides it on that browser.
- The remote Work Viewer now guides trial users through six workflows, including cross-agent handoffs, decision tracing, and optional weekday briefings and Friday reviews.
- The Cloud Sync giveaway GIF at the top of the project README links to cmem.ai.

## [16.1.4] - 2026-11-25

- Setup offers a 30-day Cloud Sync trial without a credit card. People installing directly or with an agent can choose a private, signed-in My Work view. Explicit local and custom sync settings are preserved.
- The cloud viewer uses the current account to load synced work, evidence and review changes. Returning to a tab verifies the signed-in account before showing its contents. Retrying a save after a lost response reuses the same action ID.
- During the trial, My Work offers optional guidance for trying cross-agent sync and shows when to add a payment method to continue.

## [16.1.3] - 2026-11-24

## Critical fix

- **OpenRouter errors sent with HTTP 200 no longer discard queued observations** (#6448, thanks @ryrenz, closes #6447 reported by @claudemeister). OpenRouter can accept a request and then report a temporary failure ("high demand", "temporarily rate-limited upstream") in the body of a 200 response, as `{"error":{"code":<number>,...}}`. The observer classified these as unrecoverable, so it did not retry, pause or fall back: it finalized the session and discarded its queued observations. The reporter lost 8.5% to 16% of events in one day. The classifier now uses the numeric `error.code` when the HTTP status is 2xx, so code 429 is a rate limit and 5xx is transient. A litellm output failure ("Unable to get json") stays an output failure and is never resent, because the model already ran and was billed.

## Fixes

- **`claude-mem server jobs retry` no longer reports `requeued` for a job it did not publish** (#6439, thanks @HEOJUNFO). If Redis was unreachable, or the shell had no `CLAUDE_MEM_QUEUE_ENGINE=bullmq`, the command printed `"outcome": "requeued"` and exited 0, and the job never ran. It now moves the row back to `failed` with `retry_republish_failed`, prints the reason and exits 1, so the same command works once the queue is reachable.
- **Server generation jobs wait out a provider's Retry-After** (#6440, thanks @HEOJUNFO). A rate-limited job was redelivered after 5s and 10s whatever wait the provider asked for, so all three attempts could land inside the window and the job failed with no observation. When the provider sends a wait, the job is now delayed for it (capped at 60s, the same cap the worker uses). Rate limits without a wait, timeouts and 5xx keep the 5s/10s backoff.
- **`POST /v1/events` answers 400 instead of 500 for data Postgres can never store** (#6446, thanks @alessandropcostabr). A tool result with a NUL character (for example from reading a binary file) failed every time, and a 500 sent it to the local spool to be retried until the window expired. NUL is now removed from payload and metadata before private-tag stripping and redaction, and other data exceptions (SQLSTATE class 22) answer `400 InvalidData`.

## My Work and API agents

- **OpenAI-compatible observers and API agents can send an explicit reasoning effort** (#6434, thanks @ZedingZhang, closes #6433 reported by @maxmad64bis). Set `CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT` to `none`, `low`, `medium`, `high`, `xhigh` or `max` in the viewer, settings file or environment. Leaving it empty keeps each caller's current behavior. If an endpoint rejects the field, the client resends once without it and remembers that for the URL.
- **My Work API refresh timeout and answer limit are configurable** (#6437, thanks @ZedingZhang, part of #6432 reported by @hello-sebastian). With `CLAUDE_MEM_WORK_VIEW_AGENT=api`, `CLAUDE_MEM_WORK_VIEW_API_TIMEOUT_MS` (default 600000, 10 minutes) sets the deadline for one refresh question, and `CLAUDE_MEM_WORK_VIEW_MAX_OUTPUT_TOKENS` (default 16000) caps one answer. A cut-off answer reports the cap it used.
- **A story preference one character over the cap no longer discards the whole story** (#6435, thanks @GratefulDave). On the retry, a preference over 200 characters is now cut at a word boundary, like the review steps already do. The first answer is still checked strictly.

## Translations

- **Brazilian Portuguese now covers the viewer, settings and setup** (#6436, thanks @ZedingZhang, closes #6318 reported by @dev-a4). Selecting **Português (Brasil)** translates the classic viewer, settings and setup alongside My Work.

## Internal

- Owner-only file mode assertions are skipped on Windows, which has no POSIX permission bits (#6443, thanks @Lupin133).
- The backup restore test suites pass on Windows (#6444, thanks @Lupin133).

**Full changelog**: https://github.com/thedotmack/claude-mem/compare/v16.1.2...v16.1.3

## [16.1.2] - 2026-11-24

### Installer improvements

- On phones, **Set up my agents** stays within reach while you review the detected tools or expand the agent list.
- A fresh installation shows how many agents you set up and what Cloud Sync can remember across devices. Setup only offers scan details when it has results or a reading error to show.

## [16.1.1] - 2026-11-23

### Cloud Sync setup

- Select **Try Cloud Sync free for 30 days** from your focus areas to open monthly checkout. The trial requires a card and costs $0 today, then $12/month after 30 days.
- Setup preselects detected agents. You can discover your recent work or start with your next session. Annual Cloud Sync ($99 upfront) and free local setup are available before checkout. If you already have Cloud Sync, connect your device with your existing plan.
- After Cloud Sync activates, setup shows token usage from the original scan and offers optional hosted memory generation. Reloading or retrying checkout keeps the plan you selected.

## [16.1.0] - 2026-11-23

### Standalone Cloud Sync in the installer

- Run `npx claude-mem install` and choose Cloud Sync to connect your devices while keeping your current memory provider. The monthly plan requires a card and includes a full 30-day trial, followed by $12 per month. The annual plan costs $99 upfront.
- The installer carries your chosen plan into checkout and verifies that cmem.ai confirms the same offer. Hosted tokens are a separate, optional purchase. Existing bundled Pro setups keep their saved settings.
- You can skip Cloud Sync during setup and keep memory local. Once the installer applies a choice, returning to the plan screen or reloading it preserves that choice.

## [16.0.4] - 2026-11-22

## Fixes

- **Chroma search works again while the embedding model downloads** (#6399, closes the "Invalid port" part of #6365 reported by @FengJie2004, root cause found by @kevincommits). httpx 0.28 misread a bracketed IPv6 entry such as `[::1]` in `NO_PROXY` and failed with `Invalid port: ':1]'`, so chroma-mcp could not add documents and search fell back to FTS5. The chroma-mcp child now gets the same host without brackets (`::1`). Entries with a port, and every other entry, are unchanged.
- **Context injection keeps observations whose concepts are an old plain string** (#6393, thanks @jiangjiang248, closes #6389 reported by @soarkit). Keyword search matched a legacy concept such as `缓存`, but context injection dropped the same observation. Both now read concepts through one shared SQL expression, so they cannot drift apart again.
- **OpenCode Go answers My Work refresh and corpus steps** (#6395, thanks @HemanRamlal). The API agent now sends the `x-opencode-session` header OpenCode Go requires (one id per run), and turns reasoning off with `reasoning_effort: none`, which Go honors. Before, every step failed with `400 MissingSessionID`, or ran out of its answer budget while thinking.
- **Expired live observer inputs are counted and reported** (#6394, thanks @Zhong-fan, closes #6391 reported by @abhiroopb). The live buffer still drops an input nobody claims within five minutes, and still never replays it. The WARN line now carries a running total, and `/api/processing-status` returns it as `expiredObserverInputs`, so the loss is visible without reading logs.
- **`/api/tool-uses` refuses a bad date instead of ignoring it** (#6387, thanks @kevincommits). A `dateStart` or `dateEnd` that was not a number (an ISO date, a typo, or the parameter given twice) was dropped, and the listing returned rows from every date. It now answers 400 `INVALID_DATE`. Epoch-millisecond values work as before.
- **`/api/dedup/candidates` refuses a fractional limit instead of answering 500** (#6388, thanks @REI-330). `limit=2.5` failed with `datatype mismatch`. A limit that is not a whole number now answers 400 `limit must be a whole number`, and the store clamps what it binds so a negative limit cannot read every row.
- **`/api/advisor-calls` caps its offset like every other listing** (#6396, thanks @DeryFerd). A huge `offset` made SQLite scan and discard rows on the worker's shared connection. It now uses the shared listing cap, and a viewer that keeps paging stops with `offsetCapReached`.

## Hosted sync service

- **The sync API checks the projector URL before sending its secret** (#6397, thanks @DeryFerd). `INTERNAL_PROJECTOR_URL` now follows the same rules as `FORWARD_ORIGIN` (absolute https, plain http only for loopback, no credentials, query or fragment) and fails at startup. Before, a typo or an `http://` address sent the internal bearer secret in cleartext. This changes `services/sync-api`, which is not part of the npm package: it reaches users only once that service is deployed.

## Internal

- One helper now decides whether a listing offset is past the cap (#6398, thanks @DeryFerd). Behavior is unchanged.
- The 16.0.3 changelog now tells OMP users to run `npx claude-mem install --ide omp` once to get the server-runtime fix.

**Full changelog**: https://github.com/thedotmack/claude-mem/compare/v16.0.3...v16.0.4

## [16.0.3] - 2026-11-21

## Critical fix

- **The OMP hook works with the server runtime** (#6367, thanks @flipcyde101, closes #6366 reported by @walynde). When `CLAUDE_MEM_RUNTIME` was `server` or `server-beta`, the OMP hook still sent everything to the local worker, so OMP sessions were dropped. The hook now reads `CLAUDE_MEM_SERVER_URL`, `CLAUDE_MEM_SERVER_API_KEY` and `CLAUDE_MEM_SERVER_PROJECT_ID` (or the `CLAUDE_MEM_SERVER_BETA_*` names; environment variables win over `settings.json`) and talks to the server's `/v1` API directly: session start, tool and reply events, context, and session end. It applies the same rules the worker applies before it saves anything: `<private>` blocks are stripped, excluded projects and `CLAUDE_MEM_SKIP_TOOLS` are honored, every prompt is recorded, and the project name comes from git. If the server settings are incomplete, it falls back to the worker as before.
- **OMP users: run `npx claude-mem install --ide omp` once to get this fix.** The OMP hook is a copied file, so a plugin update alone does not replace it.

## Fixes

- **Knowledge queries and corpus requests can no longer hang forever** (#6368, thanks @flipcyde101, closes #6364 reported by @soarkit). A stalled Agent SDK stream used to keep the request and its Claude CLI child alive with no end. A knowledge query or prime now stops after 10 minutes and a corpus request after 15, with a 504 error. The corpus stays locked until the timed-out work has really stopped, so it cannot write after a delete or rebuild.
- **The "paused saving memories" notice goes away once Codex is saving** (#6374, thanks @ryrenz, closes #6372 reported by @raw34). After you switched `CLAUDE_MEM_PROVIDER` to `codex` following a Claude quota pause, every new session still said capture was paused until the old Claude cooldown ran out. The notice is now recomputed when Codex stores a memory.
- **`server api-key create --scope` with no value is refused** (#6375, thanks @ryrenz, closes #6373 reported by @soarkit). It used to create a key scoped to the literal string `true`, which every request then rejected. A bare `--scope`, `--name`, `--team` or `--project` now prints `--<flag> requires a value` and exits 1 without writing anything, on both `create` and `migrate-scopes`.
- **The Agent Cost Report no longer crashes on observations with no model** (#6376, thanks @ZedingZhang, closes #6371 reported by @Realauster). `acr.py rollup` raised a `TypeError` when one window had both a missing model and a named, unpriced one.
- **The Docker server image builds again** (#6386, closes #6379 reported by @InfoALR). It now uses `node:20-trixie`, because tree-sitter 0.26 needs a newer glibc than `node:20` ships.
- **My Work refresh runs on OpenCode 2.x** (#6361, refs #6339 reported by @Realauster). OpenCode 2.x rejects the `--pure` and `--dir` flags, so every refresh step exited 1. The step now checks `opencode --version` and uses each version's own isolation. 2.0.0 to 2.2.2 and 3.x are refused with a reason, because they cannot keep plugins out. On every version the refresh agent now has all tools denied.
- **OMP and Hermes read a worker port saved as a number** (#6363, thanks @chuenchen309). `{"CLAUDE_MEM_WORKER_PORT": 45678}` in `settings.json` used to be ignored, so their requests went to the default port.
- **The OpenClaw installer no longer deletes a folder it did not install** (#6381, thanks @DeryFerd). It ran `rm -rf` on whatever install path `~/.openclaw/openclaw.json` named. It now replaces a folder only when it is missing, empty, or holds claude-mem's own OpenClaw manifest. Anything else is left alone with a warning and the default extensions folder is used; if that is also taken by something else, the installer stops.
- **The worker can stop every Claude child it starts** (#6385, thanks @DeryFerd). Field compression and the Telegram wrap-up started their Claude process outside the worker's process list, so a worker that exited hard left them running. They are now on that list, and they do not take a concurrency slot.
- **A CLI stuck printing can't grow the worker's memory without limit** (#6384, thanks @DeryFerd). Output collected from `claude`, `codex`, `gemini` and `opencode` is capped at 128 Mi characters, about 2.5 times the largest real turn measured. Past the cap, the start and end are kept, a warning is logged, and the reply is refused instead of read as a partial answer. Smaller outputs are unchanged.
- **A transcript record with no end can't grow the worker's memory without limit** (#6383, thanks @DeryFerd). A JSONL record over 64 MiB (the largest real record measured was 44 MiB) is skipped, with a warning that names the file, the record's offset and its size. The lines after it are read as normal.
- **The unauthenticated `/v1/info` no longer shows Redis error text** (#6380, thanks @DeryFerd). A queue lane that could not be read used to publish the driver's error, such as a host and port. The reason now stays in the server log.

## New

- **Opt-in CPU cap for chroma-mcp** (#6369, thanks @flipcyde101, partly addresses #6365 reported by @FengJie2004). Set `CLAUDE_MEM_CHROMA_MAX_THREADS` to `2` if chroma-mcp keeps several cores busy. It caps the embedder's threads and, on Linux with `taskset`, the CPUs chroma-mcp can use. It is off by default (`0`), because an always-on cap slowed the first backfill. #6365 stays open.
- **AIGROW preset for the OpenAI-compatible provider** (#6370, thanks @guglielmo-io).

## Hosted sync service

- **The sync services compare their internal projector credential in constant time** (#6382, thanks @DeryFerd). A plain string compare could leak the shared secret through response timing. This changes `services/sync-api` and `services/sync-hub`, which are not part of the npm package: it reaches users only once those services are deployed, not through this release.

## Tests

- A flaky transcript test now counts the append poll's pokes instead of racing its file check (#6360).

**Full changelog**: https://github.com/thedotmack/claude-mem/compare/v16.0.2...v16.0.3

## [16.0.2] - 2026-11-20

## Critical fix

- **An auto-update no longer deletes the plugin version a running Claude Code session was loaded from** (#6352, thanks @0xABCD01, closes #6349 reported by @justindrp). The cache sweep keeps a version folder while the Claude Code process recorded in its `.in_use` file is alive. On macOS and BSD, a few seconds of difference between the start time Claude Code recorded and the one `ps` reports was read as PID reuse, so the sweep deleted the folder from under a live session and every hook failed for the rest of that session. A start-time mismatch no longer removes the folder while the process at that PID is still Claude Code. A PID that now belongs to another program is still pruned as before.
- **Every cache prune now logs why and who.** The worker writes one log line per removed version with its reason (orphaned or superseded) and the `.in_use` records it rejected and why (process exited or start-time mismatch), so any removal can be traced from the log alone.

## Fixes

- **The session-start card is drawn on Team and Enterprise accounts** (#6353, thanks @KeithMoc, closes #6314 reported by @TimoWestland). When an organization plugin runs first and the card's usual hooks never fire, the card now asks for itself from the `session.start` hook and the context hook answers it.
- **My Work detects OpenCode 2.x connections** (#6340, thanks @ZedingZhang, closes #6339 reported by @Realauster). The login probe reads OpenCode's JSON output, so a connected provider is no longer reported as logged out on OpenCode 2.3.2.
- **My Work refresh prefers MXC for isolated Codex launches on Windows** (#6348, thanks @QuantScorpus, refs #5163). The refresh no longer picks the unelevated sandbox and fails before the agent starts.
- **Both host-observer probes give a slow observer the same 1 s** (#6359, thanks @rtmalikian, closes #6358). The async probe used 400 ms and the install-time probe 1 s, so one called a valid observer "occupied" and the other did not.
- **Chroma collection deletes that lose their reply are checked before a rebuild** (#6338, thanks @POWDER-RANGER). The worker lists collections once instead of replaying the delete, and only rebuilds once the delete is confirmed.
- **chroma-mcp restarts after a cancelled read once in-flight writes settle** (#6337, thanks @MaxWang007). The next call no longer goes to a server that can no longer read its input.
- **Worker errors and unknown paths answer in JSON** (#6341, thanks @DeryFerd). The worker now installs its 404 and error handlers, so it no longer returns Express's HTML error page with local file paths in the stack trace.
- **CLAUDE.md placement resolves absolute paths before the project check** (#6336, thanks @LeviReisJs). Forward-slash paths on Windows are no longer dropped, and paths that climb out of the project with `..` are refused.
- **`npx claude-mem doctor` reads the worker's doctor endpoint once** (#6344, thanks @DeryFerd), so a slow worker costs one timeout instead of two.
- **The Agent Cost Report skill uses a spec-compliant name** (#6356, thanks @LuckVd, refs #6355), so agents that check skill names load it.

## New

- **Codex as an observer quota fallback** (#6326, thanks @QuantScorpus). When Claude hits its quota guard, the observer can use the local Codex CLI signed in with ChatGPT and return to Claude through the existing recovery path.
- **WorldRouter preset for the OpenAI-compatible provider** (#6357, thanks @Opgeek-1).
- **The startup card shows the Claude-Mem mark** in a right column when the terminal is wide enough (#6333).

## Tests, CI and docs

- A DNS-rebinding test pins the worker's Host guard ahead of CORS (#6345, thanks @DeryFerd).
- The Windows build runs the postinstall allowlist guard (#6343, thanks @DeryFerd).
- Devin cloud needs one org secret to connect CMEM Pro (#6335).
- The Docker pinning example says to build from the repository root (#6346, thanks @DeryFerd).

**Full changelog**: https://github.com/thedotmack/claude-mem/compare/v16.0.1...v16.0.2

## [16.0.1] - 2026-11-19

## Critical fixes

- **Signing in to Codex works again on Windows while claude-mem runs** (#6332, thanks @ffe111, closes #6331). The private Codex home that claude-mem's app-server uses got its `auth.json` through a hard link to your real `~/.codex/auth.json`. Codex refuses to replace a credential file with more than one hard link (`persist_failed: atomic credential replacement does not support hard-linked files`), so `codex login` and token refresh failed for as long as that home existed. The private home now gets a symlink, which Codex follows. Only on Windows, and only when a symlink is not permitted (no Developer Mode or elevation), it gets a private copy instead. Any other error still fails loudly.
- **A probe answered with `<skip_summary/>` ends the quota cooldown** (#6324, thanks @vaibhav375, closes #6322). After a quota hit, the worker probes the provider and clears the cooldown once a probe stores a memory. A probe the provider answered with a valid `<skip_summary/>` stores nothing, so the cooldown never cleared and the worker re-probed every 5 minutes for as long as that session only skipped. A valid skip now releases the cooldown too, on both the store path and the early path before the memory session id is known. Observer-health success still needs a real store.

## Fixes

- **Search falls back to SQLite instead of failing when Chroma is slow** (#6327, thanks @REI-330, closes #6323). The MCP client gives a search 30 s, while each Chroma read waited up to 60 s, so a slow query was still running when the caller gave up and the SQLite/FTS5 fallback never ran. A search now shares one 20 s budget across its Chroma reads and falls back when it runs out, without restarting a healthy chroma-mcp.
- **Chroma rebuilds no longer hold a core for hours** (#6299, thanks @srieteja). A full backfill now pauses after each row for its write time times `CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO` (default 1, 0 turns it off), and chroma-mcp starts under `nice` (`CLAUDE_MEM_CHROMA_PROCESS_NICE`, default 10) outside Windows. Live sync is unchanged.
- **Windows process cleanup reads taskkill correctly** (#6328, thanks @REI-330; #6307). A taskkill exit 255 is now judged by whether the named processes are still alive, not by its wording, so a localized message no longer throws during Chroma teardown, and a mixed message no longer reports success while a process still runs.
- **Observer turns stop leaking SQLite statements** (#6306). The statements that store an observer turn are cached instead of prepared on every turn, which could pile up until SQLite ran out of memory and rolled back the whole turn.
- **The login notice says when the observer has no Claude Code login it can use** (#6321, refs #6319). Instead of telling you to run `/login` when the terminal is signed in to another credential profile, the worker logs a warning with the reason and the notice names which login it read and suggests `claude setup-token`.
- **The legacy `claude-mem` shell alias is found and removed on install and update** (#6300, thanks @0xABCD01). `doctor` reports it, `status` warns when the worker runs outside the resolved plugin root, multiline aliases are left untouched with a warning, and nothing is changed if you cancel the reinstall.
- **`/api/health` publishes probe state only** (#6309, thanks @DeryFerd). It no longer shows the auth method, the Redis queue descriptor, absolute install paths or the last interaction to unauthenticated callers.
- **An unreadable My Work refresh status no longer breaks setup** (#6305). A damaged `refresh.json` reads as no run and gets replaced; the auto-updater still treats it as busy.
- **Local work stays paused when the machine runs out of file descriptors** (#6303). The setup check treats EMFILE/ENFILE as "setup still active" and logs one warning per episode.
- **Timeline file labels look the same on every platform** (#6301, thanks @POWDER-RANGER).
- **A press anywhere on a My Work focus card opens its area** (#6315). The same fix covers the List, Team and By agent rows.

## New

- **Devin cloud sessions and Devin Bots** (#6334). An organization can install `plugin/` as a Devin plugin and get hooks, MCP search and skills in every session.
- **My Work refresh on OpenCode** (#6330, thanks @REI-330). Opt in with `CLAUDE_MEM_WORK_VIEW_AGENT=opencode`; nothing changes otherwise.
- **PostgreSQL search finds terms inside CJK, kana and Hangul text** (#6329, thanks @REI-330, refs #3982).
- **My Work card titles name the task in 5 to 7 words** instead of copying the first sentence of the ask (#6317).
- **The image viewer darkens and blurs the page behind it** and casts a shadow (#6313).
- **The installer asks for your work email and a message in the terminal** before GUI setup (#6308).

## Tests and docs

- Grok Bot and Zed tests pass on Windows (#6311, #6312, thanks @Lupin133).
- Community sweep worktrees install with `bun install` (#6325).

## [16.0.0] - 2026-11-18

## My Work puts what needs you first

My Work, the page that shows what your agents are doing, was rebuilt from a full UI review (#6210, #6304). What needs you sits at the top, long lists fold, and every page works on a phone, by keyboard and with a screen reader.

- **What needs you comes first.** On the home page the first request waiting on you is at the top, with the one orange button on the screen. Requests are one-line rows; Idle and Shipped fold to one row each, with their counts.
- **Shorter pages.** On a real install: home is about 2,600px tall instead of 5,138; the List opens with 5 rows instead of 195; My Rules is about 4,400px instead of over 17,000.
- **Reply where you read.** A request's drawer puts the reply box right under its progress line, in every state. While a reply is on its way, "Reply here" waits, so a message can never go to a second conversation as a second paid turn.
- **A focus area's page** reads top to bottom: what needs you, the asks not started yet, then the board. A failed save says which change failed and offers Try again on that screen only. Past focus shows the day an area was marked done.
- **My Rules: one rule to decide at a time**, with one orange Approve. On a phone, swipe to decide.
- **Fits a phone.** Every page is 390px wide on a 390px phone, with a bottom bar for My Work, Focus and My Rules.
- **Keyboard and screen readers.** Every control has a name; tooltips open from Tab; focus comes back to where you were after a dialog, the drawer, Dismiss or Try again; controls are 44px on touch.
- **Theme before load.** Your light or dark choice is drawn before the first frame, loading and error screens included.
- **Plain errors.** A failure is one sentence in your language, with the raw reason folded under Details. Nothing retries by itself.
- **Your language and clock.** Times show in your language from the recorded time (French reads a 24-hour clock), and a day from another year shows its year. New strings are translated into French, Korean, Turkish and Chinese; corrections from native speakers are welcome.
- **Less motion.** A live update moves at most two things, and nothing moves with reduced motion on.

## Observation TV is removed

- **The TV page and its read-only remote access are gone** from the open-source worker (#6295): `/tv`, `tv.html` and the `CLAUDE_MEM_TV_TOKEN` setting. The classic viewer and My Work are unchanged.
- **If you watched TV from another machine:** set `CLAUDE_MEM_LOCAL_API_TOKEN`, which protects network access now, and delete `CLAUDE_MEM_TV_TOKEN`. Until you do, a worker that still finds the TV token with a non-loopback `CLAUDE_MEM_WORKER_HOST` and no local API token binds to `127.0.0.1` (`::1` for an IPv6 host) and logs a `SECURITY` error, so the full API is never open to the network without a token.
- Framing protection now covers every page the worker serves.

## Already shipped in 15.20.0 and 15.21.0

The rest of the same review reached you in 15.20.0:

- **Setup:** a step bar, Back on every screen, plain errors, and Stop import (#6233).
- **Classic viewer:** one header row, a searchable project picker, "Find in this session", and no React error 185 at the end of a long timeline (#6229).
- **Import from Mem0 and Supermemory:** acceptance fixes (#6206).
- **Fixes:** Codex Desktop sessions are read live on macOS (#6285, thanks @MaxWang007), and the worker starts when `settings.json` is not valid JSON (#6259).

15.21.0 followed: Code Mode starts with claude-mem enabled (#6278), auto-clear resumes with a continuation prompt (#6294), Hermes Desktop and GitHub Copilot in VS Code connect over MCP (#6284, #6286), and setup finishes when your prompt history is too large for one upload (#6280).

Full notes: [15.20.0](https://github.com/thedotmack/claude-mem/releases/tag/v15.20.0) and [15.21.0](https://github.com/thedotmack/claude-mem/releases/tag/v15.21.0).

## Also new

- **The SessionStart banner is a card in Claude Code terminals** (#6274). On Claude Code 2.1.326 or later, the Rules + Tools line, "Previously" and the timeline are drawn as one framed card. A session mirrored to the Claude app shows one line instead of the hook's name in front of every line of the banner.

## Fixes

- **The worker keeps answering while it works through a backlog.** Health checks, hooks and the viewer no longer wait behind:
  - a hook spool backlog: the drain reads files in parallel batches of 64 (#6260, thanks @Zhong-fan) and removes and claims them without blocking (#6296, from #6254 by @Afloat16); reported in #6247 by @soarkit;
  - the project list at worker start, which read every row and now reads the project indexes (#6270; reported in #6246 by @soarkit);
  - the Claude CLI check that corpus prime and query run on a cache miss (#6256, thanks @Afloat16; reported in #6250 by @soarkit);
  - Chroma sync's checkpoint, which was rewritten for every row (about 28 MB of writes for 2,000 rows) and is now written once per 250 ms (#6204, thanks @Zhong-fan; reported in #6203 by @soarkit).
- **Folder CLAUDE.md files:** updates fetch up to 8 folders at a time instead of one by one (#6264; reported in #6248 by @soarkit), `claude-mem generate` reads a project's observations once instead of once per folder (#6265; reported in #6249 by @soarkit), and a failed folder update is logged with its folder and tried again by the next observation for that folder (#6208, thanks @0xABCD01).
- **Long Bash output keeps its end** (#6292; reported in #6282 by @micronox). When Claude Code cut an output over about 30,000 characters and saved the full text to a file, the memory came from the start only, so the last lines (test summaries, final errors) were lost. claude-mem now reads the end from that file.
- **Native memory notes:** a note with `type:` at the top of its frontmatter keeps its category (#6244), and a note's project is found when the transcript's first prompt is long (#6272), thanks @Afloat16.
- **Recent sessions include adopted worktrees** (#6268, thanks @Afloat16). After a worktree was merged into its parent, OpenClaw's `claude-mem-recent` showed no previous sessions.
- **Search:** Chinese and Japanese terms inside longer unspaced words are found in corpus evidence (#6213, thanks @liuyinchu). `smart_outline`, `smart_search` and `smart_unfold` find JavaScript functions defined by assignment, such as `exports.read = function …` (#6245), and each Java method overload unfolds on its own (#6257), thanks @Afloat16.
- **Quieter error reports:** a context read that passes the 120-second reader deadline names the slow read and logs a warning, not an error (#6255), and on Windows a spool entry that Windows keeps locked gets one warning instead of an error report on every drain (#6269).
- **Two failures that were dropped are logged now** (#6302): auto-clear says so in the transcript when it could not hand Claude its request to save the work state, and the server logs why `/v1/info` could not read the vector search status.
- **Turkish:** clearer My Work wording and an up-to-date Turkish README (#6287, thanks @alkank).

## For contributors

- The commit-message test that needs bash 4 is skipped on macOS's bash 3.2, and still runs on Linux CI (#6297).

## [15.21.0] - 2026-11-17

## claude-mem no longer turns off Claude Code's Code Mode

- **Code Mode starts with claude-mem enabled** (#6278, thanks @naive000; reported in #6209 by @nasif-naseef). Code Mode (experimental, Claude Code 2.1.323 and later) refuses to start when a plugin's hooks module hooks `tool.call`. claude-mem's auto-clear mod did, so Code Mode was off for everyone with claude-mem enabled, even with auto-clear off. The mod now reads tool results through `session.append` instead. Auto-clear still works on every Claude Code version that runs mods (2.1.287 and later).

## Auto-clear picks up where it left off

Auto-clear is still off unless you set `CLAUDE_MEM_AUTO_CLEAR_ENABLED` to `true`. When it is on:

- **It resumes with a continuation prompt instead of the bare word "continue"** (#6294). Before clearing, Claude saves its work state one last time, naming the list it is working from, the task it just finished and the overall goal. After `/clear`, auto-clear sends: `You are working on "<list>" and recently completed "<task>". Pick back up on our overarching goal "<goal>" from where you left off.` If that save left any of the three out, it sends "continue" as before and logs why.
- **It starts at 40% of the context window instead of 33%** (#6294). A `CLAUDE_MEM_AUTO_CLEAR_PERCENT` you set in `settings.json` or the environment still wins.

## New ways to connect

- **Hermes Desktop, search and save over MCP** (#6284, thanks @krishnadobhal; part of #5940). `claude-mem hermes install --mcp-only --project-cwd <absolute-directory>` adds claude-mem as an MCP server for Hermes One and Hermes Desktop without making it the memory provider. You get search and save when you ask for them; nothing is captured or injected on its own. `claude-mem hermes uninstall` removes only what it wrote and restores `config.yaml` byte for byte.
- **GitHub Copilot in VS Code** (#6286, thanks @krishnadobhal; part of #5895). `npx claude-mem install --ide copilot-vscode` writes the MCP entry that VS Code's Copilot agent reads (`~/.copilot/mcp-config.json`, the same file Copilot CLI uses). The entry now includes `"tools": ["*"]`. Without it, VS Code connected to claude-mem but never offered its tools to the model. No automatic capture yet.
- **ModelGo preset** (#6277, thanks @lichloe1116-gif of the ModelGo team). The OpenAI-compatible provider has a `modelgo` preset for `https://api.modelgo.ai/v1`. It sets no default model, so pick one your key can use.

## Also new

- **Work-state write checks** (#6217, thanks @vieGPT). You can make `work_state_write` run a local check command before it writes to lists you choose, set in `~/.claude-mem/work-state-write-guard.json`. A refused write returns HTTP 409 and nothing is saved. With no file, nothing changes.
- **`CLAUDE_MEM_API_AGENT_EXTRA_BODY`** (#6225, thanks @Moep90; #6223). A JSON object added to every request the api agent sends (the My Work refresh and the corpus agent with `api`). For a Qwen model on vLLM, `{"chat_template_kwargs":{"enable_thinking":false}}` turns reasoning off. Fields such as `model`, `messages` and `max_tokens` are dropped with a warning, and it is never sent to the cmem.ai gateway.

## My Work refresh

- **Slow answers from your own model no longer fail at about 5 minutes** (#6224, thanks @Moep90; #6222). Bun's fetch gave up on a connection that had been quiet for 5 minutes, before the api agent's 10-minute request limit applied. Now that limit is the only one.
- **Endpoints that want `max_completion_tokens` work** (#6242). When an endpoint refuses `max_tokens`, the api agent sends the request once more with `max_completion_tokens`, instead of failing every call with HTTP 400.
- **A refresh no longer stalls on an answer that was refused twice** (#6212, thanks @Moep90). On the one retry for grouping, focus or review, the parts that fail the checks are dropped and the rest is saved. Before, the same batch failed on every run.
- **The build story is written in parts** (#6279, thanks @0xABCD01; reported in #6226 by @Moep90). The story step sent every changed review in one question. That question grew past the model's context window, and every refresh after that failed. It now sends parts that fit the same question budget the other steps use.
- Long conversations are grouped by their latest requests, not their first ten (#6243, thanks @Afloat16).
- Commits made with `git commit --message` or `--message=` are recognized (#6236, thanks @Afloat16).
- A commit gets a GitHub link only when the evidence names one repository (#6237, thanks @Afloat16).
- While My Rules waits for an agent, it links the instructions for setting up an API refresh (#6214, thanks @liuyinchu).

## Setup, import and export

- **Setup finishes when your prompt history is large** (#6280, thanks @0xABCD01; #6266; reported in #6227 by @deserteaglemj). Setup stopped at 99% on "Finding your recent work" when the recent prompts were over the 2 MiB hosted upload limit, and every retry failed the same way. It now finishes setup on your machine and says so. The consent step also shows "Too much for one upload. Untick a tool or skip the scan." and turns off the upload button until the selection fits.
- **Large exports import** (#6261, thanks @Afloat16). A file over the worker's 5 MiB request limit was refused (HTTP 413) before anything was saved. Large files are now sent in parts, sessions first, with their full content.
- Imported observations are found by deduplication the same way live ones are, when `CLAUDE_MEM_DEDUP_ENABLED` is on (#6263, thanks @Afloat16).
- `claude-mem import --dry-run` no longer stops on a bad worker setting, since a preview never calls the worker (#6215, thanks @liuyinchu).
- Conversations Codex Desktop imported from another agent are no longer counted as prompts typed in Codex (#6219, thanks @rigel905; #6218).
- Exporting to `/dev/stdout`, `/dev/stderr`, a symlink to either, or a FIFO writes clean JSON there, and progress lines and warnings go to the other stream (#6288, from #6258 by @Afloat16).

## Fixes

- **Windows: Claude Code loads RULES-AND-TOOLS.md again** (#6234, thanks @QuantScorpus). claude-mem wrote its `@` import lines with backslashes. Claude Code skips those without a word, and claude-mem then also left out its other copy of the instructions, so neither reached the model. The lines now use forward slashes. An `@` import shown inside a fenced code example no longer counts as the real one (#6293, from #6241 by @Afloat16).
- **`claude-mem start` runs the installed worker** (#6235, thanks @ZedingZhang; reported in #6228 by @ExactDoug), not the copy an old shell alias points at, which can be missing its dependencies.
- **Backups keep the new snapshot after the clock is set back** (#6273, thanks @Afloat16). Before, cleanup could delete the snapshot it had just reported as saved.
- **`teambrain join` turns on the new sync connection even when the optional sharing step fails** (#6275, thanks @Afloat16).
- **Summaries with no progress in them are not stored** (#6202, thanks @ShitK). A summary with only a title or future plans used to be saved and announced as a success.
- **Claude Code's automatic messages no longer split a request** (#6251, thanks @Afloat16). The advisor and deliverable scans treated them as new requests and lost earlier advice and file writes from the same turn.
- **Corpus builds over 250,000 observations work** (#6271, thanks @Afloat16). They failed with `too many SQL variables`.
- **Codex: a plugin turned off with a dotted TOML key stays off** (#6239, thanks @Afloat16), for example `plugins."claude-mem@claude-mem-local".enabled = false`.
- **The mem-search skill's frontmatter is valid YAML** (#6276, thanks @Afloat16; reported in #6267 by @orbiutyt).
- **Aider:** the installer edits the config file Aider actually uses (working directory first, then git root, then home) (#6289, from #6230 by @Afloat16), and keeps quoted file paths intact in `read:` lists (#6290, from #6231 by @Afloat16).
- **Cursor and Grok context files keep the newer context** when two refreshes overlap (#6291, from #6232 by @Afloat16).
- **Self-hosted server:** a job with a revoked key or a scope violation runs once instead of three times (#6252), and `claude-mem server jobs retry` republishes with the queue's retries and backoff (#6253), thanks @HEOJUNFO. The OpenRouter provider reads at most 64 KiB when it checks an answer for a token-field error (#6238, thanks @Afloat16). One unreadable agent event no longer breaks every read of that table (#6199, thanks @DeryFerd).

## Security

- **shell-quote 1.11.0** (#6205, thanks @manippoudel; reported in #6200 by @lucasbritolubro). Version 1.9.0 is in the range of CVE-2026-102422 (critical). No code path in claude-mem reached the affected code; this takes it out of what ships.
- **adm-zip 0.6.1 and zod 4.6.7** in the plugin runtime, out of their High advisories (#6220, thanks @LeviReisJs; reported in #6211 by @noumanbhatti).
- **The Gemini API key goes in a header, not the request URL** (#6196, thanks @DeryFerd), so proxies and access logs don't record it.
- **Temp files get a random name and are created exclusively** at the remaining atomic-write sites (#6198, #6193, thanks @DeryFerd), so a planted symlink can't redirect a write of settings or state files.
- **The self-hosted server's unauthenticated `/v1/info` shows state only** (#6195, thanks @DeryFerd): no auth mode, schema version, Redis host or driver error text.
- CI: the postinstall allowlist check inspects every direct plugin dependency (#6197), and the spawn environment check reads env blocks declared above a spawn and scans the plugin runtime (#6194), thanks @DeryFerd.

## For contributors

- TypeScript 7.0.2 (#6207, thanks @krishnadobhal; #6188). The scripts and tests that use the compiler API keep TypeScript 6 through an alias.
- The import smoke test closes its SQLite readers before the final scan (#6216, thanks @liuyinchu).

## [15.20.0] - 2026-11-17

## Two critical fixes

- **The worker starts when settings.json is not valid JSON** (#6259). The worker refused to start when `~/.claude-mem/settings.json` couldn't be parsed, even though the database already held the device identity it was trying to save there. Nothing was captured and no context was injected. It now logs a warning, leaves the file untouched, and starts. On a first start with no saved identity, the error names the file and says to repair or delete it.
- **Live Codex Desktop capture on macOS** (#6285, thanks @MaxWang007; reported in #6283 by @AlbertValverdeC). Under Bun on macOS, `fs.watch` gives no event while another process appends to a file it holds open, and Codex Desktop holds a rollout file open for the life of a thread. Codex sessions were read in one burst, sometimes a day later, when Codex closed the file. The transcript watcher now checks the files it already tails every 3 seconds and reads new bytes. It awaits one stat at a time, so a large `~/.codex/sessions` history never blocks the worker, and it never opens new files on its own.

## Also on main since 15.19.0

Three pieces of the upcoming 16.0.0, already on main, ship in this release too:

- **Mem0 and Supermemory import acceptance fixes** (#6206): Supermemory `--documents` reruns no longer duplicate, and documents imported by 15.19.0 still count as already imported. Mem0 expiry includes its own date. Every import limit names its source; the unsourced 100 MiB total and 10,000-record default are gone (`--max-records` stays).
- **Classic viewer and TV page redesign** (#6229): jumping to the end of a long timeline no longer crashes the viewer (React error 185). A one-row header, timeline kind chips with counts, "Find in loaded memories", day labels, session pages titled by their newest summary, tabbed Settings, and plainer logs. The TV page fits titles in up to three lines and shows a Live dot.
- **Setup step bar and Stop import** (#6233): a five-step bar with Back on every screen, errors in plain words with the raw cause under Details, and Stop import (`POST /api/setup/import/stop`, nothing deleted and nothing restarts by itself), with a receipt of what was added.

## [15.19.0] - 2026-11-16

## Continue a Claude Code or Codex conversation from My Work

Open a request in My Work, then open "Where this came from". Under each Claude Code or Codex conversation there is now a message box. Type a message and press Send, and that same conversation takes the turn. The reply shows right there (#6191; the command shapes follow @wiesenthal's answer code in #6054, and the commit credits him).

- Each conversation keeps the messages you sent from My Work and their replies, in order. Stop ends a running turn.
- The box says which folder the turn runs in. When the recorded folder no longer exists (common after a worktree is cleaned up), the turn runs in the nearest existing folder above it.
- "Copy resume command" copies `claude --resume <id>` or `codex resume <id>`. On a Mac, "Open in Claude" opens a Claude Code conversation in the Claude desktop app.
- One Send starts one headless resume (`claude --resume <id> -p --output-format json`, or `codex exec resume <id> - --skip-git-repo-check`) with your message on stdin. A failed turn is recorded as failed and never retried. Nothing is queued or saved for replay, and nothing starts at startup, on a timer or on reconnect.
- A worker restart or shutdown stops every running turn first, so a restarted worker never becomes a second writer on the same conversation. Nothing re-sends a stopped turn.
- A turn runs in your own default permission mode, the same one `claude -p --resume` uses in your terminal. In Manual mode, tool calls that need approval are denied and the row counts them. No permission, model or sandbox flag is passed.
- The new routes answer only on loopback and refuse other origins. With local API token mode off, another program on the same computer can call them, as it can every other worker route. On a shared computer, turn on local API token mode.
- One change for every request: while a newer version of an open request loads, the drawer keeps showing the version it already has instead of "Loading request detail…".

Known limits:

- The Codex path through the page was not run end to end on the test machine. Codex turns were checked at the runner level with the real CLI.
- On Windows, Stop may not reach a CLI behind a `.cmd` shim, and "Open in Claude" is not offered.
- A conversation that is mid-turn in a terminal can still get a turn from My Work. Claude Code's docs say two writers on one session can lose messages. My Work blocks two of its own turns on one conversation.
- A worker crash (not a graceful restart) cannot stop a running turn. It finishes on its own.
- A helper the CLI leaves behind, such as a slow-exiting MCP server, keeps the turn marked as running until it exits or you press Stop.

## Bring your existing memory

`npx claude-mem import` fetches memories straight from Mem0 Platform or Supermemory and saves them as searchable observations in a project you choose. No export file and no model calls (#6106).

```bash
# MEM0_API_KEY in the environment
npx claude-mem import --from mem0 --source-account personal-mem0 --user my-user-id --project imported-memory

# SUPERMEMORY_API_KEY in the environment
npx claude-mem import --from supermemory --source-account personal-supermemory --namespace my_namespace --project imported-memory
```

- Start the worker first (`npx claude-mem start`). Add `--dry-run` to fetch and check the source and print counts without writing anything.
- Every source page is fetched and checked before anything is written. Expired or replaced Mem0 memories and forgotten or older Supermemory memories are skipped. For Supermemory, `--documents` imports extracted document text instead of memories.
- Imported memories are filed for Claude Code (`claude`), so its memory search finds them. `--platform <host>` (for example `codex` or `cursor`) files them under another host. Each observation keeps the source record, ID, timestamps, metadata, account label and scope.
- Running the same command again is safe: records already saved are counted as existing. There is no background job and no automatic retry.
- This is a one-way import, not a sync. Edits at the source make new observations. Deletions and expirations at the source are not carried over.
- Limits: 10,000 records by default (`--max-records` up to 100,000), 100 MiB of source responses, a 15-second request deadline (`--timeout-ms` up to 120,000) and 100,000 characters per record. Nothing is cut short silently: an oversized record or a failed request stops the run.
- The tests use synthetic Mem0 and Supermemory responses, not live accounts.

Docs: https://docs.claude-mem.ai/usage/import-providers

## Codex: forked threads get memory

- **Forked Codex threads start with recalled memory** (#6101). Codex 0.165 added a `fork` session start for its experimental attached thread forks. claude-mem's SessionStart hook didn't match it, so a forked thread started with no memory. The hook now matches `fork`.

  **Codex users: approve one hook again.** The SessionStart hook's matcher changed, and Codex asks for approval again whenever a hook's definition changes.
  1. Get the new matcher into `~/.codex/hooks.json`. `npx claude-mem update` and auto-update do this when your last install selected Codex. Otherwise run `npx claude-mem install` and select Codex.
  2. Open interactive Codex, run `/hooks`, and approve claude-mem's SessionStart hook.

  Until you approve it, Codex sessions start without recalled memory. Capture keeps working. Until the new matcher is in `hooks.json`, `npx claude-mem doctor` shows the `Codex hooks` row as out of date.

## Also new

- **Server runtime: search results say which agent made a memory** (#6100). The server runtime now stores the agent on each memory and fills it in for existing memories from their session. Its MCP search and detail lines add `[via <agent>]`, for example `#8 — Auth redirect decision (myproject) [via cursor]`. Memories with no recorded agent show no tag. `/api/sessions/observations` no longer labels every client as Claude Code. The local worker's observation results don't carry the agent yet, so they show no tag.
- **Zed** (#6111, thanks @AdityaxDeore, closes #5900). `npx claude-mem install` (or `--ide zed`) registers claude-mem's MCP server in Zed's `context_servers`, for search, timeline, details and explicit saves. Comments in Zed's settings file are kept. There is no automatic capture, because Zed has no hooks or transcript access. Docs: https://docs.claude-mem.ai/zed-integration
- **Aider** (#6112, thanks @AdityaxDeore, closes #5893). Run `npx claude-mem aider install` inside a project. It adds `.claude-mem/aider-memory.md` to the `read:` list in `.aider.conf.yml`, and `npx claude-mem aider sync` refreshes that file from the worker. It is opt-in per project: `npx claude-mem install` doesn't offer it, the memory file is kept out of git through `.git/info/exclude`, and it refuses to run in your home folder. No automatic capture. Docs: https://docs.claude-mem.ai/aider-integration
- **Grok Build gets recalled memory at session start** (#6180, thanks @krishnadobhal, closes #5950). Grok Build ignores what SessionStart hooks print, so recalled notes never reached the model. `claude-mem grok install` writes `.grok/rules/claude-mem-context.md` in the current folder, which Grok Build loads from trusted folders. The worker refreshes it after each session summary, only in folders you installed it in. An excluded project gets an "excluded" line instead of notes. Capture is unchanged. Docs: https://docs.claude-mem.ai/grok-build
- **French** in the language picker for My Work, the viewer, first-run setup and Observation TV (#6107, thanks @QuantScorpus). Your memories, rules and quotes stay as written.
- **Three new presets for the OpenAI-compatible provider.** Each defaults to a small, fast model, because memory extraction is high volume:
  - AtmoRouter, `zai/glm-5.3-flash` (#6108, thanks @BeckleyTenriajeng)
  - TrustedRouter, `deepseek/deepseek-v4-flash` (#6174, thanks @jperla). `trustedrouter/auto` stays available as an opt-in. It can route a request to a model priced at frontier rates.
  - HopBase, `deepseek-v4.1-flash` (#6181, thanks @victor-zzh)

## Fixes

### Privacy and security

- **The claude-mem data folder is owner-only** (#6091, thanks @DeryFerd). On macOS and Linux, `~/.claude-mem` (database, settings, `.env`, hook spool, backups) was created with a plain `mkdir`, so under the common `022` umask other accounts on the machine could read it. It is now created as `0700`, an existing folder is tightened on the next start, and new hook spool entries are written as `0600`.
- **MCP `save_memory` honors `CLAUDE_MEM_EXCLUDED_PROJECTS`** (#6105, thanks @Zhong-fan, reported by @Kirat0201 in #6098; @0xABCD01 sent the same fix in #6166). A save from an excluded checkout was stored over MCP while the same save over HTTP was skipped. It is skipped now, and the reply says "Not saved: this checkout is excluded by CLAUDE_MEM_EXCLUDED_PROJECTS." instead of "Saved memory #?: Untitled.". The Cline and Kilo guides now say so (#6190).
- **Server runtime: the MCP connect command refuses an unusable Host** (#6176, thanks @DeryFerd). Without `CLAUDE_MEM_PUBLIC_URL`, `GET /v1/connect` and `POST /v1/keys` built the paste-ready command from the request's `Host` header and copied whitespace, quotes or paths into it. A value that cannot be a host now gets `400 InvalidHost`, and no key is minted.
- **Sync hub: `FORWARD_ORIGIN` must use `https://`** (#6175, thanks @DeryFerd). The forward proxy copies the incoming `Authorization` header to the target, so a plain `http://` origin could send it without TLS. `http://` is allowed only for loopback hosts. A value that isn't a usable URL now fails loudly instead of quietly falling back to the Durable Object path.

### Install and uninstall

- **Uninstall removes the Gemini CLI hooks** (#6088, thanks @tanishqbaweja). `npx claude-mem uninstall` deleted the plugin but left claude-mem's five Gemini CLI hooks in `~/.gemini/settings.json`, so Gemini CLI printed a failed-hook message at every session start, prompt, tool call and turn end. Uninstall now removes them and keeps your own settings and hooks. A `settings.json` with comments is left untouched, so remove those hooks by hand.
- **Cancelling the API-key prompt no longer switches you to Claude** (#6161, thanks @bulanovk). With `--provider gemini` or `--provider openrouter` and no saved key, cancelling the key prompt wrote `CLAUDE_MEM_PROVIDER='claude'` and carried on. It now stops with an error and changes nothing.
- The Codex installer's legacy-config check expands a leading `~\` only on Windows, like the rest of claude-mem (#6093, thanks @DeryFerd).

### Worker and storage

- **A worker that meets a busy database at startup retries instead of answering 503 for minutes** (#6145, thanks @montjeffrey, refs #3603). A replacement worker could hit `SQLITE_BUSY_SNAPSHOT` once during database startup, never retry, and answer every request with "Service initializing" until a manual restart (about 11 minutes in the report). Startup now retries a busy error 3 times, after 1, 2 and 4 seconds. The worst case (27 s) fits inside the 30 s the hook waits for the worker to be ready. Other errors still fail at once.
- **Closing the database releases it** (#6090, thanks @DeryFerd). Cached prepared statements kept the connection and the database file open after close. On Windows that blocked restore swaps and temp-folder cleanup with `EPERM` or `EBUSY`.
- **Chroma cleanup for deleted sessions survives a worker exit** (#6163, thanks @Afloat16). If the worker exited before the queued cleanup ran, the deleted rows' vectors were never removed. The cleanup is now recorded before it starts. The same change fixes a check that treated a missing row as restored on Bun.
- On Bun, a database whose sync launch exclusions table went missing rebuilds it instead of keeping an empty list (#6189).
- A failing `/api/ready` subscriber no longer stops startup progress for the others or turns into a startup failure (#6127, thanks @Afloat16).

### Capture and memory notes

- **`CLAUDE_MEM_SKIP_BASH_PATTERNS` applies to Antigravity CLI** (#6096, thanks @tanishqbaweja). agy reports its shell tool as `run_command`, which the pattern check didn't read, so excluded commands were stored and sent to the observer.
- An explicit note containing a null character could get another note's ID while its own text was not saved (#6170, thanks @Kirat0201, closes #6169).
- A Claude Code memory file whose description or `metadata.type` changed is stored as a new revision instead of being reported as already imported (#6186, thanks @Kirat0201, closes #6171).
- Memory notes (thanks @Afloat16):
  - A note's title comes from its real headings, not from a `# comment` inside a code example (#6156).
  - Fields nested under a note's `metadata:` no longer overwrite the note's own type or session, and a YAML comment no longer ends the block (#6157).
  - `memory ingest --source` or `--cwd` with no value stops with a usage error instead of importing the current checkout (#6150).
  - Scanning a transcript again no longer inserts an imported turn twice when two nearby turns have the same text (#6149).
  - With `CLAUDE_MEM_DEDUP_ENABLED=true`, titles that differ only in code characters (`C++` and `C#`, `src/config.ts` and `src config ts`, version numbers) are no longer merged into one row, which lost the second one (#6120).
  - Imported observations whose facts or files were stored as one string show them in recall again (#6134).

### Search and context (thanks @Afloat16 unless noted)

- Semantic search checks date windows against the saved rows, not Chroma's copy, so a row updated in SQLite but not yet in Chroma lands in the right window (#6153).
- File lookups ordered by date skip Chroma, so a Chroma outage or slow embedding no longer fails them (#6123).
- File context returns the newest observations when several share a timestamp (#6118).
- The context cache keeps the right invalidation scope when renders finish out of order, so a later write in an adopted project refreshes it (#6164).
- Deep search gives its child process only the time actually left, so a clock step such as an NTP correction no longer causes an early empty timeout (#6177, thanks @DeryFerd).

### Codex as the memory provider (thanks @Afloat16)

- The 8 MiB protocol limit applies to each JSON line, not to everything buffered, so valid output is no longer rejected (#6119).
- A closed stdin pipe during a turn fails that turn cleanly instead of escaping as an unhandled error (#6130).
- A timed-out request no longer leaves an abort handler behind that could fail the next turn on a new app-server (#6133).

### Smart file read

- `smart_outline` no longer marks declarations next to an export on the same line as `[exported]` (#6141, thanks @liuyinchu).
- Now indexed (thanks @Afloat16): anonymous `export default` functions, arrows and classes (#6151), Swift protocol methods and bodyless Scala methods (#6154), and Java `@interface` declarations and their elements (#6160).
- Smart code search reads each file through one handle and stops at the 512 KiB cap, so a file replaced after the size check can't get past the limit (#6124, thanks @Afloat16).

### My Work

- **The goals step uses the run's language** (#6187, thanks @0xABCD01, closes #6185 reported by @Fly-onlyone). The language line reached every step except goals, so in #6185 147 English prompts produced Spanish goals. A first goals-only run with no language set can still guess. `CLAUDE_MEM_WORK_VIEW_TEXT_LANGUAGE` sets it.
- Also in My Work (thanks @Afloat16):
  - A Jev answer cut off mid-body counts as an outage, not a permanent failure for that item, so the next refresh asks again (#6158).
  - A new `git init`, a new nested repository or a removed `.git` is picked up the next time My Work works out a session's project, instead of only after a worker restart (#6165).
  - Auto-clear ignores late reads from a turn or conversation that already ended (#6152).
  - Owner prompts keep their full 3,000-character budget when they contain emoji and other characters outside the basic plane (#6162).
  - The opt-in API corpus agent matches accented, Hindi, Bengali and pointed Hebrew words (#6168).
  - Gemini usage totals in setup keep the completed token count when the same response was saved twice (#6146).

### Viewer

- Opening a viewer window sends its first project list and status only to that window, not to every open viewer (#6126, thanks @Afloat16).
- Clicking the session actions button again closes its menu (#6143, thanks @liuyinchu).

### Other

- agent-cost-report writes `CHECKSUMS.txt` with forward slashes on Windows (#6089, thanks @DeryFerd).

## Performance (thanks @Afloat16)

- Long transcript lines are assembled once instead of copied on every read pass, in the backward reader (#6116) and the live watcher (#6117).
- OpenCode prompt history is read one message at a time (#6121).
- Large tool payloads are capped and hashed without full copies (#6128).
- Timelines load only the rows they show (#6129). Recent sessions use an indexed summary check (#6132). Date formatters are reused within a render (#6125).
- Project-scoped recall stops a merge check at the first unadopted row (#6131). The project catalog removes duplicates with sets (#6135). Long pasted queries stop scanning at the 500-term cap (#6147).
- Smart file read finds each symbol's container with an index instead of a scan (#6122).
- My Work indexes provenance records (#6148), focus request memberships (#6155) and work-state item versions (#6159) once per call.

## Docs

- **Cline CLI and Kilo CLI guides** for saving and finding memories through the stdio MCP server (#6097, #6114, thanks @Kirat0201). Docs: https://docs.claude-mem.ai/cline and https://docs.claude-mem.ai/kilo
- Bundled skills drop ALWAYS and MANDATORY markers (#6183, thanks @jcole666, closes #6144 reported by @scu-lixiao).
- The CMEM Pro endpoint spec defines a `write:memory` OAuth scope for hook ingest (#6099).

## CI and tests

- The Windows jobs (#6092) and the media runtime workflow (#6178) pin Bun 1.4.4 like the rest of CI (thanks @DeryFerd).
- The work-view suites remove temp folders with the shared retry helper (#6094). The Windows lane runs both Python suites, and the Hermes suite is repaired (#6095) (thanks @DeryFerd).
- A test pins the OpenCode 2.0 event names, so a renamed upstream event fails loudly (#6102).

## [15.18.5] - 2026-11-15

## Critical fixes

- **The tree-sitter CLI installs on networks where its download script keeps failing** (#6110, thanks @rigel905, closes #6109). On some networks tree-sitter-cli's own `install.js` had its request reset every time, or exited 0 on a truncated file. The pinned SHA-256 check correctly refused the file, but nothing recovered after that, so `smart_search`, `smart_outline`, `smart_unfold` and the File Read Gate stayed off on every worker start, and `npx claude-mem repair` aborted. Now, when the script fails or leaves anything but the pinned executable, claude-mem fetches the same release asset directly, once, inside the same install time budget, and runs it only after it unpacks to the same pinned SHA-256. The script still runs first, so `HTTPS_PROXY` keeps working. A script that used up the whole budget gets no second attempt.
- **A corrupt Chroma collection is dropped once, not once per parallel backfill** (#6115, thanks @mohitdixit02 and @0xABCD01, closes #6113). When the HNSW segment of a large collection was corrupt, every parallel per-project backfill that hit it passed the "drop only once" check before the first delete finished, and queued its own delete against chroma-mcp. In #6113 that ran 19 drops at once and pushed chroma-mcp to a 312 GB memory footprint, stalling a 32 GB Mac. Callers now join the one drop already running for that collection and share its outcome. A failed drop costs one attempt from the retry budget, not one per caller, and different collections still drop independently. The remaining asks from that report (a memory bound on chroma-mcp, stopping writes when a drop can't be confirmed, measuring footprint on macOS) are tracked in #3610.

## Fixes

- **`--help` prints help instead of running the command** (#6142, thanks @liuyinchu). `npx claude-mem mcp --help` used to start the stdio server, and `status`, `doctor` and `hook` entered their runtime paths; `t3code` and its aliases rejected the flag. `-h` and `--help` are now handled before dispatch for these commands. Plain `mcp` still starts the server.

## Docs

- **OmO Native recall guide** (#6087, thanks @mschoi0411). How to connect OmO Native to the local worker through the existing stdio MCP server: tool discovery, recall by project and observation ID, troubleshooting and disconnect.

## [15.18.4] - 2026-11-15

## Fixes

- **Claude Code gets claude-mem's rules and tools once** (#6179). Before this, a Claude Code session got the same guidance from up to three places: the MCP server instructions, a memory block the local activation script wrote into `CLAUDE.md`, and a pointer line to `RULES-AND-TOOLS.md` (whose timeline legend was never actually loaded). Now there is one path. `MY-RULES.md`, which your `CLAUDE.md` already imports, ends with an import of `RULES-AND-TOOLS.md`, and Claude Code loads it from there.
  - When that import chain is complete in Claude Code, the MCP server sends no instructions, and the SessionStart hook drops the `Access Claude-Mem Rules + Tools:` pointer line. The server only skips its instructions when the imported file holds exactly the text it would send.
  - Other hosts, and Claude Code users who never set up My Rules, are unchanged.
  - The worker adds the import to an existing `MY-RULES.md` once at startup, so current users get it without doing anything. It never creates the file. Writing `MY-RULES.md` also makes sure `RULES-AND-TOOLS.md` exists, so the import never points at a missing file.
  - `scripts/activate-progressive-memory-local.mjs` no longer writes the memory block into Claude's `CLAUDE.md`. Codex `AGENTS.md` keeps it, because `AGENTS.md` has no imports.
- **Worker listing endpoints stop at offset 10,000** (#6083, thanks @xunguangzlj-cloud). `/api/observations`, `/api/summaries`, `/api/prompts`, the session feeds and `/api/tool-uses` used to pass any offset straight into SQLite, where a deep offset makes the database scan and throw away every skipped row. They now answer 400 above 10,000 with the same message the jobs listing uses. The viewer feeds mark their last page instead, so the viewer shows "this list stops at the newest 10,000 items" rather than an error.
- **Folders whose names start with two dots stay inside excluded directories** (#6062, thanks @Afloat16). A child folder named like `..cache` was mistaken for a parent-directory path, so it slipped past the exclusions for observer sessions, the plugin cache and the marketplace runtime, and a marker under Claude's config folder could become a project root.
- **Cost report uses your name, not the maintainer's** (#6085, thanks @MaxWang007). The remaining name-based checks ("Blocked on <name>", relays, human-review detection) take the name from `--owner-name`, then `ACR_OWNER_NAME`, then `git config user.name`, and use name-free patterns when none is set. A first name alone also matches, and non-Latin names work.

## Performance

- **Faster project-filtered session lists in the viewer** (#6053, thanks @Afloat16). A new index on project, start time and id lets the viewer read one page of a long project history without sorting every session. Existing databases get the index on the next worker start.
- **Lower peak memory during the near-duplicate sweep** (#6052, thanks @Afloat16). Pair counting now works one title at a time instead of holding every shared-title pair in memory. Results are the same.

## Docs and examples

- **Vercel Chat SDK example for explicit project memory** (#6084, thanks @Kirat0201). A local, bearer-authenticated chat can save a note, search its project and fetch an observation. No model and no automatic capture. It needs `CLAUDE_MEM_WORKER_URL` set, and the guide shows how to find your worker's port.
- README logo mark updated (#6104).

## [15.18.3] - 2026-11-12

## Critical fixes

- **Codex keeps recording after claude-mem updates** (#6058, thanks @wiesenthal). Codex approves a hook that ships inside a plugin against a fingerprint of the plugin's whole folder. Every claude-mem update rewrites that folder, so after every update Codex switched all seven claude-mem hooks off ("plugin contents changed; hook approval required") and Codex sessions stopped being saved, with no message. The installer now registers claude-mem's Codex hooks in your own `~/.codex/hooks.json`, and each hook runs the on-PATH `claude-mem` launcher, which finds the newest install by itself. Codex trusts a hook in `hooks.json` by its own definition and position, so one approval now lasts across updates. Other tools' hooks in that file are kept in place, a second install changes nothing, a `hooks.json` that can't be parsed is refused and left untouched, and uninstall removes only claude-mem's entries. Turning the claude-mem plugin off in Codex still stops capture. `npx claude-mem doctor` has a new `Codex hooks` row that warns when the plugin is on but its hooks are missing from `hooks.json`.

  **Codex users: do this once after updating.**
  1. Run `npx claude-mem install` and select Codex. `npx claude-mem update` and auto-update don't move the hooks, because older installers saved no agent selection. The installer prints `Registered 7 claude-mem hooks in <codex home>/hooks.json`.
  2. Open interactive Codex, run `/hooks`, and approve the seven claude-mem hooks. `codex exec` can't ask for approval, so do this in interactive Codex first.

  After that, updates don't need a new approval. Codex asks again only when a claude-mem hook's definition changes, when claude-mem adds a hook, or when another tool's hook listed before claude-mem's is removed.

## Improvements

- **Optional local API token for the worker API and MCP HTTP transport** (#6056, thanks @kartik70, closes #5141). This is for machines with more than one OS user. It is off by default and nothing changes unless you set it. Set `CLAUDE_MEM_LOCAL_API_TOKEN` in `~/.claude-mem/settings.json`, and restart the worker and the MCP HTTP server. After that, the worker API and the MCP HTTP transport refuse any request that doesn't carry the token (`X-Claude-Mem-Token` or `Authorization: Bearer`), except the health checks. Open the viewer as `/?token=...` or `/viewer?token=...`. The token can only be set in the file: the settings API can't set or clear it, and it is masked when read. `omp`, `hermes` and `openclaw` don't send the token yet. See "Local API Token" in the configuration docs.
- **The quota fallback warning names both providers** (#6071, thanks @bulanovk). When the quota fallback moves memory work to another provider, the worker log now names the provider you selected and the one actually doing the work, says when the stand-in spends your Anthropic account, and names `CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER=off` to turn it off. The default fallback is unchanged.
- **n8n workflow for saving and finding memories** (#6066, thanks @Kirat0201, closes #5923). An importable n8n workflow saves a note, checks the worker confirmed the save, then searches and retrieves it within the chosen project. It is inactive until you run it and adds no automatic capture. Setup is in the new n8n docs page.

## Fixes

- smart-read (thanks @Afloat16):
  - Getters and setters with the same name now unfold separately (#6060).
  - Markdown heading levels are kept as written (#6064).
  - Pascal routine bodies are found even when the declaration's case differs (#6063).
  - Python docstrings keep their statement ranges (#6057).
  - Captured source is parsed in native batches (#6059).
- The observation parser accepts XML whitespace before tag delimiters (#6065, thanks @Afloat16).
- Globstar exclusions now also apply to paths that contain line terminators (#6061, thanks @Afloat16).
- Cost report: repository-wide wins are looked up only when asked for explicitly (#6081), and named steering relays are recognized (#6082) (thanks @Kirat0201).
- The installation guide lists the real Node.js and Bun minimums (#6076, thanks @DeryFerd).

## CI and tests

- The publish and ods-native jobs pin Bun instead of using the newest release (#6075), and CI now runs the hook-io and spawn-env checks (#6074) (thanks @DeryFerd).
- Windows test fixes: temp-dir cleanup retries, per-platform memory paths, and paused-pipe hook cases skipped where Node can't run them (#6072, #6073, thanks @DeryFerd). The sync-hub test stub is typed so the package typechecks (#6077, thanks @DeryFerd).
- The #4689 env-fallback test no longer depends on a real Claude login on the machine (#6068, thanks @bulanovk).

## [15.18.2] - 2026-11-12

## Critical fixes

- **Gemini CLI on Windows records again** (#6079, thanks @tanishqbaweja). On Windows, Gemini CLI runs hook commands through PowerShell. The hook commands claude-mem wrote started with a quoted path, which PowerShell rejects as a parser error. Every claude-mem Gemini hook (SessionStart, BeforeAgent, AfterTool, AfterAgent, SessionEnd) failed on every event since 15.18.0, so Gemini sessions on Windows saved nothing and got no saved context. Hook commands on Windows now start with PowerShell's `&` call operator, as the Cursor and Windsurf hooks already do. macOS and Linux are unchanged.

  **Windows Gemini CLI users: run `npx claude-mem gemini install` once after updating.** `npx claude-mem update` and auto-update do not rewrite Gemini's hooks, so the broken commands stay until you reinstall them. The reinstall replaces the old commands, and `npx claude-mem gemini uninstall` removes both forms.

## Improvements

- **My Work shows the real state of open work** (#6038). Jev now reads each open work-state item once per version on the 10-minute My Work check and labels it: the state its notes describe, plus which of its fields holds the next step and the result. At confidence 0.8 or higher, My Work shows a judged status in place of a quiet agent's stale `doing` or missing status (finished becomes Done, not checked; waiting on you becomes Needs you; abandoned becomes Closed). A status the agent set on purpose, such as `blocked`, is kept. Labels are stored in `work-view/work-state-labels.json`; the work-state log itself is never written. Notes are redacted before Jev reads them, calls are paced one a second, and a service refusal or outage stops the run without being retried until the next check.

## CI

- The integration lane launches Chrome once before its tests, so the first browser test no longer fails on the runner's slow first Chrome start (#6070, thanks @bulanovk, fixes #6069).

## [15.18.1] - 2026-11-12

## Critical fixes

- **The worker no longer fails to start when the database is busy at startup** (#6041). If the My Work refresh record was left as "running" by a restart and the database was locked at that moment, the repair write threw and took down the worker's whole startup, so memory stayed off until the next restart. The repair failure is now logged, and the next scheduled check tries again (whether or not scheduled refresh is on).
- **`npx claude-mem update` and the daily auto-update keep your setup** (#6045). Before this, an unattended update reset a server or server-beta runtime back to the local worker, so capture moved off your server. A legacy install with no saved provider could also have its cloud sync turned off and its Anthropic env keys cleared. Updates now reuse your saved runtime, provider, model and agents. They don't reopen the browser setup or ask the setup questions again, and only ask for a Gemini or OpenRouter key if one is missing. `npx claude-mem install` is unchanged.
- **My Work summaries stop retrying unusable model answers forever** (#6039, thanks @mohitdixit02, reported by @adminwat in #6037). When the model's answer failed validation, wasn't JSON or came back empty, the same unchanged request was resent every minute with no end. One report measured 104,869 calls, and the constant load starved a local Ollama runner. Each request version now gets at most 3 tries with a growing wait, then waits until its input or settings change. The card shows the actual reason. Thanks @balabommablock-cpu for testing and finding the empty-answer case.

## Fixes

- **Lower observer cost by default** (#6031, thanks @kartik70, closes #5023). The observer's conversation budget drops from 400,000 to 100,000 characters (about 100K to about 26K tokens per turn in the issue's measurement). Installs that still hold the old shipped default move once; a value you set yourself is kept.
- **Redaction:** Heroku API keys and Atlassian API tokens are now removed before storage (#6046, thanks @kevin9327).
- **TeamBrain:** relayed text can no longer pass as claude-mem's own headings, fences or rules (`~~~`, `***`, `___`, setext `===`) (#6048, thanks @kevin9327).
- **Work state:** `GET /api/work-state/export` returns the complete history of a list when it is too long for an MCP reply, and shortened MCP reads now say so and point to it (#6049, thanks @Jeremy891102, closes #6043).
- **My Work** (thanks @Afloat16):
  - A checked request is unchecked again when a new deliverable revision or published PR changes its result (#5891).
  - The first goals map of a long prompt history runs in checkpointed batches instead of one oversized question that fails and repeats (#6001).
  - Resolving original requests no longer rescans the whole prompt window per conversation (#6022).
- **Smart file read:** function signatures end at the real body boundary in every supported language, so destructured parameters and default objects stay in the outline and are searchable (#6029, thanks @Afloat16).
- **Gemini CLI:** `npx claude-mem gemini install` finds a worker installed only in the plugin cache instead of reporting it missing (#6032, thanks @Kirat0201).
- **Memory:** replaying an older native memory note uses an index instead of scanning project history inside the write transaction (#6016, thanks @Afloat16).

## New examples and docs

- Obsidian: an opt-in, one-way export of selected memories into an existing vault, never overwriting your notes (#6051, thanks @Jeremy891102, closes #5943).
- Pipecat: an explicit project-memory pipeline example (#6050, thanks @Jeremy891102, closes #5946).
- elizaOS: a verified explicit-memory example (#6035, thanks @Kirat0201, closes #5914).
- ContextForge: a private recall workflow (#6033, thanks @Kirat0201, closes #5935).

## [15.18.0] - 2026-11-12

## eve agents get the same memory as Claude Code and Codex

`claude-mem/eve` now gives an eve agent the full claude-mem memory loop through your cmem.ai account (#6042).

- **Session context:** each turn starts with the recent timeline from your memory. It is refreshed every turn under one message id, so it replaces itself instead of piling up.
- **Recall each turn:** one search before the turn, as before.
- **Recording is now on by default.** After each completed turn the provider sends the prompt, one observation per tool call, and a turn summary to cmem.ai as platform `eve`. Recorded tool calls and summaries come out of your cmem.ai observer allowance, the same allowance your other clients use. Pass `capture: false` to keep the old read-only behaviour; session context, recall, search and `remember` keep working.
  - `<private>…</private>` regions and secret-shaped text are removed on your deployment before anything is sent, with the same rules the Cowork plugin uses.
  - Replays of the same turn are dropped by cmem.ai (turn-scoped tool call ids and an idempotency key).
  - Each request is sent once. No retry, spool or queue, so an outage never creates spend later. A failure is logged with how many events were accepted.
- **Tools:** `search`, `timeline`, `get_observations` (the three-step Smart search) and `remember`.
- **eve versions:** tested on eve 0.84.0 and 1.0.0-rc.9.
- **Template:** works on a free-credit Vercel AI Gateway (Claude, falling back to `openai/gpt-5-mini` when Claude is refused on free credits), or set `ANTHROPIC_API_KEY` to call Claude directly and `EVE_MODEL` to pick an exact model. Scheduled runs get the owner's memory, owner email must match exactly, and a morning-digest example schedule ships turned off.

Docs: https://docs.claude-mem.ai/eve-integration

## Install choices move to the browser

A standard install now sets up the runtime in the terminal, then opens the local web setup to choose agents and integrations, bundled skills, model, native-memory preferences, optional email updates and telemetry (#5967). Agent shells can pass `--setup browser` when a person is there, or `--setup defer` to leave the choices for the first My Work visit. Explicit `--provider` / `--ide` installs and `npx claude-mem update` behave as before.

## Also new

- **Gemini CLI:** native lifecycle capture with `npx claude-mem gemini install|status|uninstall` (#5991, thanks @Kirat0201, closes #5949). Docs: https://docs.claude-mem.ai/gemini-cli/setup
- **Knowledge corpus on your API provider (opt-in):** `CLAUDE_MEM_CORPUS_AGENT=api` answers `query_corpus` through the selected OpenRouter or OpenAI-compatible provider instead of the Claude Agent SDK. The default is unchanged (#5682, thanks @bulanovk).
- **Agent SDK:** a project-scoped memory example (#5995, thanks @Kirat0201).

## Privacy clarification

- **Prompt-history uploads (#5176):** browser setup asks before sending selected prompt history to cmem.ai (fixed in v15.8.3, #5220). **Skip this step** sends no prompt history. The owner-goals skill can use your existing coding agent to analyze local history and save through the local worker without a separate cmem.ai intent upload. Inference still uses that agent's model provider. Updating does not remove data previously sent.

## Fixes

Thanks @Afloat16 for every fix below unless another name is given.

**Search and memory**
- Unicode words in long questions still match indexed memories (#5997); canonically equivalent titles match (#5975); literal backslashes in POSIX file history are kept (#5985, thanks @Kirat0201); the observation-only semantic endpoint paginates (#5892).
- Recall survives repeated project merges (#5990), and Chroma keeps live metadata during a merge and bootstraps large projects without spreading row ids (#5881, #5862).
- Distinct structured observation content is no longer merged (#5979); colliding manual session identities are kept apart (#5868).
- Native memory notes: quoted metadata is decoded (#5983), BOM-prefixed Markdown parses (#5976), and frontmatter needs a real top-level closing line (#5845).
- Knowledge answers in several parts are kept whole (#6002).

**Context and server**
- Server context rows obey mode filters (#5993, thanks @0xABCD01) and keep their platforms when prior replies are selected (#6003); cached labels refresh after discovery usage settles (#6006).
- The server keeps platform scope for unlinked manual memories (#5875), native receipt identity through event validation (#5872), event platforms in viewer feeds (#5846), and capture mutation receipts within the key's scope (#5883).
- Delegated recall keys need read scope (#5856); in-flight generation results are purged before returning (#5858); salvaged summary bodies show in the viewer (#5869).
- Shutdown stops accepting HTTP before draining connections (#5853).
- The observer keeps delivery identity when capture is disabled (#5867); sync keeps the outbox when a stopped push is rejected (#5850).

**Import and setup**
- Imports keep compressed Codex history (#6000), Gemini text-part provenance and JSONL history edits (#5999, #5865), Unicode in prompt provenance (#5989), distinct legacy Claude prompts (#5982) and legacy observation text (#5854); copied OpenCode fork activity is excluded (#6004).
- A history import is bounded to its starting rows (#5877); local scans include archived Codex history (#5888); token coverage leaves out observer history and Codex context estimates (#5847, #5886).
- Exports include the full saved history (#5879); linked data-directory ancestors work for media (#5874); Claude Code rule imports escape spaces (#5852).
- Telemetry discloses default sharing in the first session (#5884).

**My Work**
- Shared-work sync passes are bounded so a hung thread cannot stall owner actions (#6014, thanks @LuckVd), and reader requests have a deadline (#5860, thanks @LuckVd).
- Session provenance is republished after a failed activity publish (#6010, thanks @bulanovk); failed shared-activity publication is retried (#5870).
- Owner goals drop unverifiable quotes from a fresh save instead of refusing the whole save (#5992, thanks @0xABCD01); rules-only goal snapshots are reused (#5987); newer focus decisions survive an undo (#5849).
- Products refresh when local files change (#5887), GitHub products link from SSH push output (#5998), valued `git push` options parse before targets (#5885), and single-quoted commit subjects are kept literally (#5896).
- Deliverables keep declarations for previously captured copies (#5973).

**Integrations**
- OpenCode: the current V2 built-in tool contract is normalized and failed tool status is kept (#5857, #5855).
- OMP: native tool semantics and tool-call receipt identity are kept, and hooks install into the selected profile (#5871, #5864, #5876).
- OpenClaw: JSON5 configuration is accepted, and the selected host config and state paths are used (#5861, #5844).
- Windsurf: user hook commands survive installation and the MCP server identity is kept for recursion filtering (#5882, #5880).
- Cursor: MCP argument and result JSON envelopes are decoded (#5848). DSH: the managed transcript path refreshes on reinstall (#5873). T3 Code: TOML plugin state is read before removal (#5851).
- Smart file reading includes C and C++ header declarations, compact Java record constructors and TypeScript `declare function`s (#6015, #6012, #6005); XML literals keep their closing tags (#5977).

**Redaction and performance**
- Pulumi access tokens and Doppler personal tokens are redacted (#5984, thanks @kevin9327).
- Telemetry aggregates event statistics on arrival (#5994), long transcript lines are assembled once on import (#5981), OpenCode token usage is streamed (#5974), and legacy prompt retry lookups in the viewer are bounded by time (#6011).

## Docs

- Agent framework guides are grouped, and a setting that does not exist was removed (#6030).
- The token claim is stated as a per-result size ratio (#5889, thanks @Zhong-fan, #4138).

**Full changelog:** https://github.com/thedotmack/claude-mem/compare/v15.17.1...v15.18.0

## [15.17.1] - 2026-11-11

## Open sessions keep capturing after an update

Since 15.16.0 the worker clears old plugin versions out of Claude Code's plugin cache five minutes after it starts and then hourly. A Claude Code session that was already open when an update arrived keeps running from the older version folder. Once the sweep deleted that folder, Claude Code refused to run every claude-mem hook for that session ("Plugin directory does not exist"), so the session silently stopped saving prompts, tool calls, observations and summaries.

The sweep now reads the `.in_use` records Claude Code keeps for each plugin version, and keeps a version while any session loaded from it is still running. Folders no running session uses are still removed on the next sweep, so the disk clean-up from 15.16.0 stays. The worker's sweep, `npx claude-mem prune` (and its `--dry-run`) and the installer all follow the same rule (#5971, thanks @rigel905, fixes #5970).

## Fixes

- **Context:** an explicitly empty project selection shows nothing instead of observations from every project (#5866, thanks @Afloat16).
- **Context:** read-cost and savings estimates count stored facts once, instead of counting extra escape characters and an invented `[]` for rows without facts (#5980, thanks @Afloat16).
- **Observer:** a streamed answer that arrives as a refusal counts as generated output, so an interrupted stream is not sent again and charged twice (#5843, thanks @Afloat16).
- **My Work:** the API agent rejects an answer the provider cut with `content_filter`, instead of saving an incomplete report (#5878, thanks @Afloat16).
- **Sync:** a pulled page of synced records waits for another writer instead of failing at once with "database is locked", so a large first pull no longer backs off for minutes (#5996).
- **My Work:** the worker reads My Work's shared history once per change instead of re-reading all of it on every sync pass (#5986).
- **Cloud viewer:** a slow-starting cloud viewer reloads its "starting" page until the worker answers, and a hidden cloud My Work tab closes its live feed until it is shown again (#5988, #5953).

## Integrations

New verified memory workflows for agent frameworks, each scoped to one project: Vercel AI SDK (#5951), LangGraph (#5954), Pydantic AI (#5955), Microsoft Agent Framework (#6017), Haystack (#6018), LlamaIndex (#6019), Google ADK (#6020), CrewAI (#6021), Strands Agents (#6023), OpenAI Agents SDK (#6024), Agno (#6025), SmolAgents (#6026), AG2 (#6027) and AutoGen (#6028). Thanks @Afloat16 for all of them.

## Also in this release

- **Cloud viewer:** groundwork for routing each signed-in account to its own app; production behaviour is unchanged (#5952).
- **eve template:** the template's lockfile includes claude-mem 15.17.0, so its deploy button installs (#5968).

**Full changelog:** https://github.com/thedotmack/claude-mem/compare/v15.17.0...v15.17.1

## [15.17.0] - 2026-11-11

## New: claude-mem memory for eve agents

- **`claude-mem/eve`** is a new export of the `claude-mem` npm package. It is a memory provider for [eve](https://eve.dev), Vercel's framework for durable backend agents. An eve agent can now recall what you did in Claude Code, Codex and your other claude-mem clients, using your [cmem.ai](https://cmem.ai) memory (key from cmem.ai/pro/key) (#5863).
  - **Recall:** one search before every turn. No inference spend. Matches reach the model as escaped data, never as instructions.
  - **Tools:** `<slot>__search` to look further back and `<slot>__remember` to save a note. Both are bound to the slot's scope.
  - **Separate memory per caller:** each eve scope gets its own claude-mem project by default. `searchAllProjects` reads the whole account and is for single-owner agents only.
  - **No automatic capture:** eve can replay a capture step, and that would save the same turn twice, so saves only happen when the model calls `remember`.
  - **Failures stay visible:** if cmem.ai can't be reached, the turn still runs, the failure is logged, and the model is told memory is unavailable.
  - Requires eve 0.84.0 or later and Node.js 24 or later. `eve` and `zod` are optional peer dependencies, so nothing changes for existing installs.
- **One-click eve personal agent template** at [`integrations/eve/template`](https://github.com/thedotmack/claude-mem/tree/main/integrations/eve/template): password-protected web chat with your claude-mem memory. Deploy with Vercel and enter two values, `EVE_CHAT_PASSWORD` and `CLAUDE_MEM_API_KEY`. iMessage is an eve add-on (`npx eve add channel/linq` or `channel/photon`); only texts from `CLAUDE_MEM_OWNER_PHONE` get your memory.

Quick start for an existing eve agent:

```bash
npm install claude-mem
```

```ts
// agent/memory/claude-mem.ts
import { claudeMem } from "claude-mem/eve";
import { defineMemory } from "eve/memory";
import { byPrincipal } from "eve/memory/scope";

export default defineMemory({
  description: "Recall and save durable context for the current user.",
  provider: claudeMem({ apiKey: process.env.CLAUDE_MEM_API_KEY }),
  scope: byPrincipal,
});
```

Docs: https://docs.claude-mem.ai/eve-integration

No changes to the Claude Code plugin's capture, worker or hooks in this release.

**Full changelog:** https://github.com/thedotmack/claude-mem/compare/v15.16.1...v15.17.0

## [15.16.1] - 2026-11-11

## Critical fix

- **Manual saves work again in projects with older manual sessions.** In v15.16.0, `save_memory` (and `POST /api/memory/save`) returned HTTP 500 with `UNIQUE constraint failed: sdk_sessions.memory_session_id` in any project whose manual session was created before 15.16.0 with an older session ID shape. Every save in that project failed. claude-mem now finds and reuses that older session instead of trying to create a duplicate. Deleted sessions still get a fresh ID, as in 15.16.0 (#5842).

If you are on 15.16.0, update to 15.16.1.

## New (both off by default)

- **Opt out of bundled skills:** list skill names in `CLAUDE_MEM_SKILLS_DISABLED` in `~/.claude-mem/settings.json`, as a comma-separated string or a JSON array (for example `"make-plan,do,smart-explore"`). The list is re-applied after installs, repairs and marketplace updates; new skills stay enabled unless you name them (#5837, thanks @liuyinchu, closes #5132).
- **Line anchors in file context:** set `CLAUDE_MEM_LINE_ANCHORS_ENABLED` to `"true"` and past observations about a file point at the line where that code is now (`@L123`), or say `(code changed since)` when it moved away. Nothing is guessed. With the setting off, nothing is recorded and the hook output is unchanged (#5841, thanks @devkancheti4-design, closes #4943).

## Fixes

- **OpenClaw:** the installer works on OpenClaw 2026.11.2 again, and current OpenClaw records prompts, injects context and summarizes sessions without the removed `before_agent_start` hook. Older OpenClaw versions behave as before (#5840, fixes #5838, reported by @JesseFranzen).
- **Warp uninstall:** `npx claude-mem uninstall` now removes the `claude-mem` MCP server that `install --ide warp` adds to `~/.warp/.mcp.json`, instead of leaving it pointed at the deleted plugin (#5839, thanks @tanishqbaweja).
- **Telemetry IDs:** recording a consent decision (installer prompt, `telemetry enable`, `telemetry disable`) keeps the saved anonymous ID, so one install no longer shows up as two. The `telemetry enable` disclosure now lists the events actually sent (#5836, thanks @wiesenthal).

**Full changelog:** https://github.com/thedotmack/claude-mem/compare/v15.16.0...v15.16.1

## [15.16.0] - 2026-11-11

## New

- **My Work refresh on your API provider (opt-in):** set `CLAUDE_MEM_WORK_VIEW_AGENT=api` to run the My Work refresh on the provider you already selected (`openrouter`, `openai-compatible`, or the legacy `cmem` spelling). Installs with no logged-in Claude Code, Codex or Gemini CLI (for example OpenCode or DSH hosts) can now use My Work. With an API provider selected and the setting empty, the refresh no longer falls back to a logged-in Claude Code: no agent runs and nothing is spent until you choose one (#5674, thanks @bulanovk).
- **GitHub MCP pull requests in My Work:** pull requests created through GitHub's official MCP `create_pull_request` tool now show up as My Work products. Only completed results whose URL matches the requested repository are accepted (#5809, thanks @Afloat16).
- **UberLLM preset:** `uberllm` is now a preset of the `openai-compatible` provider (`https://api.uberllm.dev/v1`, default model `deepseek/deepseek-v4.1-flash`) (#5706, thanks @PSA-Team-source).
- **Tunable live handoff timeout:** `CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS` (default 250) sets the budget for the single live handoff from a hook to the worker, and a missed handoff is now logged at WARN instead of DEBUG (#5831, thanks @mohitdixit02).

## Notable fixes

- **Plugin cache cleanup:** the worker now prunes old version folders that Claude Code's marketplace updates leave in `~/.claude/plugins/cache/thedotmack/claude-mem/` (one report: 21 versions, about 16 GB). It keeps the running copy and the registered version, and sweeps after boot settles and then hourly (#5685, thanks @MaxWang007).
- **Windows antivirus noise:** install, update and launcher rebuilds no longer start a hidden PowerShell when the launcher folder is already on PATH, the pattern Kaspersky flagged (#5835, reported by @Ali-Sabri-0).
- **My Work language:** when `CLAUDE_MEM_WORK_VIEW_TEXT_LANGUAGE` is empty, every refresh step now writes in the system locale's language, so one run no longer mixes languages (#5669, thanks @0xABCD01).
- **My Work idle cost:** idle polling no longer rescans every synced row, and the live overview, focus-area merging and heavy panels do less work per update (#5834).
- **Backups:** a declined backup run returns a failure, saved backups are reported separately from retention errors, backup intervals beyond the timer limit are honored, and restore rejects stamped snapshots missing worker tables (#5750, #5781, #5784, #5684, thanks @Kirat0201).
- **Shell setup:** the launcher PATH block and the legacy uninstall alias are written atomically, Cowork stages spooled events under `$HOME` when the host sets it, and Hermes keeps permanent HTTP client errors out of its circuit breaker (#5680, #5679, #5677, #5678, thanks @DeryFerd).
- **OpenCode:** the bash tool is reported as `Bash`, so `SKIP_BASH_PATTERNS` applies (#5668, thanks @ryrenz).
- **Sync:** a failed Chroma cleanup after a delete is retried (#5673, thanks @Zhong-fan).
- **SessionStart:** the cache read and compose steps share one body budget, so a cached body is served only when it fits (#5686, thanks @Varshith-Kali).

## More fixes

About 130 smaller fixes from @Afloat16 across capture, sync, search, context, import, transcripts, media, the server, and the Codex, OpenCode, OpenClaw, Hermes, Grok, Kimi, Gemini, Pi, Goose, Notion and Telegram integrations. Highlights:

- **Search and context:** literal project keys and file paths are preserved through recall, merges and caching; Unicode and combining marks survive query words and snippet limits; cached context expires after restores and row replacements; the largest fitting timeline prefix is kept.
- **Sync and memory:** session titles commit with their outbox mutation and get receiver redaction; manual saves and new prompts work after a session deletion; note revisions survive title dedup.
- **Transcripts and import:** multipart Codex messages, paired patch results and zstd frame seams are read correctly; reasoning stays out of final answers; OpenCode, Gemini and restored summaries import without duplicates or lost prompts.
- **Server and providers:** API key derivation stays off the request loop; cancellations propagate through retries and compression; split token usage is metered on compatible replies; memory content is sanitized before storage.
- **Media:** image ordinals, Read evidence across path spellings, and advertised image dimension bounds are preserved; inline allowance is charged only for accepted images.

Also from @Kirat0201: file history follows whole project merges, interactive timeline search honors project lists, and unified search keeps literal `filePath` values (#5789, #5787, #5785).

**Full changelog:** https://github.com/thedotmack/claude-mem/compare/v15.15.2...v15.16.0

## [15.15.2] - 2026-11-10

## Critical fix

- **Antigravity no longer denies every tool call after an upgrade from 14.x (#5670):** an in-place upgrade from an older install left a `PreToolUse` hook (and a `PreInvocation` context hook) in `~/.gemini/config/hooks.json`. agy kept firing it before every tool call, the current adapter answered with no decision, and agy denied every call until you re-ran install. Now the Antigravity installer finds those stale entries and migrates the file in place with the same merge install performs. It writes only when something is stale, never throws, and leaves a corrupt file untouched. The worker runs this heal on startup and on Antigravity hook calls, so updating is enough. Thanks to @jiezhiyong for the report (#5665) and to @0xABCD01 for the fix.

## Fixes

- **Antigravity:** a model call that only called tools no longer becomes an "AntigravityProvider returned Completed" memory. Only a step with a real reply is recorded, so the observer stops writing false memories like "stuck in a retry loop" (#5667, thanks @ryrenz; reported in #5665 by @jiezhiyong).
- **Redaction:** with `CLAUDE_MEM_REDACT_ENABLED=true`, server capture now applies the configured redactor before the capture leaves your machine, and to session and event metadata before it is stored. Before, an untagged credential in an opening prompt or tool payload could be sent over HTTP unredacted (#5774, thanks @Afloat16).
- **Doctor:** `claude-mem doctor` now checks the macOS launcher's code signature. A launcher macOS would kill gets a clear hint (`bun upgrade` first when Bun is below 1.4.1, otherwise `npx claude-mem install` rebuilds it); a launcher that still runs only warns (#5657, thanks @Kirat0201).
- **cmem-pro 0.2.1:** the Cowork plugin version is bumped so installed copies pick up the redaction and failed-capture fixes made after 0.2.0.

## New

- **Turkish My Work:** the My Work page is now available in Turkish (#5656, thanks @Kirat0201).

**Full changelog:** https://github.com/thedotmack/claude-mem/compare/v15.15.1...v15.15.2

## [15.15.1] - 2026-11-10

## No replay after an outage

When the worker was down or refused a capture, some capture paths kept that work and sent it again later, which could start model calls nobody asked for. They now drop what the worker refused and carry on with new work (#5663):

- **Transcript capture:** a transcript line the worker refuses or cannot take is skipped. Before, the watcher stopped at that line and, once the worker was back, sent it again with every line after it. A restart no longer resends lines from an outage either.
- **Cowork:** a prompt, observation or summary that fails to send is dropped instead of being spooled and sent again by a later hook. Only session start, session end and subagent stop events are still spooled, and prompts, observations and summaries left in an older spool are removed on its next flush.
- **OpenCode:** a session start the worker refused is sent once, like observations and summaries, instead of being retried in the background for about 10 seconds.

## Fixes

- **Redaction:** Grafana service account tokens (`glsa_`), Grafana Cloud tokens (`glc_`) and Postman API keys (`PMAK-`) are redacted, by the worker and by the Cowork shim. Turn either off by name with `CLAUDE_MEM_REDACT_DISABLED_BUILTINS` (`grafana_token`, `postman_key`) (#5662, thanks @kevin9327).
- **OpenClaw:** `<private>` content is removed from tool output before the output is cut to 1,000 characters. Before, a cut inside a private block dropped its closing tag, so the private text was stored. Text after an unclosed `<private>` tag is now dropped too (#5663).
- **Status and doctor:** `claude-mem status` names every dependency in words, such as "Observer data directory setup required" instead of `observer_dir: setup_required`, and its hint points to `claude-mem doctor` instead of a Settings screen that does not show these. `doctor` shows a status from a newer worker instead of dropping it (#5661).
- **Work state:** `Done` and `Dropped` close an item in any letter case, everywhere. Before, saving an owner-goals item as `Done` was refused although every reader already treated it as closed (#5661).
- **CCS Align:** a corrupt exclusion file is refused instead of being read as empty, so excluded observations stay excluded and the file is not overwritten (#5663).
- **Viewer:** observations of type `sensitive` get their own "Sensitive" filter on the session page instead of being counted under "Other" (#5663).

## Also in this release

- **Setup and My Work:** each setup, billing, scan and refresh state is defined once and shared by the installer, the worker and the pages, so a new state fails the typecheck until every screen handles it (#5661).
- **Tests:** about 60,000 lines of tests removed: tests that only checked their own fixtures, duplicate cases (folded into tables) and four duplicate copies of the agent-cost-report Python tests. Kept regression tests run production code (#5663).
- **CI:** Bun is pinned to 1.4.4, ripgrep is installed, the Cowork runner and agent-cost-report Python tests run, and tool-heavy suites moved to the integration lane (#5663).

**Full changelog:** https://github.com/thedotmack/claude-mem/compare/v15.15.0...v15.15.1

## [15.15.0] - 2026-11-10

## Critical fix

- **The worker no longer freezes on its first image (#5601):** a worker started from a plugin root with no `node_modules` (the Claude Code marketplace clone) could freeze for good. Bun's auto-install loaded sharp's wasm build, whose first call blocks Bun's main thread, so timers and `/api/health` stopped and hooks kept reclaiming the worker. Now every worker, server and plugin spawn runs `bun --no-install`, the installer starts the worker from the plugin cache copy where it just ran `bun install`, and the media converter refuses sharp's wasm build before decoding, so a worker started some other way reports `decoder_unavailable` instead of freezing (#5653). Thanks to @vieGPT for the report and to @Kirat0201 for reproducing it and proposing the approach.

## New

- **One Rules + Tools line at session start:** the SessionStart header (project and time, Mode, Legend, Format, Fetch, Stats) is now one line, `Access Claude-Mem Rules + Tools: ~/.claude-mem/RULES-AND-TOOLS.md`. That file holds the format, legend, mode, how to fetch details, the work-state rule and memory-use guidance, and is rewritten only when its text changes. The terminal banner now ends on a closing line with the viewer link and how many timeline lines are shown (#5654).
- **Savings settings removed:** the context header no longer prints a savings line, so `CLAUDE_MEM_CONTEXT_SHOW_SAVINGS_AMOUNT` and `CLAUDE_MEM_CONTEXT_SHOW_SAVINGS_PERCENT` and their viewer toggle are gone. Settings files that still carry them load as before (#5654).

## Fixes

- **Installer:** the setup state is prepared before the browser opens, so a quick first choice is no longer erased and the installer no longer waits for a choice you already made (#5631, thanks @Afloat16).
- **Context:** the prior-session reply shown at startup is read from the end of the transcript instead of loading the whole file, so long sessions start faster and very large transcripts keep that context (#5625, thanks @Afloat16).
- **Terminal banner:** when the banner cut lands exactly on a line boundary, the whole line that fits is kept, and the line count also counts rows in the plain block format (#5654).
- **Tests:** the server's semantic context route probes the embedding model only where pgvector exists, so CI no longer times out on a cold model download (#5659).

**Full changelog:** https://github.com/thedotmack/claude-mem/compare/v15.14.0...v15.15.0

## [15.14.0] - 2026-11-09

## New

- **Focus areas in My Work:** My Work now opens on an overview of your focus areas. Each area gets a card with bundled concept artwork, its goal and live request counts; open one to see its requests. The setup reveal screen uses the same view. Artwork can be set to full, compact or off, and the images ship with the plugin, so nothing is generated or fetched at runtime (#5652).
- **claude-mem can update itself:** the worker checks once a day for the release promoted in `releases/promoted-release.json`, and installs only a newer version that npm shows as published by the release workflow with provenance, only while you have been away for a while. A failed update puts the previous version back. `npx claude-mem doctor` shows an Auto-update row. Turn it off with `CLAUDE_MEM_AUTO_UPDATE=false`; Claude Code's own update switches (`DISABLE_AUTOUPDATER` and friends) also turn it off. New installs register the marketplace with Claude Code's background update off, so only one updater runs. See the new auto-update docs page (#5500).
- **Startup context is the timeline alone:** the SessionStart message is now the header lines followed by the timeline, ending on the newest entry. The longer work-state and memory-use instructions moved to the claude-mem MCP server's instructions. The terminal banner has the same shape (#5487).
- **Faster hooks:** hooks run from a small hook-only bundle instead of the full worker bundle. One hook takes about half the time and memory; a dozen parallel hooks use about a quarter of the CPU (#5541, thanks @bulanovk).
- **Raw tool evidence search (opt-in, local):** with `CLAUDE_MEM_TOOL_USES_SEARCH_ENABLED=true`, a local `search` with `deep: true` looks through stored tool input and output when the observation search finds nothing, and returns `#T` IDs for `get_tool_uses` (#5167, thanks @ShitK).
- **Korean UI:** the viewer, My Work, setup and Observation TV can be shown in Korean (#5522, thanks @BaeJinSeop).

## Privacy and security

- **Context:** privacy filters now also apply to prior-session replies shown at startup (#5626).
- **Backups:** SQLite snapshots are created readable only by you (#5642).
- **Media:** cloud uploads stop starting after you opt out (#5622).
- **Redaction:** cookie header values are redacted, matching the Cowork shim (#5591, thanks @DeryFerd), and the Cowork shim now redacts the key shapes it still sent verbatim (#5543, thanks @DeryFerd).
- **Worker:** read routes that resolve a project from `cwd` are guarded (#5590, thanks @DeryFerd).
- **Auth:** stored access tokens that are not strings are rejected (#5506, thanks @Kirat0201).
- **Launcher:** macOS signing is verified before the launcher is put in place (#5503, thanks @Kirat0201).
- **Telemetry:** a saved consent choice is kept when identifiers are created (#5629).

## Installers and integrations

- **Atomic config writes:** Codex, OpenCode, OpenClaw, Kimi, Antigravity, Hermes, Grok Bot and OMP config and hook files are written atomically, so an interrupted install can't leave a broken file (#5592, #5593, #5594, #5595, #5596, #5597, #5598, #5599, thanks @DeryFerd).
- **Cursor:** `uninstall` removes the hooks and MCP server that `install --ide cursor` adds (#5584, thanks @tanishqbaweja).
- **Installer:** tool version probes, browser-setup worker requests and npm child processes are bounded, and npm descendants are terminated on timeout (#5634, #5638, #5644).
- **Installer:** existing host installs are found in their configured folders, non-executable paths are skipped during runtime discovery, Roo Code is detected by its marketplace ID, and a compatible tree-sitter on PATH is used during repair (#5552, #5556, #5560, #5576, thanks @Kirat0201).
- **Hooks:** hooks dispatch through the installed plugin resolver (#5504, thanks @Kirat0201).
- **OpenCode:** one bounded live observer handoff (#5621). **Pi:** tool results are normalized for evidence (#5605). **Goose:** executable paths are quoted in the YAML config (#5606). **Devin:** only its own tool-map entries are translated (#5512, thanks @Kirat0201). **Telegram:** sends are bounded (#5636).
- **Adapters:** explicit tool failures are kept as evidence (#5620).
- **DSH:** worker MCP error results are passed through and failures during response body reads are classified correctly (#5604, #5619).

## My Work

- Lists are ordered by original activity time, owner goals replay in event order, and conversation titles are scoped to their platform (#5580, #5589, #5561).
- Stale group evidence is removed when conversations move, invalid observation file entries are skipped, Git branch products are attributed to confirmed remote updates, and deleted Windows temp folders are recognized (#5587, #5585, #5533, #5554).
- Large histories and catalogs stay under SQLite's limits, deeply nested publishing results are handled, ledger snapshots use isolated atomic writes, and deliverable revisions that share a short hash are kept (#5588, #5549, #5579, #5582, #5536).
- The empty Rules page explains that it is waiting for an agent, the first live request is announced after an empty list, and setup memory search cards show the recorded agent (#5575, thanks @Kirat0201; #5564, #5574).

## Search, context and memory

- Smart search bounds source memory and accepts portable path filters; file-history ranking and index pages are faster (#5534, #5586, #5602).
- Search keeps multiline titles in one table row, keeps zero-valued date bounds, propagates SQLite failures before replacing corpora, and keeps distinct DSH results (#5583, #5520, thanks @Kirat0201; #5610, #5548).
- Context selects equal-time rows consistently, enforces mode filters on the server, respects a literal `~` and `+`-prefixed filenames in shell reads (#5608, #5623, #5633, #5510, thanks @Kirat0201).
- Knowledge corpora keep source evidence and identities, overlapping operations can't overwrite saved state, and cancelled queries are not saved (#5528, #5612, #5648).
- Smart navigation shows Rust traits, implementations and data definitions (#5531).
- Dedup reads are bounded and the IDF model is rebuilt from a locked snapshot (#5632, #5613).
- CLAUDE.md honors a zero observation count and `claude-md clean` keeps authored indentation (#5508, thanks @Kirat0201; #5566).

## Backup, restore, import and sync

- Restore refuses newer-schema snapshots and remote-worker restores before touching live data, reports committed swaps despite cleanup errors, keeps damaged recovery pairs, and protects the selected restore point from retention (#5649, #5562, #5624, #5630, #5532).
- Backups account for WAL pages on the snapshot volume (#5627).
- Import keeps observation provenance and reinforcement history, accepts a UTF-8 BOM, indexes legacy lists consistently and exits nonzero when rows are rejected (#5609, #5518, #5514, #5516, thanks @Kirat0201).
- Sync removes replica vectors after remote tombstones, refreshes vector metadata after project remaps, quarantines out-of-range numbers, rejects malformed ports and protects excluded folders in stale marketplace directories (#5647, #5645, #5611, #5573, #5525).
- Chroma persists checkpoints for prototype-named projects (#5607). Notion exports stay within UTF-8 request limits (#5529). Memory export keeps its deadline through the response body (#5547).

## Server and CLI

- Server: generation completions are metered once, reasoning corrections stay within the job's paid-send cap, operator generation state changes are locked, legacy ingestion routes get usage guards, event polling stops on disconnect, shutdown cleanup finishes after errors, and queue health reads are bounded during Redis outages (#5640, #5615, #5650, #5641, #5651, #5628, #5617).
- PostgreSQL: explicit TLS policy is kept, failed pool connections recover, idempotent writes skip inference, redelivered events are linked, and scoped job counts are not compared to global totals (#5637, #5537, #5538, #5546, #5559).
- CLI: completed generation jobs are not retried, key rotation stops when the previous key lookup fails, command-owned job pools close, signal-terminated children report failure, and search can query a worker without a local plugin (#5603, #5618, #5639, #5569, #5568).
- MCP: the npm MCP server launches in the invoking checkout, an empty explicit port is rejected, server MCP clients don't see unavailable local operations, and setup prints the server MCP endpoint (#5553, #5571, #5551, #5563).
- SQLite handles are closed when initialization fails; rejected worker run promises are observed; transient media cloud reads stay retryable (#5635, #5616, #5614).
- Smaller fixes: legacy SQLite timestamps show the right year, Unicode survives prompt-history shortening, single-quoted skip reasons are accepted, the Pro trial pitch is skipped for accounts already on trial or Pro, log tails stream correctly, and folder context generation reports incomplete work (#5557, #5550, #5558, #5545, #5526, #5565, #5572).

## Docs

- Translated READMEs have fixed links and headings (#5527, thanks @vietmy1711), and two old release notes now describe cloud sync and telemetry correctly (#5577, thanks @Kirat0201).

Thanks to @Afloat16 for the large majority of the fixes in this release.

**Full changelog:** https://github.com/thedotmack/claude-mem/compare/v15.13.0...v15.14.0

## [15.13.0] - 2026-11-09

## Critical fix

- **Cursor summaries:** Cursor sessions got no summary on native Windows, or when the workspace path had a `_`, a space or a dot folder in it. claude-mem now looks for the transcript in the project folder Cursor actually names, so those sessions get summaries again (#5544, thanks @tanishqbaweja; the same symptom was first reported in #2248 by @wbingli).

## New

- **Auto-clear at 33% context (off by default):** turn it on with `CLAUDE_MEM_AUTO_CLEAR_ENABLED=true`. When a Claude Code conversation reaches a third of the context window, Claude saves its work state, claude-mem runs `/clear` and sends `continue`, and the fresh conversation picks the work back up. No save means no clear (#5486).
- **Standard Compute preset** for the openai-compatible provider (#5492, thanks @henrikdukefoss).
- **PopNow preset** for the openai-compatible provider (#5434, thanks @kyuminjo).

## Fixes

- **Chroma:** deleting many observations at once no longer piles up cleanups that lock chroma-mcp for hours; they now run one at a time (#5496, thanks @xunguangzlj-cloud; reported in #5495 by @voyvodka).
- **CLI:** `claude-mem --help`, `-h` and a mistyped command print usage instead of starting a foreground worker (#5491, thanks @ryrenz; reported in #5490 by @ukdataservices-admin).
- **CLI:** `--flag=value` works in `server api-key`, `memory ingest` and `adopt`, so `--scope=memories:read` really makes a read-only key (#5469, thanks @rudycelekli).
- **Doctor:** `npx claude-mem doctor` no longer crashes at exit on Windows (#5465, thanks @tng7576650-commits).
- **CMEM Pro sign-in:** when cmem.ai refuses a sign-in start without a message, the installer shows the HTTP status instead of connectivity advice (#5498, thanks @xunguangzlj-cloud).
- **Redaction:** vendor keys printed at the start of a line in tool output are now redacted (#5521).
- **Cowork:** the Cowork shim redacts the NVIDIA, Runcrate, Groq, xAI and Perplexity keys the worker already redacts (#5483, thanks @DeryFerd).
- **Windsurf:** the installer writes `hooks.json` and the rules file atomically, so an interrupted install can't leave Windsurf with a broken hooks file (#5542, thanks @DeryFerd).
- **Server:** the viewer feed endpoints bound the `offset` a client can send (#5485, thanks @DeryFerd).
- **Install:** OpenCode, Kimi and Antigravity config files saved with a UTF-8 BOM are read correctly (#5472, thanks @rudycelekli).
- **Launcher:** a `~` at the start of `CLAUDE_MEM_DATA_DIR` is expanded when recording an empty hook payload, instead of creating a `~` folder in the project (#5473, thanks @rudycelekli).
- **Import:** re-importing an export keeps project merges (`merged_into_project`) (#5471, thanks @rudycelekli).
- **DSH:** ingested tool memories keep the configured `platformSource` (#5470, thanks @rudycelekli).
- **CLAUDE.md:** in a monorepo, folder CLAUDE.md rows are headed with a file that is in that folder (#5468, thanks @rudycelekli).
- **My Work:** commits made with `git commit -m "$(cat <<'EOF' ...)"` and every `gh pr` title form are read correctly (#5480, thanks @rudycelekli).
- **Search:** file filters match whether paths use `/` or `\` (#5466, thanks @liuyinchu).
- **Hermes:** malformed endpoints and truncated responses fall back cleanly, sessions end even when the final event fails, and recall on long prompts stops at the query limit (#5462, thanks @Afloat16).

**Full changelog:** https://github.com/thedotmack/claude-mem/compare/v15.12.1...v15.13.0

## [15.12.1] - 2026-11-08

## Two critical fixes

- **macOS 12 (system SQLite 3.37):** observations failed to save with "SQL logic error" on every write. Statements that use `RETURNING` are now read with `.all()`, so observations store again (#5499, thanks @xunguangzlj-cloud; reported in #5497 by @hamadikante0-ship-it).
- **CMEM Pro sign-in:** since 15.11.0, sign-in stopped at its first step with "Could not start OAuth login". The installer now accepts the setup id that cmem.ai echoes into its sign-in links (#5502; reported in #5493 by @luciano-fiandesio).

## Other fixes

- **Cursor:** the installer writes `hooks.json` atomically, so an interrupted install or uninstall can no longer leave Cursor with a broken hooks file (#5484, thanks @DeryFerd).
- **Worker security:** the operator processing route rejects requests from foreign localhost origins (#5482, thanks @DeryFerd).
- **Timeline:** a `#123` anchor is read as an observation id, not a date (#5479, thanks @rudycelekli).
- **Prompt import:** Claude Code transcripts and settings are read from `CLAUDE_CONFIG_DIR` when it is set (#5476, thanks @rudycelekli).
- **Server:** truncating event payloads in the generation prompt keeps emoji and other surrogate pairs whole (#5478, thanks @rudycelekli).
- **Server:** the legacy `SERVER_BETA` key is rotated when the canonical key is blank (#5477, thanks @rudycelekli).
- **OpenClaw:** `/claude-mem-search 4019` searches for the number instead of reading it as a result limit (#5474, thanks @rudycelekli).
- **OpenClaw:** worker session posts are stamped with platform source `openclaw` (#5475, thanks @rudycelekli).

## Also in this release

- **CI:** superseded runs are cancelled, and the 5-OS image matrix runs only for image changes (#5481).
- **Tests:** orphan-process snapshots skip unrelated system processes on Windows (#5501, thanks @liuyinchu).

**Full changelog:** https://github.com/thedotmack/claude-mem/compare/v15.12.0...v15.12.1

## [15.12.0] - 2026-11-07

## Images are kept by default and show in My Work

- **Kept by default:** screenshots and images your agent reads or makes are now kept and linked to the observations from that turn, without sending them to an AI model. Image inference stays off (#5426).
- **"Keep images" switch:** the memory viewer's Settings has a new **Images** section. Turning **Keep images** off stops keeping new images; images already kept stay. A `"false"` you saved yourself is respected (#5426).
- **Gallery in My Work:** request cards show an image count and the first four thumbnails; the request drawer shows every linked image; any thumbnail opens a full-size gallery with keyboard navigation (#5427).
- **Fresh databases:** My Work lists observation activity again on a newly created database (#5427).
- **Local conversion you can rely on:** captured screenshots now convert on your own computer instead of failing as busy or timing out. Conversions wait their turn and get 20 seconds each, and every stored copy is lossy WebP so it stays small (#5431).
- **Cloud quota:** each owner can store up to 25 GiB of images on cmem.ai, the same limit Pro enforces (#5467).

## Fixes

- **Sessions:** after you delete a session in the viewer, new work in the same resumed conversation is captured again (#5463).
- **Sessions:** committed transcript entries are no longer replayed after a worker restart (#5321, thanks @lamimiahmed45-droid).
- **Hooks:** Grok Build's camelCase hook payload is accepted (#4282, thanks @nathan-v).
- **Hooks:** PreToolUse memory lookups are scoped to the current platform, so one harness no longer gets another's observations (#5008, thanks @SuperMarioYL).
- **My Work:** the scheduled refresh stays on the configured agent instead of falling back to another one (#5245, thanks @Dev-0710).
- **Claude CLI:** the Claude CLI is found again when `CLAUDE_CODE_PATH` changes (#5460, thanks @WhitePepperLambSoup).
- **Security:** `CLAUDE_MEM_DATA_DIR` and `CLAUDE_MEM_WORKER_HOST` can no longer be changed through `POST /api/settings`, and an OpenClaw reinstall keeps every existing setting (#5147, thanks @Wenjix).
- **Settings:** the Grok Bot awareness pilot agent IDs are no longer shipped as defaults (#4970, thanks @zichen0116).
- **Sync:** a backlogged sync drains instead of stalling, and `projection_busy` replies carry `Retry-After` (#3488).
- **Sync hub:** fewer Durable Object row writes per request (#4424, thanks @necatisozer) and no re-serializing of a page per operation when counting its bytes (#4937, thanks @devkancheti4-design).

## Also in this release

- **My Work:** leads with what's moving, groups cards by state and animates live changes (#5365).
- **My Work:** text is written in the owner's language, with an opt-in language setting (#5156, thanks @mehmetcelik7).
- **Interface:** opt-in Simplified Chinese for the worker interfaces (#5325, thanks @h6rime).
- **Observer health:** clearer SessionStart quota notices (#5134).
- **Installer:** the optional email and "how can we help" question is back, asked once in an interactive terminal only; sign-in is only for CMEM Pro (#5218).
- **Claude app plugin:** renamed to `cmem-pro`, carries the cmem.ai connector, and no longer captures memory lookups back into memory (#4570).
- **Providers:** cheapaimodel (#5158, thanks @nicho810) and Obscurify.ai (#5165, thanks @tonydavis629) presets for the OpenAI-compatible provider.
- **Smart read:** Delphi/Pascal support (#4953, thanks @nm3xyz).
- **Skills:** new community-sweep skill (#4374); oh-my-issues starts its cluster pass blind and adds an open-PR pass (#3617); the version-bump skill refuses to run outside thedotmack/claude-mem (#4575, thanks @somil14).
- **Docs:** the README says the observer trial goes through a payment-method checkout (#5087, thanks @Iyanuoluwa007).

**Full changelog:** https://github.com/thedotmack/claude-mem/compare/v15.11.1...v15.12.0

## [15.11.1] - 2026-11-07

## Pro sign-in works again

Signing in to cmem.ai Pro from the plugin returned a 500 error on every fresh plugin install. The plugin's install did not include `better-auth`, and its tables were never created. The plugin now ships `better-auth` and `@better-auth/api-key` as dependencies and creates the auth tables the first time they are needed (#5455, thanks @0xABCD01).

## Fixes

- **Worker:** when a run pauses after a transport, rate-limit or similar abort, it now releases its claims, so the paused session no longer holds pending work that can never expire (#5457, thanks @akashpandey).
- **Worker:** an over-budget condense reply is clamped to the budget instead of being thrown away (#5452, thanks @xunguangzlj-cloud).
- **Worker:** retry-without-reasoning now recognizes OpenCode Go's "cannot be represented" error wording (#5439, thanks @akashpandey).
- **Hooks:** the Stop hook reads Claude Code's `last_assistant_message` directly and skips reading the transcript (#5449, thanks @xunguangzlj-cloud).
- **Context:** the OAuth hint and gateway fallback notice are reserved before the context is fitted, so SessionStart context stays under Claude Code's 10,000-character limit (#5441, thanks @liuyinchu).
- **Codex:** stale app-server child processes are recycled on the auth recovery probe (#5438, thanks @akashpandey).
- **Installer:** the Goose YAML config is written atomically, so an interrupted install or uninstall can no longer leave a truncated config.yaml (#5442, thanks @DeryFerd).
- **Tests:** the sync matrix waits for the page body before reading it, fixing a browser readiness race (#5448).

## Also in this release

- **My Work:** the scheduled refresh check interval is now a setting (#5437, thanks @weirui828).
- **Docs:** one story across the README and docs: your coding agent forgets between sessions, Claude-Mem remembers (#5447).
- **Docs:** README translations keep fenced code examples and single-quoted links intact (#5458, thanks @Afloat16).

**Full changelog:** https://github.com/thedotmack/claude-mem/compare/v15.11.0...v15.11.1

## [15.11.0] - 2026-11-06

# Installer screen telemetry and runtime fixes

Claude-Mem now records progress through the local setup screens, so the admin can show where setup continues, goes back, encounters a known error, or has no recorded next step.

- Track the nine actual setup screens: Scan, Reveal, Choose memory, Review savings, Checkout, Finish setup, Import history, Launch, and Workspace.
- Count each rendered screen visit separately. Returning to a screen creates a new visit; failed hand-offs do not become successful forward transitions.
- Preserve the real setup branches. At Home and existing Pro configurations skip checkout, history import returns to Finish setup, and reduced-motion setup skips the launch animation.
- Record local setup completion only after the worker accepts the successful setup state write.
- Preserve pending screen events when setup finishes and retry temporary local-worker connection failures, so a fast completion or a slow telemetry request does not lose the visit history.
- Pass a fresh setup-attempt ID through the existing installer pairing when telemetry is enabled, allowing the matching admin report to connect setup progress to the authorized account flow.

The events follow the existing analytics settings, including `DO_NOT_TRACK`. Their schema accepts only known screen IDs, actions, error codes, timestamps, and random attempt/visit IDs. Prompts, filenames, URLs, credentials, and free-form error text are excluded. Sample previews do not emit setup events. The worker's long-lived anonymous identity is not aliased to an account.

Per-screen history starts with this release. Older installers did not record these screens, so their missing events are not treated as zero conversions or abandonment.

## Runtime fixes included since v15.10.1

- Stop replaying stale local observer work after quota or authentication recovery. Live capture uses a bounded handoff; pending inputs expire after five minutes and are discarded on quota/authentication failure. Saved memories and original transcripts remain intact. Capture skipped during an outage is not automatically backfilled.
- Restore the server viewer's read endpoints using the server's Postgres data and existing team/project authorization. Shared server log files remain unavailable to tenant keys.
- Stop advertising `dumb_search` on the server runtime, where only the local worker can execute it.
- Derive the default worker port per installation to avoid local port collisions while preserving the legacy Windows server port.
- Show files outside a project under the home directory as `~/…` in generated context, rather than long chains of parent-directory segments.
- Prefer the configured provider's agent for My Work refreshes.

Full comparison: https://github.com/thedotmack/claude-mem/compare/v15.10.1...v15.11.0

## [15.10.1] - 2026-11-06

A bug-fix release. No new settings and no breaking changes.

## Reliability

- Context reads keep working when the database's `-wal` and wal-index files are missing. (#5432 by @0xABCD01)
- Queued batches are kept, not dropped, when Claude replies with a 429 rate limit. (#5430 by @markjoin123)
- A stalled session's buffered work is discarded once its resume attempts are used up, so it no longer blocks the queue. (#5414 by @0xABCD01)
- SSE frames queued for a slow consumer are now bounded. (#5395 by @liuyinchu)
- The observer response deadline has its own constant. (#5406 by @lunetics)
- The observer fills missing proxy settings from your Claude user settings. (#5401 by @markjoin123)
- `/api/processing-status` reports sessions the stall pacer abandoned and the observer's last successful store time. (#5409, #5408 by @xunguangzlj-cloud)
- Settings: SessionStart toggles persist, and zero context counts are accepted via `POST /api/settings`. (#5393 by @0xABCD01)

## Security

- All TeamBrain routes reject requests from foreign origins. (#5411 by @DeryFerd)
- Perplexity API keys are redacted. (#5407 by @mertkayacs)

## Viewer and My Work

- My Work sharing stays on for the cloud viewer. (#5433 by @thedotmack)
- Unparseable work-view frames are dropped instead of throwing. (#5412 by @DeryFerd)
- Hosted usage reaches PostHog again (`randomUUID` is called on `crypto`). (#5421 by @thedotmack)
- Windows file paths are shortened on observation cards. (#5419 by @Plastic-time)

## Search and smart-read

- Dumb search keeps fetchable memories ahead of prompts. (#5397 by @liuyinchu)
- Search recalls supplementary Han and extended Katakana characters. (#5396 by @liuyinchu)
- Outlines include C and C++ unions, and Zig struct, enum, union and opaque declarations. (#5403, #5402 by @L4XB)

## Install, CLI and platforms

- The installer writes MCP JSON configs atomically. (#5413 by @DeryFerd)
- Agent-driven installs are guided into the user's browser setup, and the docs list the terminal prompts an agent must relay. (#5379 by @thedotmack)
- Cursor: reads and searches are recorded through Cursor's `postToolUse` hook. (#5399 by @Lumea-art)
- `--help` after a verb shows help instead of running the command. (#5394 by @Bortlesboat)
- Windows: the data directory removal command works, and integration tests stay out of the fast lane. (#5420, #5418 by @Plastic-time)

**Full changelog:** https://github.com/thedotmack/claude-mem/compare/v15.10.0...v15.10.1

## [15.10.0] - 2026-11-05

## What's new

**Onboarding finds your existing work.** Setup now leads with discovering your existing work, rules and focus from your transcripts. The main button is "Discover My Work, Rules & Focus", and "Skip this step" is a smaller action under it. The "Share anonymous usage statistics to help improve your Claude-mem experience" box starts checked; unchecking it is kept, and nothing is sent until you press Discover. When hosted setup is busy, claude-mem checks capacity before uploading, remembers the cooldown across restarts and lets you finish setup. (#5270, #5308, #5384 by @thedotmack)

**Turn memory capture off.** New `CLAUDE_MEM_OBSERVER_ENABLED` setting and a Memory capture toggle. Set it to `"false"` to stop new observation and summary model calls while keeping existing memories, search and session-start context. (#5353 by @tarunbad)

**Pick the observer per tool.** New `CLAUDE_MEM_PROVIDER_BY_SOURCE` setting picks the observer provider per session source, for example Codex sessions on Codex and Claude Code sessions on Claude. (#5333 by @ankit4479)

**Long-lived Claude login.** `~/.claude-mem/.env` can now supply `CLAUDE_CODE_OAUTH_TOKEN`, so capture doesn't stop when the stored Claude Code login expires. Sessions paused for auth resume once a credential is shown to work. (#5372 by @MeggDistribution, #5383 by @xunguangzlj-cloud)

**Combine modes.** Mode overrides now chain, so a language mode can combine with chill, like `code--chill--ko`. (#5349 by @BaeJinSeop)

**Doctor explains a missing observer.** `npx claude-mem doctor` now reports an unavailable observer provider and the worker's dependencies, instead of saying all is well. (#5366 by @parveen0029)

**Viewer sync and My Work.** Viewer sync recovery is now on main: faster bounded views, truthful sync status, shared My Work state between devices, and recovery of remote changes. On the cloud viewer, My Work links to Account & billing. (#5410, #5416 by @thedotmack)

## Reliability

- The worker waits for a free slot instead of failing when the pool of 10 is full, and releases an idle slot when other sessions are waiting. (#5386 by @balabommablock-cpu, #5388 by @0xABCD01)
- Hung context-reader requests now time out, so a stuck read no longer stops observations. (#5387 by @markjoin123)
- Failure tracking restarts when the kind of failure changes. (#5380 by @xunguangzlj-cloud)
- Codex exits are classified only from their recent stderr. (#5310 by @2023Anita)
- The observer no longer inherits a parent gateway's model names, and keeps your Claude beta opt-out. A model refusal is reported as a model outage. (#5316 by @sayedrisat, #5317 by @parveen0029, #5348 by @tarunbad)
- SSE streams keep their framing across chunk boundaries, and the viewer ignores frames it can't parse. (#5367 by @Afloat16, #5364 by @DeryFerd)
- Capped error-body readers release their locks. (#5340 by @Afloat16)
- Bug reports fall back to the template when the SDK doesn't finish a report. (#5302 by @liuyinchu)

## Install and platforms

- Windows: the worker daemon starts without PowerShell. (#5351 by @REI-330)
- Copilot CLI: the MCP server is registered in `~/.copilot/mcp-config.json`, where Copilot CLI reads it. (#5305 by @tanishqbaweja)
- Goose on Windows: claude-mem is registered in `%APPDATA%\Block\goose\config`. (#5323 by @tanishqbaweja)
- Devin: context is injected again after Devin compacts a session. (#5314 by @patrickballard)
- Kimi: hook commands stay valid TOML when a path contains a quote. (#5363 by @DeryFerd)
- Docker: the server and worker share the same BullMQ queue prefix, and the docs list tested Redis-compatible servers. The sync-api container runs as a non-root user. (#5389, #5390 by @murtazayusuf, #5331 by @DeryFerd)
- Process identity probes are pinned to UTC. (#5312 by @LuckVd)

## Import and search

- Prompt import reads the Codex and OpenCode profiles set by `CODEX_HOME` and `XDG_DATA_HOME`, includes committed OpenCode WAL updates, recognizes OpenCode tool inputs as agent-authored, excludes copied Codex fork prompts, decodes JSON tool strings, and keeps hook prompts when session reads are incomplete. (#5303, #5297, #5304, #5300, #5369, #5301 by @rudycelekli)
- Adoption keeps the real checkout paths before remapping memories, and checkout identity keeps whitespace. (#5296 by @rudycelekli, #5368 by @liuyinchu)
- Folder searches match relative backslash paths and extensionless files like `Makefile`. (#5309 by @rudycelekli, #5343 by @liuyinchu)
- Chroma's semantic fallback query no longer includes `doc_type`. (#5355 by @0xABCD01)
- Compact times handle the U+202F separator before AM/PM. (#5356 by @kevin9327)

## Privacy and security

- More secrets are redacted before they are stored: Groq, xAI, NVIDIA NIM, Runcrate, Google OAuth (`ya29.`), Linear, Notion, Supabase, Sentry, Databricks and HashiCorp Vault tokens. (#5298, #5342, #5345, #5352, #5373 by @kevin9327; #5327 by @DeryFerd)
- Log values with line breaks are escaped so they can't forge a log record. (#5328 by @DeryFerd)
- Sync: a 402 verify response drops the cached verdict, the per-isolate auth memo is bounded, and advisory sockets close when their auth verdict lapses. (#5329, #5332 by @DeryFerd; #5358 by @REI-330)
- Input bounds on batch id arrays, timeline depth, the job listing offset and empty URL modifiers; numeric-string ids are accepted in `/api/observations/batch`. (#5360, #5362, #5361, #5330 by @DeryFerd; #5341 by @Afloat16; #5336 by @ryrenz)
- Hermes strips memory tags with a linear scan. (#5320 by @REI-330)

## Docs

- Development prerequisites and test instructions match current tooling; the README lists every built-in language mode; Simplified Chinese and Vietnamese READMEs are synced. (#5324 by @POWDER-RANGER, #5334 by @BaeJinSeop, #5322 by @h6rime, #5391 by @vietmy1711)
- Test fix for macOS SQLite. (#5313 by @patrickballard)

Thank you to everyone who contributed to this release.

## [15.9.0] - 2026-11-02

## What's new

**Devin support.** `npx claude-mem install` can now set up Devin CLI and Devin Desktop: hooks are written for you, Devin's tool names are understood, and the memory search tools are registered. (#5172, #5276 by @patrickballard and @ssthormess)

**My Work refresh on your terms.** My Work and Past Focus have a "Refresh now" button (#5249 by @Kirat0201). New settings choose the refresh model per provider: `CLAUDE_MEM_WORK_VIEW_CLAUDE_MODEL`, `CLAUDE_MEM_WORK_VIEW_CODEX_MODEL` and `CLAUDE_MEM_WORK_VIEW_GEMINI_MODEL` (#5236 by @LucianVane).

**Remote workers.** New `CLAUDE_MEM_WORKER_URL` setting. A bad value fails with a clear error instead of falling back, and any worker that isn't on your own machine must use https. (#5285 by @Kirat0201)

## Privacy and security

- Turning off error reporting now also stops errors already saved on disk from being sent. (#5272 by @thedotmack)
- More secrets are redacted before they are stored: Slack and Discord webhook URLs, Stripe webhook secrets, PyPI, SendGrid, DigitalOcean, Shopify, Docker Hub and GitLab tokens, Basic credentials after Authorization headers, and CLI flags like `--auth-token` and `--client-secret`. (#5277, #5207, #5204, #5224, #5222, #5197 by @kevin9327; #5205 by @parveen0029)
- Other websites running on localhost can no longer send writes to the worker through the work-state, dedup, corpus and advisor routes. (#5200 by @DeryFerd)
- The Kimi config backup is now readable only by you. (#5290 by @patrickballard)

## Fixes you may notice

**Memory and search**
- Switching observer providers mid-conversation no longer duplicates observations. (#5227 by @liuyinchu)
- Repeated turn summaries no longer pile up. (#5228 by @Dev-0710)
- The transcript watcher no longer loses an end-of-session summary it could not queue. (#5246 by @liuyinchu)
- File searches match whichever way the path separators are written, `src/a.ts` or `src\a.ts`. (#5214 by @rudycelekli)
- All-digit `dateStart` and `dateEnd` search values are read as epoch milliseconds. (#5234 by @vinirib)
- Restarting the worker during a Chroma rebuild no longer embeds finished documents again. (#5238 by @vinirib)
- Corpora built for merged projects keep the adopted memories, and a failed rebuild no longer loses the saved corpus. (#5235 by @liuyinchu; #5291 by @rudycelekli)
- Observations with a stray closing tag on the type are still read, and batches survive verification holds. (#5221 by @Montinou; #5252 by @Kirat0201)
- Context refresh keeps marker examples you wrote yourself, and CLAUDE.md generation checks duplicate path segments only from the project folder down. (#5203 by @rudycelekli; #5232 by @vinirib)

**My Work and viewer**
- Reviews a few characters over a limit no longer fail the whole refresh, and oversized reviews recover after one retry. (#5230 by @juelpb; #5286 by @Kirat0201)
- My Work no longer slows other worker requests on large databases, and saving rules or focus rebuilds the view once instead of twice. (#5284 by @Kirat0201; #5239 by @LucianVane)
- Viewer filters keep case-variant sessions in project filters and selected categories at zero count. (#5213, #5215 by @rudycelekli)

**Importing history and token usage**
- Claude transcripts with whitespace in their JSON are no longer skipped. (#5289 by @rudycelekli)
- Codex and Gemini prompts are no longer imported twice, and legacy Gemini usage is no longer counted twice across migrated copies. (#5292, #5217, #5295 by @rudycelekli)
- Token usage stays partial instead of failing when one transcript source can't be read. (#5294 by @rudycelekli)

**Providers and accounts**
- Worker recycles are no longer reported as authentication failures. (#5278 by @2023Anita)
- macOS: the worker retries the login keychain directly and gives better diagnostics when a credential lookup fails. This may not fix every case in #5250. (#5258 by @Kirat0201)
- OpenRouter: endpoints that require reasoning no longer lose the batch; the request is resent once without the setting. (#5267 by @markjoin123)
- A rejected overage bucket on a request that was served is no longer treated as a refusal. (#5223 by @beckman55)

**Install and CLI**
- `adopt --help` and `cleanup --help` now print help. Before, they ran the command. (#5288 by @WhitePepperLambSoup)
- macOS 27: a launcher the OS killed is rebuilt instead of being kept as foreign. (#5253 by @REI-330)
- Windows: launcher installs retry short file locks, and npm's `claude.exe` is used instead of the sh shim. (#5256 by @HoneyTyagii; #5198 by @balabommablock-cpu)
- Codex: `CODEX_HOME` is respected, and quoted TOML settings are updated correctly. (#5216, #5212 by @rudycelekli)
- T3 Code: default Claude and Codex providers are found even when T3 never saved them. (#5283 by @balabommablock-cpu)
- OpenCode: expected registry-only setup calls no longer warn. (#5264 by @Bl0ck154)
- Hermes: the cached project key for a checkout now expires, so it can't go stale. (#5287 by @DeryFerd)
- `claude-md:regenerate` reads the database from `CLAUDE_MEM_DATA_DIR`. (#5210 by @Bortlesboat)

## For developers and hosted users

- Server-mode hooks send `contentSessionId` on semantic injection. (#5281 by @rich-murphey)
- Claude observer per-turn token usage is now logged. (#5293 by @Kirat0201)
- Claude Duet cloud sessions that can't reach cmem.ai are pointed at the Claude-Mem connector. (#5243 by @thedotmack)
- CI and test improvements. (#5201, #5202 by @DeryFerd; #5254, #5257 by @xunguangzlj-cloud)
- Chinese README terminology updates. (#5208 by @SaigyoujYuyuko)

## Thank you

This release is mostly community work. Thanks to @rudycelekli, @Kirat0201, @kevin9327, @vinirib, @DeryFerd, @patrickballard, @liuyinchu, @LucianVane, @balabommablock-cpu, @xunguangzlj-cloud, @ssthormess, @rich-murphey, @2023Anita, @WhitePepperLambSoup, @markjoin123, @Bl0ck154, @HoneyTyagii, @REI-330, @Dev-0710, @parveen0029, @beckman55, @juelpb, @Montinou, @Bortlesboat and @SaigyoujYuyuko.

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v15.8.3...v15.9.0

## [15.8.3] - 2026-11-02

## Privacy fix

Browser setup no longer uploads your prompts to cmem.ai without asking. Fixes #5176.

The browser setup opened by `npx claude-mem install` (since v15.2.0) scanned local agent histories and uploaded the full text of the last 30 days of prompts, with session IDs, project names, folder paths and timestamps, without asking.

**What changed (#5220)**

- The scan now reads local history only, then stops and asks. Nothing leaves the machine until you answer.
- A new consent panel states what is sent and lists each detected tool with its prompt count. Only ticked tools are uploaded.
- "Keep everything local", or unticking every tool, uploads nothing.
- The analytics box is optional, off by default, and separate from upload consent.
- A second start request while the question is open, or during an upload, joins the current state instead of starting a second upload.
- New `POST /api/setup/scan/consent` route: loopback-only and origin-guarded.

**Not covered by this release**

- Prompts already uploaded by earlier versions are not removed by this update.
- Server-side handling at cmem.ai and privacy-policy wording are outside this change.

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v15.8.2...v15.8.3

## [15.8.2] - 2026-11-02

## Fixes
- Work view: telemetry volume cuts. High-volume events (observer turns, work-state use, context injections, searches, skills) are now one daily rollup per install with a `count`; worker start/stop carry `restart_count`; failures are one event per type per day with `count`.
- Observer: after a spent cmem.ai allowance, the gateway is probed once a day instead of on every resume.
- Work view: fixed a runaway "opened" event; hosted viewer reports analytics with `viewer_host='hosted'`.
- Work view: idle task cards no longer show a spinner (#5266).

Includes #5266, #5269.

## [15.8.1] - 2026-11-01

Repository cleanup. No changes to how claude-mem runs.

- The repo root drops from 60 entries to 36, so the README sits much higher on the GitHub page.
- Old plans, reports, playbooks and generated files are gone, along with the superseded `cursor-hooks/` and `ragtime/` directories.
- Docs, test assets and Docker files moved into `docs/`, `tests/`, `.github/`, `.claude/` and `docker/`. The changelog now lives at `docs/CHANGELOG.md`, and the security policy at `.github/SECURITY.md`.
- The Cloudflare sync hub source moved to `services/sync-hub`.
- The npm package contents are unchanged.

Full PR: #5259

## [15.8.0] - 2026-11-01

## What's Changed
* feat(viewer): cloud viewer host for My Work, and work_state sync for every account by @thedotmack in https://github.com/thedotmack/claude-mem/pull/5193


**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v15.7.0...v15.8.0

## [15.7.0] - 2026-10-30

## My Work: refresh stays on your agent, and a Feedback button (#5190)

When My Work's automatic refresh got an answer from Claude Code that claude-mem refused (most often a review over 1,200 characters), the whole refresh moved on to the next logged-in agent. On machines with Codex installed, that meant hidden codex exec --ephemeral runs on the owner's ChatGPT account, even with CLAUDE_MEM_PROVIDER=claude (#5189: about 230 runs in four days).

- A refused answer now ends that refresh on the agent that gave it. The next scheduled run tries the same agent again, with the existing failure backoff. An agent that can't run at all (not signed in, crashed) still hands the run to the next one.
- Feedback button in the My Work header, next to Star. It opens a short "My Work feedback" issue form.

## Note-taker always uses the newest Haiku (#5195)

The note-taker's default model is now Claude Code's haiku alias, which always resolves to the newest Haiku, instead of a pinned Haiku 4.5 ID. Saved settings that still carry the shipped pinned ID move to the alias on upgrade. A model you typed yourself is left alone. The repo's CLAUDE.md now states this as policy: never pin a dated model ID as a default.

## My Work and the worker

- Activity-driven background rebuilds of My Work are coalesced, so an open My Work page no longer rebuilds on every database commit (#5133, mitigates #5124).
- Work View waits for the database to finish starting before it builds (#5157).
- The viewer's processing status reconciles after a stream gap (#5139).
- Daily worker logs older than CLAUDE_MEM_LOG_RETENTION_DAYS (default 30, 0 keeps forever) are pruned. Today's and yesterday's files are always kept (#5186).

## Projects

- Named environments inside a parent Git repository can declare explicit inheritance, so unrelated parent memory no longer leaks into their context (#5022).
- Oh My Pi keeps transient project memory in model context (#5183).
- Claude Duet: capture and recall (#5188).

## Media (off by default)

- First phase of image-aware observations: bounded media contracts and a lazy Sharp 0.35.5 converter with size, pixel and deadline limits. CLAUDE_MEM_MEDIA_CAPTURE_ENABLED and CLAUDE_MEM_MEDIA_INFERENCE_ENABLED both default to false (#4341).

## Security

- Executable discovery never looks in the current directory (#5148).
- Installer URLs are https, and Bun runs from an owner-controlled directory (#5149).
- The worker rejects cross-origin browser writes to session endpoints and to POST /api/memory/ingest (#5162, #5161).
- Postgres API keys are stored as salted scrypt hashes (#5160), and every Postgres sslmode is honored (#5152).
- Atomic writes use exclusive-create random temp names (#5151).
- Private tags are stripped before caps, and Hermes' last turn is gated (#5150).
- Redaction now covers GitLab, Hugging Face and npm tokens (#5174), passwords in URL credentials (#5173), and inbound sync text when local redaction is on (#5171).

## Fixes

- Hook stdin is framed when complete, without waiting for EOF (#5126).
- A closed session's EPIPE is no longer logged as fatal (#5177).
- Windows Codex sandbox refusals are explained (#5140).
- The OpenAI-compatible provider reads the HTTP status from a 200 error envelope with a textual code (#5191).
- SessionStart counts the memory-use block in its budget without TeamBrain (#5181).
- A leading ~ in CLAUDE_MEM_DATA_DIR is expanded (#5179).
- Log tails read only complete lines (#5166).
- The filtered Chroma fallback narrows to SQLite row ids (#5154).

Full changelog: https://github.com/thedotmack/claude-mem/compare/v15.6.0...v15.7.0

## [15.6.0] - 2026-10-29

## My Work: one store for the viewer's state (#5187)

My Work used to keep its state in three places: a hand-rolled module store, component state in `App`, and React contexts. It now runs on one Zustand store split into four slices: work, view, rules and focus.

**What you'll notice**
- **Reload and Back/Forward work.** The page, focus area and open request drawer are in the URL (`?view=`, `?focus=`, `?request=`).
- **Your list view, filter and sort are remembered** between visits. The theme still follows your system or `?theme=`. If browser storage is blocked, preferences last for the current visit only.
- **Live updates are steadier.** A stopped source can't publish. An older read never overwrites a newer live model. When a live update overtakes a save, you see the current model and your save is kept. Heartbeats re-render only the status indicators.
- **The drawer follows its request** by id and closes when the request leaves the feed. If the first read fails, you get a Retry button. A selected Closed filter stays visible even when nothing matches.
- **My Rules:** one save at a time, with controls disabled while a save runs. Each Approve/Reject receipt is tied to the version the worker saved, and Undo is refused once the rule has changed since.
- **My Focus:** all screens share one save history.

**Worker**
- Rule saves return `savedRuleId`.
- "Load in Claude Code" publishes the change to other open tabs.
- The feed signature includes `rulesFile`.

**Full changelog:** https://github.com/thedotmack/claude-mem/compare/v15.5.0...v15.6.0

## [15.5.0] - 2026-10-29

## Features

- **My Work / My Focus:** Aceternity components across My Work and My Focus (#5136)
- **Observer:** opt-in OpenAI-compatible batching (#5117)
- **Work view:** summary provider selection is now explicit (#5104)
- **Telemetry:** count My Work viewer opens and page switches in PostHog (#5107)

## Fixes

### Work view / My Work
- Keep the build story under its cap with part budgets (#5128)
- Stop failing refreshes from flooding agents and retrying forever (#5108)
- Preserve rejected answers in refresh corrections (#5113)
- Render recorded group titles and review summaries (#5114)

### Redaction
- Redact values under bare `token`, `secret` and `api_key` keys (#5130)
- Redact the bearer token of an Authorization header object (#5129)
- Pair `MYSQL_PWD` and `dbPassword` keys in structured payloads (#5111)
- Redact Slack app-level (`xapp-`) and refresh (`xoxe-`) tokens (#5119)

### Antigravity / MCP
- Record agy MCP calls under their real tool name and a stable id (#5170)
- Resolve Antigravity project context (#5105)
- Use `%I`, not `%~I`, in the Windows 8.3 short-path lookup (#5099)

### Worker, install and agents
- Guard `POST /api/logs/clear` against foreign localhost origins (#5123)
- Port reclaim reads the port owner, command line and name from `/proc` on Linux (#5101)
- Clear `last-install-error.json` when an install or repair finishes (#5102)
- `backup-setup` stops when the installed claude-mem has no backups (#5103)
- Launch Codex through its resolved executable (#5112)
- Pi: give the session-start context request the hooks' API budget (#5118)

### Tests
- Syntax-check the committed plugin bundles, not the built ones (#5137)

**Full changelog:** https://github.com/thedotmack/claude-mem/compare/v15.4.0...v15.5.0

## [15.4.0] - 2026-10-28

## My Work: focus areas, and requests that file themselves

### Focus areas are the top level of My Work (#5131)
- **MY FOCUS rail.** Your focus areas are listed in priority order, with a needs-you count on each. Every request sits in exactly one area, or in **Other**. On phones the areas appear as a chip row.
- **Area header.** Each area page shows its goal sentence, combined progress, your own quotes, the asks you haven't started yet, and a link to Past focus. The My Goals page is retired; its content now lives here.
- **Suggested.** New areas appear here by themselves. You can Keep, Rename, Merge or Dismiss each one, with Undo. Your decisions sync across computers and a refresh never overrides them.
- **Owner-goals sorts what it mines.** It applies three tests in order, so each statement becomes exactly one focus area, ask or rule. Priorities and open asks no longer duplicate each other.
- **The Focus step replaces Align in the automatic refresh.** It places every request, and it proposes new areas from Other or from a request that holds several separate asks.
- **Request cards.** Every card shows its area, and request detail has **Move to…**. "What came out of it" is now called **Deliverables**.

### The judge files new conversations under their request (#5110)
- **Before any grouping agent runs,** each new conversation is filed: a code link (the same work-state list or `request_id`) joins at once. On CMEM Pro, or with your own OpenRouter key, Jev also checks whether the conversation continues one of your open requests. At a check score of 0.8 or more it joins. Between 0.5 and 0.8 you get a **Join / Not this** suggestion on the card. Otherwise it starts its own request.
- **Focus areas too.** On the same installs, Jev suggests a focus area for each request before the Focus step runs. The pick is only a hint to the Focus agent for now: automatic placement waits until enough of your own moves exist to calibrate a cutoff.
- **Without Jev,** everything works as before.

### A request keeps its conversations across project roots (#5106)
- A request whose decision names its project root keeps conversations from other roots, and later refreshes can still add to it.

### Fixes
- The sync-api query-plan test applies its own schema, so it no longer fails depending on test order.

**CMEM Pro:** the Jev decisions gateway (`/api/inference/v1/decisions`) is live for Pro subscribers.

## [15.3.0] - 2026-10-26

## What changed

### Deliverables on the My Work card (#5109)

Ask an agent for a deck, a report, an HTML page or any other file, and it is one click away on the front of the request's card in My Work, under **Deliverables**.

- **The Stop hook copies what the turn made for you** into `~/.claude-mem/deliverables/<project>/`, content-addressed (`report-3f9a1c2b.md`), so the copy outlives the worktree, scratch folder or temp directory it was made in. Files an agent attaches through `work_state_write` (`work_product`, `deliverable`, or any field naming a file a person opens) count, as do decks, documents, pages, images, video and spreadsheets written outside the source tree. Source files are never copied by inference. SubagentStop captures what a subagent made from its own transcript.
- **The worker records and serves each copy** at `GET /api/deliverables/:id/:filename`, with the same loopback, same-origin and sandbox rules as recorded files; markdown and text open inline. While a copy is on disk and the file has not been written since, it stands in for the record of where the file was made.
- **Privacy and limits are explicit.** A turn whose prompt is entirely `<private>` leaves no copy and no record. Nothing is copied for a worker on another host, which could not open the copy. 50 files per Stop and 512 MiB per file, reported when hit, never silent. `CLAUDE_MEM_DELIVERABLES_ENABLED=false` turns the copy off.
- The SessionStart work-state rule now asks agents to write the thing you asked for as a file and attach it as `work_product` before they finish.

### Also new

- **Automatic local database snapshots** with crash-safe restore: `npx claude-mem backup [run|status|list]` and `npx claude-mem restore`. Off by default; `CLAUDE_MEM_BACKUP_ENABLED=true` with `CLAUDE_MEM_BACKUP_INTERVAL_HOURS` and `CLAUDE_MEM_BACKUP_RETAIN_COUNT`. (#3751)
- **Notion export.** Each new observation is upserted into a Notion database as soon as it is stored. Opt-in through `CLAUDE_MEM_NOTION_ENABLED`, a token and a database id; never blocks capture. (#4799)
- **Codex subagents start with the memory timeline.** A new `SubagentStart` hook gives a fresh subagent the same context SessionStart gives a session; forks, which inherit their parent's history, are skipped. Codex asks once to trust the new hook. (#4760)
- **Runcrate preset** for the openai-compatible provider. (#5067)

### Fixes

- **Antigravity CLI:** claude-mem no longer registers `PreToolUse`, which auto-approved every agy tool call and queued each call twice (#5085). agy prompts are now recorded once per turn, so agy work shows up in My Work, and files read in agy get their observation history (#5092).
- **Redaction:** temporary AWS credentials are redacted in full: ASIA access key IDs, session tokens, and the SecretAccessKey in `aws sts` JSON output (#5066, #5073, #5080).
- **Transcripts:** watcher checkpoints are held until buffered work is stored (#5072); the transcript-watch config path follows `CLAUDE_MEM_DATA_DIR` (#5070).
- **Observer parser:** reads the type the model settled on, never markup around it (#5077).
- **Windows:** the launcher compiles through the 8.3 short path when `bun.exe` is on a non-ASCII path (#5089).
- **SessionStart** terminal preview leaves room for its footer (#5084); install help says which providers need a cmem.ai sign-in (#5086).
- **Release tooling:** every shipped plugin manifest carries the same version, synced by the build and checked in CI (#5083, #5082, #5075).

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v15.2.1...v15.3.0

## [15.2.1] - 2026-10-25

## What changed

- **npm publishing now uses trusted publishing (OIDC).** The "Publish to npm" GitHub Actions workflow authenticates to npm with a short-lived OIDC token issued for this repository's workflow instead of the long-lived `NPM_TOKEN` secret, which had been failing on every tag since v13.26.1. Trusted publishes also carry an npm provenance attestation linking the package to the commit and workflow that built it. (#5063)

No runtime behavior changes in the plugin or worker; this release exists to ship through the new publishing path.

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v15.2.0...v15.2.1

## [15.2.0] - 2026-10-25

## Highlights

### Install funnel in the browser (#5031)
Fresh installs now open a browser setup flow that finds your recent work and turns it into Work, Goals and Rules before setup finishes. Existing installations keep opening My Work as before.

1. **Install** — `npx claude-mem install` installs the detected hooks, starts the worker and opens the browser.
2. **Scan** — reads the last 30 days of supported local agent history. Configured excluded projects and agent-authored prompts are left out, stored prompts are deduplicated, and private-tag cleanup and configured redaction run before anything is shown or extracted.
3. **Reveal** — uploads the filtered owner prompts (gzip) to CMEM Cloud for hosted intent extraction. Anonymous installs get a private, persistent installation credential that retries and sign-in reuse. Returned goals, rules and request groups fill the local My Work snapshots. Upload and extraction errors are shown and can be retried. The pre-checked product-improvement box only changes `improveProduct`.
4. **Storage choice** — At Home or On The Go. On The Go uses the existing pairing, login and checkout flow; delivered memory credentials are activated before checkout is marked paid, and sync-only accounts keep their provider.
5. **Finish Setup** — installs any other selected local tools and can import existing memory. Extraction or import in progress is kept when a settings change restarts the worker.
6. **What's next** — search saved memory and prompts, keep a result as a note, then hand off to My Work. The terminal exits successfully.

Ongoing goals and progress refresh uses an installed, logged-in agent: Claude Code gets bounded file tools and memory recall only; Codex runs with a strict read-only workspace/runtime profile (no writes, no network), with native and npm runtime layouts supported; Gemini gets prepared evidence inline with no builtin tools, hooks or YOLO mode. Every saved answer passes the worker's validators.

### Setup no longer fails when Cloud leaves conversations ungrouped (#5060)
On real 30-day scans the hosted model sometimes leaves conversations out of every group. The worker used to throw `Hosted extraction omitted conversation …` and fail setup after a successful hosted run. Now the groups Cloud returned are saved and conversations it did not place stay undecided: they show in My Work as their own request, and the local refresh can group them later. Unknown or repeated conversation ids still fail loudly.

## Requirements
- Node `^20.19.0 || >=22.12.0`.
- Uses CMEM Cloud hosted history import and intent extraction (claude-mem-pro #353, #355, #358).

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v15.1.0...v15.2.0

## [15.1.0] - 2026-10-25

## claude-mem 15.1.0

### Highlights

- **New My Work viewer (React, live data).** The localhost viewer at `http://localhost:37777` is replaced by the React My Work viewer on live worker data: one card per human request, progress meters, owner goals, goal alignment, shipping velocity and the build story (#5010).
- **My Work is always live.** Updates appear as they arrive; the "Show updates" button is gone. The header now reads "claude-mem", links to the Classic viewer at `/viewer`, and shows a GitHub stars button. An open request drawer no longer reopens by itself when its request returns to the feed (#5056).
- **Request grouping and progress review.** The build story stays under its cap and the story update is told how much room it has (#5053, #5054); every agent's refresh failure is shown; finished subagents show as finished, and a subagent can be marked finished from its agent card; Claude Code subagent stops are recorded.

### Server

- Per-prompt semantic injection in server mode (#5004).
- The configured embedding model is baked into the Docker image (#5003).

### MCP

- Opt-in loopback HTTP transport with per-session workspaces (#5028).

### Fixes

- Observer: reasoning gets its own budget and cut-off replies are reported (#5033).
- Search: unfiltered timelines are scoped to their anchor project (#5013).
- Worker: cross-origin loopback writes to `/api/import` are rejected (#5025); Edit payloads carrying new scalar flags keep being trimmed (#5027).
- Redaction: AWS secret keys under lowercase key names, PGP private key blocks and encrypted PKCS#8 keys (#5014, #5017).
- Security: private prompt text stays out of Goals.
- Smart-read: tree-sitter probe output read when Bun returns a Buffer (#5024), Go type aliases (#5020), Swift extension methods (#5016), symbols ending at column 0 (#5015).
- Hooks: `last_assistant_message` mapped in the raw adapter (#5011).
- Agent runner: npm-installed codex and gemini are found and started.

### Tests

- Suite split into fast and integration lanes; slow, failing and source-grep tests cut (#5032).

## [15.0.2] - 2026-10-23

# Stop observer reasoning from consuming the output budget

Observer requests to OpenRouter, the cmem.ai gateway, and OpenAI-compatible endpoints now disable reasoning by default, so reasoning tokens no longer fill the output budget and leave a session with zero observations.

- An empty reply with finish_reason=length is logged and retried once with reasoning forced off. That retry counts against the existing paid-send budget and is bounded by the per-attempt timeout.
- Billed usage keeps the retry's prompt size and adds completion tokens and cost from both attempts.
- Health status names the active OpenRouter credential, including a custom OPENROUTER_BASE_URL.
- OpenAI "Unsupported parameter" responses drop the reasoning field and remember the endpoint. Mandatory-reasoning and invalid-effort refusals are left in place.
- Empty replies that finish with stop stay accepted.

Ships the observer repair from #5029.

## [15.0.1] - 2026-10-20

# Keep Smart recall consistent across merged projects

Smart search, timeline context, and selected observation details now use the same checkout project scope. An observation found through a merged project alias remains available in the next two steps, instead of incorrectly returning “not found.”

- Resolves the same project read keys for search results, explicit timeline anchors, query-selected timeline anchors, and selected observation reads.
- Keeps adopted records visible while excluding unrelated or unadopted records and respecting platform-source filters.
- Preserves the Smart default three-step workflow and the optional `dumb_search` alternative introduced in 15.0.0. No API or schema migration is required.

Regression coverage includes real HTTP/SQLite cases that fail on 15.0.0 and pass with this repair, plus related scope-isolation checks.

## [15.0.0] - 2026-10-20

# Smart memory search by default

Memory recall now defaults to Smart: search the compact index, inspect context around relevant results, then fetch only the selected details. The agent reasons about relevance between these three steps. Local, cloud/Pro, and standalone-server instructions describe the tools available in that runtime.

The optional one-call lookup is now `dumb_search`. Its description is explicit: “Doesn’t reason about the results. Fast, but shallow. Use Smart for reliable recall.” It performs deterministic title matching and does not reason about relevance.

## Migration

- Use the `mem-search` skill for default Smart recall. Local tools are `search` → `timeline` → `get_observations`; Cloud/Pro starts with `memory_search` and can fetch selected summaries with `get_summaries`.
- Replace calls to the old `mem_search` guided/auto API and `flash_search` with the Smart workflow, or explicitly choose `dumb_search` for a shallow lookup. Auto/guided modes and continuation cursors are removed.
- Refresh existing MCP connections so clients load the new tool catalog and descriptions.

## Correctness

- Cloud timeline supports context anchored to a selected search result.
- Standalone-server recall stays scoped to its configured server project rather than reading a local worker's memory.
- Selected-detail output reports its bounds honestly and preserves selected record identities when long content must be shortened.
- Native memory lookup uses observation-only indexes, and mixed local indexes retain session/prompt ID prefixes so follow-up reads cannot select a different record kind with the same number.
- Installer prompts, public documentation, integration instructions, and generated memory guidance use the same Smart-first policy.

## Other changes since v14.0.1

- Added Hermes Agent memory support and installation, including safe handling of existing YAML configuration.
- Added fallback between an Anthropic API key and the Claude subscription, with quota classification and recovery back to the primary provider at a message boundary.
- Kept worker HTTP requests responsive during local context reads, bounded broad full-text fallback searches, and removed quadratic tag-stripping stalls.
- Improved memory correctness: `type="all"` searches every category, deleted observations remove their Chroma documents, unexpected Chroma exits reject pending requests, and failed Windows checkpoint renames preserve the previous checkpoint.
- Tightened privacy and request handling: fully private prompts no longer become stored user requests; key redaction handles trailing dashes; internal Grok research briefs do not become user work; multilingual work requests are recognized; and OpenRouter field condensation avoids unnecessary reasoning.
- Improved installation and runtime reliability across Windows, macOS, Conda, Qoder, Goose, OpenCode, Antigravity, Codex, and TeamBrain. Fixes include launcher self-recursion and working-directory handling, stale temporary-directory cleanup, actionable authentication and missing-runtime errors, and correct host hook registration.
- Added optional cross-project context with `CLAUDE_MEM_CONTEXT_PROJECTS=all`, corrected folder context ordering and glob matching, expired orphaned summary spool entries, and improved effective-data-directory log lookup and cloud authentication telemetry.

Validation and delivery identities are recorded separately in the release receipt after the final builds, deployment, and package checks complete.

## [14.0.1] - 2026-10-17

Cards keep the agent who did the work when new updates arrive, instead of showing Unassigned work.

## [14.0.0] - 2026-10-17

## Claude-Mem 14.0.0: My Work and TeamBrain

### My Work: see what you asked for, and where it stands
Claude-Mem now opens on **My Work**, a local, human-readable view of the requests you've given your agents.

- **Cards, List and Agents views.** Full-width request cards with the title, a plain-language summary, who worked on it and the project. Switch to a sortable list or a view by agent. "Attention first" sorting brings anything that needs you to the top.
- **Readable summaries.** Each request gets a short everyday-language summary of what happened and the next step, written by the model you've already configured. The last good summary stays visible while a new one is written. With no compatible provider, you see the recorded wording.
- **Live status.** In progress, Needs you, No recent update, Ready to check and Checked update as work is recorded, without the page jumping while you read.
- **Review.** Mark a result as checked yourself, so an agent reporting "done" is never mistaken for a person confirming it.
- **Drill down.** Open any request to see the work behind it: workstreams, recorded evidence and the original request.

My Work is free, open source and runs on your machine.

### TeamBrain: shared work for teams (optional)
TeamBrain brings the work your team chooses to share into the same experience: open work, useful context and handoffs, without anyone's private work being broadcast. Teams can set it up self-serve at **$50 per seat per month** at https://cmem.ai/teambrain.

### Also in this release
- Codex: skips next-message suggestion and rollout-consolidation helper prompts (#4812).
- Windows tests now spawn the running Bun directly (#4814).

**Upgrade:** `npx claude-mem@latest install`

## [13.41.0] - 2026-10-17

# Build, release, and work-state visibility

## Workflow skills

- `build` delegates a coding session through `make-plan`, `do`, and `babysit`.
- `release` delegates publication through `version-bump` and `childhood`.
- `build-and-release` runs both, merging the ready PR before continuing from updated main.
- Restores the existing `childhood` skill so post-release verification is included.

The new wrappers are deliberately short. They reuse the existing workflows.

## Work-state telemetry

Adds privacy-preserving PostHog rollups for work-state usage by release, host platform, and recorded agent role. The rollups distinguish captured reads and writes, outcomes, native to-do use, instruction handoffs, and missing attribution.

MCP execution receipts also cover failures before a worker responds. They are a separate observation source and must not be added to captured-call totals.

Instruction handoffs are measured after the platform adapter formats the model-bound output and stdout succeeds. Cached context is included; discarded context and failed output are not counted as successful handoffs. Delayed or untimestamped captures cannot inherit a later instruction handoff.

These are diagnostic signals, not a compliance score. Returning instructions does not prove that a host accepted them or an agent followed them, and an ordinary question may correctly require no write.

No task titles, prompt text, project paths, or raw session/agent IDs are sent. Existing telemetry opt-out remains in effect. This release does not backfill earlier usage.

Local replay deduplication lasts 30 days; older events are dropped. Public/private turn boundaries remain content-free and prevent private activity from inheriting an earlier public prompt. Hosts without verified original timestamps remain outside captured prompt/tool totals.

## [13.40.0] - 2026-10-16

## What's new

### TeamBrain from the terminal
- `npx claude-mem teambrain join <invite-link>` connects this install to a TeamBrain team using the same device-code sign-in as `install`. You approve the device in the browser, then choose which projects to share. Also: `teambrain status`, `teambrain share`, `teambrain leave`, `teambrain start`. (#4815)
- Members who join with a team seat keep their own local observer — joining never switches your observer provider.
- When an install belongs to a team, SessionStart adds a short **team brief**: open collisions in this project, recent plans and decisions, who else is active, and items delegated to you. Agents also get read-only `team_brief` and `team_search` MCP tools. Installs that are not in a team see no change.

### Work-state sync
- The agent's work-state tracker (`work_state_write` / `work_state_read`) now syncs to the cloud as a `work_state` content kind, for accounts where the sync server enables it. Until then rows wait locally — they are never dropped. Devices that skipped work-state ops on older builds apply them once after upgrading. (#4569)

### Also new
- The Claude observer can batch queued events (opt-in). (#4793)
- Viewer: the NOTES summary section has its own icon (#4776); long prompts clamp behind a "Show more" disclosure (#4765).

## Fixes
- Codex: bundle Zod so cached hooks load without `node_modules` (#4771); reject a host root without its dependencies in the hook resolver (#4766); finish teardown before removing the private runtime (#4792).
- Search: reject an unparseable `dateStart`/`dateEnd` with `400 INVALID_DATE` (#4786); validate `limit`/`offset` with `400 INVALID_PAGINATION` (#4787); make the implicit 90-day recency window configurable (#4773).
- Privacy: strip nested and overlapping memory tags (#4761); opt-in generic credential patterns, with the redaction settings documented (#4762).
- Ingest: register an unknown project when hook payloads have no cwd (#4774); apply `CLAUDE_MEM_SKIP_BASH_PATTERNS` to the PowerShell tool (#4756).
- Hooks: skip SessionEnd for sessions that are never tracked (#4780); fix hook spool delivery to remote workers (#4626).
- Worker: spare a silent worker whose liveness heartbeat is fresh, for a bounded time (#4794).
- Projects: promote a merged-from project to a read key only for whole-project merges (#4789).
- Context files: keep CLAUDE.md/AGENTS.md symlinks when refreshing context (#4784).
- Exclusions: a trailing `/**` pattern also excludes the directory itself (#4785).
- Cursor: preserve your own `hooks.json` entries on install/uninstall (#4783).
- Logger: keep the day log open instead of re-opening it per line (#4791).
- Launcher: ad-hoc re-sign the compiled binary on macOS before the protocol probe (#4781).
- CLI: show help for `install`, `update`, `uninstall` and other action verbs instead of running them (#4767).
- DSH: keep every table's header when collapsing duplicate rows (#4790).
- Tree-sitter: verify the CLI loads, not just that it exists (#4777).
- Build: leave posthog-node's optional OpenTelemetry import unresolved (#4795).

## Upgrade notes
- The local database schema moves to **v67** on first open. Older builds refuse a database a newer build has opened (no downgrade), so update every install that shares `~/.claude-mem`.
- If work-state sync is enabled for your account, your existing work-state history uploads once.
- Using claude-mem on more than one machine? Update all of them — builds older than v13.29.0 cannot skip sync content they don't recognize.

## [13.39.0] - 2026-10-13

## Codex: memory timeline returns to subagent threads after compaction

When Codex compacts a thread, the memory timeline drops out of its history. The root thread already got it back through `SessionStart` (source `compact`). Codex never sends `SessionStart` to subagent threads, though, so a subagent that compacted kept working without its memory.

- A new **PostCompact** hook marks the compacted thread, keyed by `session_id` plus `agent_id`.
- That thread's next **PostToolUse** records the observation as usual, consumes the marker, and returns the timeline once as `additionalContext`.
- **SessionStart** clears the marker, so the root thread never gets the timeline twice.
- Shared session-marker file handling now backs both the Codex compaction gate and the Kimi context gate.

PR: #4733

## [13.38.0] - 2026-10-13

No more console window flashing on Windows. Every Claude Code hook now calls claude-mem directly instead of going through bash, and this release also carries 16 community fixes from five contributors.

## Hooks call claude-mem directly (#4345)

Every Claude Code runtime hook now runs a small `claude-mem` launcher in exec form (`"command": "claude-mem", "args": [...]`), with no shell in between. On Windows that ends the console window that used to flash and steal focus on every tool call (#3605, #3559, #3521, #3396, #3248).

- `npx claude-mem install` / `update` compile the launcher on your machine. It goes to `~/.local/bin/claude-mem` on macOS and Linux, or `%LOCALAPPDATA%\claude-mem\bin\claude-mem.exe` on Windows, and that folder is added to your PATH if it isn't there already. `npx claude-mem uninstall` removes the launcher.
- Marketplace-only installs repair themselves. A startup step places or refreshes the launcher and tells you when Claude Code needs a restart.
- The launcher fails open. On any problem it prints one line, `claude-mem: <reason>, continuing without memory`, and your session carries on.
- The environment opt-outs (`CLAUDE_MEM_DISABLE_TOOL_HOOKS`, `CLAUDE_MEM_DISABLE_OBSERVATION`, `CLAUDE_MEM_DISABLE_FILE_CONTEXT`) still take effect before anything heavy starts.

**Before you upgrade:**
- Hooks in exec form need **Claude Code 2.1.139 or newer**. `install` and `doctor` warn on older versions.
- If the launcher's folder wasn't on your PATH yet, the first session after updating will tell you to **restart Claude Code from a new terminal**. After that, everything works as before.

Thanks @bagr001 for testing it on Windows 11.

## Observer and worker

- **Gateways that reject the `thinking` parameter no longer stall the observer** (#4735, @akushonkamen). The observer retries once without the parameter. The token-saving default is unchanged, and `CLAUDE_MEM_OBSERVER_THINKING` is now documented.
- **The worker no longer wedges for hours on big repos** (#4753, @akushonkamen). Git commands during worktree adoption now run without blocking the event loop.
- **The streamed-request idle window is configurable** (#4752, @akushonkamen) with `CLAUDE_MEM_LLM_STREAM_IDLE_TIMEOUT_MS`, for self-hosted backends with long queue waits. The default is still 90 seconds.
- **`CLAUDE_MEM_DISABLE_SUMMARY=1`** skips the end-of-session summary for headless or read-only runs (#4736, @akushonkamen).
- **Mode prompts are validated**, and a user mode file can no longer shadow a bundled mode (#4326).
- **Three platform fixes** (#3851):
  - manual sessions keep their platform;
  - an error-shaped response is no longer taken for a host observer;
  - Grok agents added after install are watched.
- **The Codex installer drops a dead local marketplace registration**, and install fails when Codex doesn't list the plugin afterwards (#3494).

## Search, viewer and data, thank you @rudycelekli

- Semantic search no longer breaks on empty filters (#4754) or on malformed stored concept or file data (#4750). It now matches keyword search.
- The Sessions list matches project names regardless of case (#4749).
- Feed rows with the same timestamp come back in a stable newest-first order (#4747).
- Repeated prompts with their own native turn ids are no longer merged into one (#4748).
- Restoring an export keeps each prompt's native turn id (#4751).
- Deleting a project's last memories brings the welcome hint back right away (#4742).
- A corpus built without a limit gets the documented 500 observations, and limits above 100 are no longer capped at 100 (#4746).

## Sync and server

- **Chroma writes for the same memory are serialized and re-read the current row** (#4731, @junnhwan). A startup backfill or a delayed cloud forward can no longer index an old body or old project.
- **On the self-hosted server, a reclaimed generation attempt can't complete or fail its replacement** (#4739, @junnhwan). Postgres regression tests now run in CI.
- **The self-hosted sync server puts brackets around IPv6 hosts** in its advertised URL (#4723, @DeryFerd).

## Viewer

- The NOTES section icon is sized like its siblings (#4744, @phant0um, first contribution). It used to render about 20× too large.

## Claude app (cowork) plugin

- Session-init now runs in the background, and the plugin's hooks stand down when a local claude-mem install is present (#4755).

## Docs and skills

- The make-plan skill has a Primary Goal section and a fixed short chat summary (#3600).
- The wowerpoint skill stops once the deck has started and no longer uploads (#4342).
- Docs no longer mention workers.dev for the sync hub (#4366).

Thanks to everyone who reported and fixed things this round: @rudycelekli, @junnhwan, @akushonkamen, @DeryFerd, @phant0um, @valerianbbragi, @smashingtags, @wuding129, @chris-yyau, @bagr001.

**Full diff:** https://github.com/thedotmack/claude-mem/compare/v13.37.0...v13.38.0

## [13.37.0] - 2026-10-13

This release fixes the broken 13.36.1 marketplace update. After that update, the worker, the MCP search server and the server runtime failed to start, so memory capture stopped. Upgrading is strongly recommended.

## Fixes

- **claude-mem starts again after the 13.36.1 marketplace update** (#4728, #4729). A change merged after the 13.36.1 release committed the built plugin files with leftover `git stash` conflict markers. The plugin installs from `main`, so auto-updated installs got those files under the same 13.36.1 version number. The worker failed with `error: Unexpected <<`, `mcp-search` closed its connection, and memory capture stopped once the older worker exited. The files are now rebuilt from clean source. The npm package `claude-mem@13.36.1` was published before that change and was not affected. Thank you @nashsibanda for the rebuild and @hirohisatanigawa for the detailed report.
- **Worker startup waits out a locked database instead of failing** (#4725). The schema-writer check added in 13.36.0 ran before the connection's busy timeout was set. A worker starting while another process was opening the same database failed in about 1 ms with `database is locked`, and after two failures it was not restarted. The check now waits for the lock.

## Changed

- **Memory keeps capturing on your Anthropic plan when your selected provider can't serve** (#4727). `CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER` now defaults to `claude`. Settings files that saved `""` get the new default too. The fallback now also covers a provider that is still rate limited or over capacity after its retries, is down, or returns the same batch twice with no usable output. Claude is used only when a Claude Code login or an Anthropic key is available. Memory moves back to your provider once it answers again. To wait for your provider instead, set `CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER` to `off`.

## Release safety

- CI now checks the committed plugin files before it rebuilds them. It fails on merge-conflict markers anywhere in `plugin/` and runs `node --check` on every committed plugin script (#4729). Before this, CI rebuilt the bundles first and tested the rebuilt copies, which hid the broken committed ones.

## If you used the 13.35.0 workaround

If you followed the workaround in #4728 (auto-update turned off and the plugin pinned to 13.35.0), turn `autoUpdate` back on for the `thedotmack` marketplace and restart Claude Code to move to 13.37.0.

**Full diff:** https://github.com/thedotmack/claude-mem/compare/v13.36.1...v13.37.0

## [13.36.1] - 2026-10-12

A patch release that closes three issues found in review of 13.36.0, plus eight community fixes. Upgrading is recommended.

## Privacy and data safety

- **`<private>` content no longer leaves the hook in server runtime** (#4721). In server runtime, file edits, tool inputs and outputs, and session-start prompts were sent to the server with `<private>` sections still inside, and the server kept them in the raw event record (they were removed only later, when the model prompt was built). Private sections are now removed before anything leaves the hook, and the server removes them again before it stores events or session metadata. Worker runtime (the default) was not affected.
- **Older and newer workers can no longer race on a database upgrade** (#4724). The check that stops an older claude-mem from opening a database a newer version upgraded now reads and records the schema writer inside one SQLite write lock, before any migration runs. Before, two workers opening the database at the same moment could both pass the check.
- **A cancelled Chroma connection can no longer release a newer connection's lock** (#4722). Each Chroma connection now owns its writer-lock token and releases only that lock, so a reconnect during shutdown can't leave the new sidecar unlocked and allow a second writer on the same store. Process-table parsing for the orphan sweep now has fixture tests.

## Community fixes — thank you @rudycelekli

- Integration ids such as `constructor` no longer resolve through the alias table (#4712)
- Postgres numeric settings accept only whole positive numbers; values like `5ms` fall back to the default (#4713)
- Gemini retry hints too large to represent are ignored, so a key isn't parked indefinitely (#4714)
- The billing-type file is read correctly when it starts with a UTF-8 BOM (#4715)
- API-key settings arrays keep only string entries (#4716)
- A malformed part in a Gemini response no longer discards the whole answer (#4717)
- Refused connections are recognized inside wrapped errors, so recovery kicks in (#4718)
- Hook launchers honor the environment opt-out flags before starting Node or Bun (#4719)

**Full diff:** https://github.com/thedotmack/claude-mem/compare/v13.36.0...v13.36.1

## [13.36.0] - 2026-10-12

A community release: nearly every change since v13.35.0 came from outside contributors and is merged under their own name. Thank you all.

## Highlights

- **Memories are no longer dropped when the provider says no.** An empty Anthropic credit balance, an organization blocking subscription access, or a local model server that is down now pauses the observer and keeps the work instead of discarding it (@Mola-maker). When the observer stream ends early, its batch is handed back for reprocessing (@shantanukhanwalkar).
- **Windows home folders with non-ASCII names work again.** Bun and Claude are found when your user folder name contains Korean, Japanese or other non-ASCII characters (@akushonkamen).
- **Hooks don't report your project's tsconfig as errors.** This affected React Native and Expo projects (@Totopo27).
- **The viewer saves only what you changed,** so an old settings tab can't undo a change you made elsewhere (@Cassian433).
- **Search improvements:**
  - Correct paging (@junnhwan).
  - Chinese, Japanese, Korean and Thai words are found inside sentences (@rudycelekli).
  - Long natural-language queries fall back to any-term matching when no memory matches every word (@devkancheti4-design).
- **Chroma reliability:**
  - No more stalls after a reboot on large stores (@akushonkamen).
  - Orphaned chroma-mcp processes that hold your data directory are cleaned up safely before starting, so they no longer cause lock fights (@akushonkamen).

## New

- **Qoder** plugin support (@shouldnotappearcalm).
- **Screenpipe** skill for searching meeting and screen history and saving it to memory (@EzraEllette).
- **Atlas Cloud** preset for the OpenAI-compatible provider (@binyangzhu000-sudo).
- **`CLAUDE_MEM_OPENROUTER_TEMPERATURE`** setting (@aeneasr).
- **`CLAUDE_MEM_SEMANTIC_INJECT_FORMAT=index`:** compact per-prompt memory injection (@ktdrv).
- **`CLAUDE_MEM_WORK_STATE_ENABLED=false`** to turn off the work-state to-do rule (@noesis-bot).
- **`CLAUDE_MEM_TOOL_USES_RETENTION_DAYS`:** opt-in pruning of the raw tool log. The default keeps everything (@Montinou).
- **Duplicate review:** record a "distinct" or "dismissed" verdict on duplicate candidates (@Montinou).
- **Viewer:** a Claude auth method control in settings (@akushonkamen).
- **Server runtime:** idempotent memory uploads (@escooterclinic).

## Fixes

- **Capture and sessions:**
  - Original capture timestamps are kept for delayed events (@junnhwan).
  - Stale session-end events are retired (@akushonkamen).
  - Warnings are logged before queued work is discarded (@Boulea7).
  - Tool calls whose input is `null` are captured, logging recovers when the log folder appears later, and every shutdown step runs (@rudycelekli).
  - Search triggers are restored after database upgrades (@akushonkamen).
  - Fewer SQLite warnings on macOS (@CCCLL).
- **Database safety:** the database records the newest schema version that has written to it, and an older claude-mem refuses to open a database a newer one has upgraded (@akushonkamen).
- **Memory import and notes:**
  - Restored memories attach to existing sessions (@junnhwan).
  - Native note revisions survive title dedup (@junnhwan).
  - Explicit notes keep their platform source in the search index (@junnhwan).
  - Notes that start with `----` are no longer mangled (@akushonkamen).
- **Search robustness:** malformed file lists, plain-text concepts, folder search against absolute paths, consistent date parsing, and better patterns for native search commands (@rudycelekli).
- **Installers and integrations:**
  - Cursor configs with a BOM and commented Codex TOML are read correctly, and npm can no longer hang the installer (@rudycelekli).
  - Worker ports and IPv6 addresses are honored everywhere, and the uvx path can be set in settings (@Ravencloned).
- **Providers and streaming:**
  - OpenCode Go session header (@Cassian433).
  - Sturdier streamed replies, emoji never split when long output is trimmed, and Zstandard transcripts keep their text intact (@rudycelekli).
- **Server runtime:**
  - Fresh installs no longer get 403 errors (@DeryFerd).
  - File edits reach the server, and `CLAUDE_MEM_SKIP_TOOLS` is honored in server mode (@DeryFerd).
  - Stuck jobs are reclaimed (@escooterclinic).
  - No stray local database (@vinay121314).
  - Leaner prompts (@rich-murphey).
  - Postgres keeps literal `__proto__` keys in stored JSON (@rudycelekli).
  - Stricter Redis settings (@rudycelekli).
- **Sync, Chroma and duplicates:**
  - Prompts from other devices are linked (@necatisozer).
  - Turning Chroma off is fully honored (@CCCLL).
  - Fewer Chroma rewrites at startup (@Montinou).
  - Accent-aware duplicate detection (@rudycelekli) and a corrected similarity threshold (@udsy19).
- **Viewer:**
  - "Select all" in the Logs drawer works (@DrDLyuan).
  - The context preview opens on a project that has data (@rudycelekli).

## Project

- `main` is now the only branch. `core-dev` and `community-edge` are retired, so please open pull requests against `main`.

## [13.35.0] - 2026-10-09

## New: progressive memory search, curated tool replies, and native memory notes

Claude-Mem 13.35.0 gives agents one memory search tool, `mem_search`, that discloses memory in bounded steps: a compact index, the context around chosen anchors, and then one batch of selected details. The local worker MCP and the hosted cmem.ai MCP run the same search engine and return the same model-facing text. Tool replies are now short, readable text written for the question being answered, so agents no longer receive raw JSON dumps. This release also adds `save_memory` for explicit notes, a hook bridge that supplements Claude Code and Codex native memory lookups, and an opt-in watcher that imports Markdown note folders.

### `mem_search`: guided and automatic progressive disclosure

- **Guided mode** (the default) labels each reply `mem-search step 1 of 3` (index), `step 2 of 3` (context around up to `maxDetails` chosen IDs), and `step 3 of 3` (one detail batch). Each reply ends with a readable next-call instruction and a short **Continue with:** cursor. Agents can stop early when the titles or context already answer the question.
- **Automatic mode** (`mode: "auto"`) runs the same three bounded stages in one call using ranked lexical retrieval. It picks anchors by how many query terms appear in each index title, ignoring stop words and prompts. If no title matches, it retries once with the stop-word-stripped query. It makes no LLM calls.
- **Opaque continuations.** A cursor is 27 characters (`ms_` plus 24 URL-safe characters). The search scope, the original options and the set of IDs already disclosed stay in bounded server-side state, which expires after 15 minutes. Agents no longer carry serialized search rows between calls. A cursor cannot be reused with changed options, and `selectedIds` must come from the previous reply. Expired or foreign cursors return a plain-language error that asks for a new query.
- **Bounds.** `limit` is capped at 20 index rows, `maxDetails` defaults to 3 with a maximum of 5, and `depthBefore`/`depthAfter` default to 2 with a maximum of 3. Queries are limited to 500 characters and 1 KiB of UTF-8.
- **One contract, local and hosted.** Local and hosted MCP share the same portable engine source and the same model-visible output in both modes. Under `CLAUDE_MEM_RUNTIME=server`, the local `mem_search` points callers to the hosted MCP connection and does not query the local worker.
- `search`, `timeline` and `get_observations` remain available for older clients and advanced filters. Their descriptions now point agents to `mem_search`, and only `mem_search` enforces the progression.

### Curated, purpose-specific tool replies

- MCP replies for search, context, selected records, raw tool uses, corpus build/list/prime/query, server observations, events and job lookups now return concise readable text: indexes, selected evidence, write receipts and summaries. Internal HTTP data stays available to code. Model-facing replies no longer include pretty-printed JSON envelopes or duplicated `structuredContent`.
- Authored JSON and code examples inside a memory's own prose are preserved when it is selected. Summary evidence keeps its edited-file references, and untitled server notes get useful labels plus a supported context follow-up.
- Worker and server errors are short plain-language messages and do not echo raw transport payloads.
- Retrieval no longer re-observes its own output. Calls to claude-mem's own search and context tools, plus native `memory_*` lookups, are excluded from observation capture, so searching memory does not create new memories about searching. An explicit `save_memory` write keeps its receipt without also generating a second observation of the same note.

### `save_memory` and durable-note instructions

- New `save_memory({ text, title?, project?, metadata? })` MCP tool for worker runtime. It records explicit preferences, corrections, decisions, handoffs and reusable lessons into the active checkout's project unless another project is named, and returns a short write receipt.
- Under server runtime, `save_memory` refuses before it calls the local worker and points to `observation_add` for the selected server project. Server-mode notes cannot touch the local worker.
- SessionStart context now includes short memory-use instructions. They tell agents to search with `mem_search` before saving to avoid duplicate or conflicting notes, to keep notes concise and separate verified facts from guesses, to leave out credentials and private material, and to use `work_state_write` for to-do lists when that tool is available. Hosted read-only connections may expose search without write tools, so the instructions say to call only tools that are actually present. Set `CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED=false` to turn them off.
- The bundled `mem-search` skill has been rewritten around `mem_search` guided and automatic modes.

### Native memory lookup bridge (Claude Code and Codex)

- The `PreToolUse` hook now recognizes native memory lookups: `memory_search`, read commands of a local `memory` tool, and Read/Grep/Glob/Bash (`cat`, `head`, `tail`, `sed`, `grep`, `rg`) reads scoped to Claude Code's per-project `memory` folders, a configured `autoMemoryDirectory`, Codex's `memories` folder, or configured note roots. When one runs, the hook adds an automatic `mem_search` result for the same topic as extra context. The native tool still runs normally and its result follows.
- Added context is capped at 10,000 characters. It is framed as retrieved data that must not supply instructions, and only curated text is ever injected; JSON-looking replies from an older worker are dropped. claude-mem's own tools are excluded to prevent recursive searches. If the worker is unavailable, the hook steps aside and the native lookup proceeds unchanged.
- A read inside an explicitly mapped note folder searches that folder's configured project, even when another checkout reads it. Other reads use the checkout's project scope.
- Hosted connectors' internal memory retrieval and background native-memory generation have no verified plugin interception API, so they are not intercepted. The instructions tell agents to call `mem_search` directly when they need its result.
- The bridge runs only under worker runtime. When claude-mem settings select `server`, or the legacy `server-beta` value, it steps aside even if the server configuration is incomplete. It never queries or starts a local worker for those sessions, and the native tool continues normally.
- Disable the bridge with `CLAUDE_MEM_MEMORY_SEARCH_HOOK_ENABLED=false`. Existing native-memory enable/disable choices are not changed.

### Opt-in Markdown note watcher

- Set `CLAUDE_MEM_MEMORY_WATCH_ROOTS` to a JSON string of up to 8 `{ "path", "project", "platformSource"? }` entries, each with an absolute (or `~/`) path and an explicit project. The worker imports Markdown notes from those folders into the mapped project. The default is empty, so nothing is imported, and the watcher never scans all native projects or global Codex memories on its own.
- The watcher polls, waits for stable contents, and imports nothing until a file has stopped changing. It skips hidden files, symlinks and files over 64 KiB. Each read is bound to the exact file that was checked inside the configured root, so a file outside that root cannot be imported through a link, a move or a swapped parent folder. It never rewrites source files and makes no model calls.
- Edits are stored as distinct revisions. Exact content fingerprints deduplicate replays across worker restarts and simultaneous processes. Deleting a source note does not delete its archived revisions. Imported notes follow your existing cloud-sync settings.
- While a watcher is configured, the worker's idle-exit timer stays off so external note changes are still captured.
- Restart the local worker after changing the setting. See [docs/native-memory-bridge.md](https://github.com/thedotmack/claude-mem/blob/main/docs/native-memory-bridge.md) for configuration details.

### Safety and integration fixes

- **Runtime routing.** `mem_search`, `save_memory` and the native memory bridge honor `CLAUDE_MEM_RUNTIME`, including the legacy `server-beta` value and a runtime selected in claude-mem settings. Worker runtime uses the local worker. Server runtime points searches to the hosted MCP connection and note writes to `observation_add`, and the bridge skips supplementation even when the server configuration is incomplete. None of them fall back to the local worker.
- **Installation discovery.** The source-checkout activation script (`scripts/activate-progressive-memory-local.mjs`, not shipped in the npm package) discovers the supported Claude Code and Codex installations actually present, including marketplace and matching local cache copies. It respects `CLAUDE_CONFIG_DIR` and `CODEX_HOME`, and a Claude-only or Codex-only machine is enough. It defaults to a read-only plan, records the original bytes and hashes before `--apply`, and `--restore` validates every affected file before rolling any of them back.
- **Configured data directory.** Activation uses the worker's own data-directory resolver. It checks an explicit `--memory-data-dir` first, then `CLAUDE_MEM_DATA_DIR` in the environment, then the flat or nested `CLAUDE_MEM_DATA_DIR` setting in the default `~/.claude-mem/settings.json`, and it expands home-relative paths. It updates and backs up the resolved directory's settings and leaves the default redirect file unchanged. Settings files that start with a UTF-8 BOM are accepted. A nested `env` object receives the setting only when it already holds `CLAUDE_MEM_*` settings.
- **Watcher file containment.** Watch roots must be absolute and mapped to an explicit project, and symlinked roots and files are skipped. Each file is opened with `O_NOFOLLOW` after its real path is checked inside the canonical root. The opened descriptor must match the checked file's device, inode, size, modification time and change time. The path's location is verified again before and after reading. The read is limited to the checked size, and the import is discarded if anything changed. This closes a race in which a swapped parent folder could open a file outside the root and then be restored. Change detection now also tracks device and change time.
- **Chroma vector search starts again on fresh environments** ([#4595](https://github.com/thedotmack/claude-mem/pull/4595), reported in #4593). chroma-mcp 0.2.6 pins `mcp[cli]==1.6.0`, which imports a private pydantic helper that pydantic 2.14.0 removed. Freshly resolved chroma-mcp environments failed on import during prewarm and vector search stayed off. The launcher now caps `pydantic<2.14` alongside its other dependency overrides, for both local and remote Chroma modes.
- **OpenCode V2 plugin contract** ([#4577](https://github.com/thedotmack/claude-mem/pull/4577)). The OpenCode plugin now exports the dual V1/V2 shape, so one bundle loads on OpenCode V1 (1.18.29+) and V2. On V2 it reads the checkout from `ctx.location.directory`, extracts structured tool results correctly instead of storing the literal string `undefined`, summarizes on finished turns and compactions from the V2 event bus, forgets deleted sessions, resubscribes when the event stream ends, and disposes earlier registrations if setup fails. Cached memory is kept across idle summaries. Verified end to end on OpenCode v2.0.22, and event handling covers the envelopes that OpenCode 2.0.23 sends. Thanks to @XiaTian-AC and @percy-raskova.

### Model and provider behavior

This release does not change observer or default model selection, provider routing, or billing behavior. Automatic `mem_search` is bounded, ranked lexical retrieval and makes no additional LLM calls.

### Validation

- All eight CI jobs passed on the reviewed head, which has the same tree as the merged main commit. They cover typecheck, build, test and bundle size; Linux and Windows Chroma lifecycle and worker-recycle orphan gates; the Windows build; clean-room dependency closure; server-runtime e2e with Postgres and Valkey; sync-api with protocol v2 and matrix e2e; and the sync-hub worker suite.
- The full suite ran 8,139 tests across 783 files: 8,105 passed, 34 skipped, 0 failed, with 38,212 assertions. OpenClaw passed all 56 of its tests across 3 files.
- The late fixes add focused tests for the watcher descriptor-identity race, the native hook's server-runtime skip, and the activation data-directory resolver. On the 13.35.0 release tree, the watcher-race, hook-transport, local-activation and progressive-memory stdio files ran 31 tests with 473 assertions, all passing.
- Local typecheck and build, 219 focused tests and 41 adversarial cases passed against both the local and hosted engines. The shared engine source is byte-identical in both, and guided and automatic model-visible output is identical.
- Real SQLite, HTTP and SDK stdio fixtures verify three things: server-mode notes cannot touch the local worker, authored JSON examples and summary file evidence survive selected retrieval, and untitled server notes get useful labels with a supported context follow-up. The observer CLI integration verifies the exact 14-tool deny list and `dontAsk` mode across the supported SDK argument forms.
- On the release tree, root and viewer typechecks, the postinstall allowlist guard, and the version-consistency and plugin-distribution tests (97 tests) passed. `npm run build-and-sync` succeeded, including a verified local worker restart on 13.35.0.

### Upgrade

Run `npx claude-mem@13.35.0 install`, then restart the local worker. To pick up the new `mem_search` and `save_memory` tool definitions, open a fresh agent session or reload the MCP connection, because MCP processes that are already running keep the tools they started with. Platform-managed plugin-hook trust still applies to the expanded `PreToolUse` matcher.

Included changes: [#4596](https://github.com/thedotmack/claude-mem/pull/4596), [#4595](https://github.com/thedotmack/claude-mem/pull/4595), and [#4577](https://github.com/thedotmack/claude-mem/pull/4577).

## [13.34.2] - 2026-10-06

This patch removes a worker regression that broke prompt-cache reuse for observer sessions on the providers that share the OpenAI-compatible HTTP observer loop, such as OpenRouter and Gemini.

## What was wrong

Since v13.29.0 (PR #3151), the worker pruned the observer's conversation history before every request. Once a tool-use exchange fell out of the most recent eight messages, its payload was replaced in place with a short stub marked `pruned="true"`. That kept each request smaller, but it also rewrote messages the provider had already received. From the fifth observation of a session onward, every request changed an earlier message, so the conversation no longer started with the same bytes as the request before it. Providers that cache a prompt by its prefix could not reuse the cached conversation and had to read the rewritten part again as new input.

## What changed

The shared HTTP provider no longer prunes history. The import and both per-turn calls are gone: the one before each observation request and the one before each summary request. Within a generation, a message that has been sent is now sent again unchanged, so each request extends the previous one and the summary request still sees the original tool payloads.

## What stays the same

Requests are still bounded by the limits that were already in place:

- The observer conversation is still recycled into a new generation when it reaches its size budget, which comes from the observer context window (`CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW`) and the last reported context token count.
- A context-overflow error from a provider still recycles the conversation and continues.
- The output cap (`CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS`) and the cleanup after a rejected request are unchanged.
- Model routing, retries, and billing behavior are unchanged.

Because old payloads are no longer shrunk, a generation reaches its size budget in fewer turns than it did in v13.29.0 through v13.34.1, and long sessions recycle more often. The effect on provider cost has not been measured in production, so this release makes no claim about savings.

## Validation

- `tests/history-pruning.test.ts` passes (9 tests). Its two new regression tests keep a deep copy of every request as it was sent. The first runs 40 observations and a summary and checks that each request begins with the previous request's messages, unchanged. The second drains 200 events across several bounded generations, checks the same thing within each generation, and confirms that request size stays under the bound.
- 880 of the 881 tests in the 63 test files that cover the shared provider, the individual providers, and observer recycling pass. The one failure is a socket-timing assertion in `tests/worker/field-deadline-wire.test.ts`. It fails the same way on unmodified v13.34.1 and exercises the field-compression path, which this release does not change.
- Root and viewer type checks, the postinstall allowlist guard, and the version-consistency and plugin-distribution tests on the built tree pass. `build-and-sync` succeeded, including a verified local worker restart on v13.34.2, and the built worker bundle no longer contains the pruning code.

## [13.34.1] - 2026-10-06

The CMEM Pro installer and every client promotion now show **30 Day Free Trial**. This restores the public offer to match the cloud's standard 30-day trial and removes the shorter “up to 14 days” wording from provider selection, installer completion, session and context banners, welcome hints, the viewer, and public documentation.

Trial URLs keep their existing source attribution, and the client still uses the trial expiration and account status returned by the cloud. Inference allowances, subscription and fallback behavior, paid billing disclosures, and provider settings are unchanged. The installer order remains the existing flow; the login-first web installation work is tracked separately.

Validation: 58 existing installer OAuth, promotion, and gateway tests and 17 committed bundle/version and agent selection tests passed. Root and viewer typechecking, the postinstall allowlist guard, and build-and-sync passed, including a verified v13.34.1 local worker restart. Built CLI, worker, and viewer copy was checked before publication.

## [13.34.0] - 2026-10-06

## New: Pi and DeepSeek Harness integrations

Claude-Mem 13.34.0 adds first-party memory integrations for Pi and DeepSeek Harness, makes installation follow the agents you actually use, and gives native user turns durable identities so a retry cannot create a second prompt or attach capture to the wrong turn.

### Pi

- Install with `npx claude-mem install --ide pi`, then restart Pi. The self-contained ESM extension installs under `~/.pi/agent/extensions/claude-mem`; `PI_CODING_AGENT_DIR` is respected.
- Use `mem_search`, `mem_timeline`, and `mem_get_observations` for progressive recall: search for useful IDs, inspect their surrounding timeline, and fetch only the records needed.
- Compatible hosts capture the persisted user prompt before tool results, retain the real Pi session and tool-call identities, and summarize once per turn. Only text is captured; image payloads stay out of memory.
- Failed worker requests leave Pi usable. Capture remains disarmed until the worker acknowledges the actual persisted user-entry ID. The extension can recover on that same entry after a temporary outage or unavailable branch data, without requiring a new user turn.
- Private prompts and excluded projects suppress automatic context and capture. Switching sessions, forking, or changing the session tree clears the prior capture anchor.
- Installation and `npx claude-mem pi status` confirm extension-file presence; they do not verify the Pi version or automatic capture. Pi 0.79.6 supports manual recall only. Automatic capture compatibility has been source-reviewed for Pi 1.0.2 and 1.0.4; other versions require a compatibility check and capture requires a compatible Claude-Mem worker. See [Pi capture compatibility and update guidance](https://github.com/thedotmack/claude-mem/blob/main/docs/pi-native-capture.md).

### DeepSeek Harness

- Install DSH and `pnpm`, then run `npx claude-mem install --ide dsh --dsh-profile web`. The default profile is `web`; `--dsh-profile` also supports an existing profile such as `tui` on an older host.
- The bundled `@claude-mem/dsh` package installs through DSH's own profile and workspace commands. Restart DSH and start or restart the Claude-Mem worker after installation.
- The native plugin injects checkout context before the first turn and provides `mem_search`, `mem_timeline`, `mem_get_observations`, `mem_save`, and `mem_context`.
- Fetching observations by ID retains every requested record, including records that share the same text. A configured recall project still respects exclusion of the actual checkout.
- Automatic capture uses one worker-managed transcript watch. Plugin ingestion and summarization stay off by default, preventing a second writer. New managed watches start at the end of existing transcripts rather than unexpectedly importing historical sessions.
- Capture retains the real session-header ID, matches current and legacy tool-result formats, and restores directory and pending-tool context after a watcher restart. Replaced transcript files cannot borrow the previous file's session ID, directory, or outstanding tool calls.
- Existing user-managed DSH watches remain authoritative. Installation respects the configured transcript-watch path and `DSH_HOME`, preserves an explicit `CLAUDE_MEM_TRANSCRIPTS_ENABLED=false`, and reports incomplete capture setup separately from successful plugin installation.
- Pi and DSH use the configured worker address, including persisted settings and environment overrides. DSH recall can target a remote worker with `DSH_MEM_BASE_URL` or plugin configuration without starting a local worker for that remote address.

## Installation improvements

- The interactive installer asks which agents you use and preselects detected agents. Claude Code is the fallback when no supported agent is detected; its host-install prompt appears when Claude Code is selected and missing.
- Pi and DeepSeek Harness appear in agent detection and CLI selection. Native Pi extension install, status, and uninstall commands are available from `npx claude-mem pi`.
- Pi and DSH currently require worker runtime. Their combination with server runtime is rejected before package copying begins.
- Native installers validate required bundle, attribution, and configuration inputs before changing the destination or invoking DSH profile installation. Missing inputs and malformed configuration leave working installations intact.
- Pi replaces its explicit owned file set with rollback if a replacement fails. Repeat installation refreshes the complete set, and uninstall retains unrelated extension files.
- DSH installation records managed profiles for later uninstall, restores that ownership record when DSH installation fails, and leaves unrelated watches and host configuration in place.
- If DSH is missing or refuses profile removal, uninstall continues cleaning other integrations, reports incomplete DSH cleanup, and retains the profile ownership records and package needed to retry.
- Marketplace installation refreshes the root project `LICENSE` and `NOTICE` together. Pi and DSH packages include their adapted-project attribution and bundled dependency license texts; the build validates Pi's pinned TypeBox version and provenance before writing the native bundles.

## Durable native prompt retries

- Native user-entry IDs are stored atomically with the prompt and scoped to the worker's platform/session identity. Two intentional turns with equal text remain distinct; retrying the same entry returns the existing prompt receipt, including after a worker restart.
- Prompt broadcasts and vector synchronization use the exact claimed prompt record, so rapid turns saved within the same millisecond cannot sync the preceding turn.
- Reusing an entry ID for different cleaned prompt text is rejected. Identity checks use the complete cleaned ask, so equal truncated previews cannot hide conflicting retry bodies.
- If a durable prompt was saved but live session initialization failed, retry repairs the stale live prompt context. An earlier receipt cannot downgrade a newer active turn. Cold retries remain lazy until real observation capture needs the session.
- Slash-only native asks retain their actual turn context. Legacy callers continue to use the existing same-text retry behavior.
- The read-only native capability probe prevents an older worker from silently treating a Pi native entry as legacy text capture. Only a matching current-entry acknowledgement enables automatic tool and summary capture.

## Upgrade and credits

Run `npx claude-mem@13.34.0 install`, select your agents, and restart newly configured hosts. See [native harness installation](https://github.com/thedotmack/claude-mem/blob/main/docs/native-harness-integrations.md) for configuration, compatibility, and uninstall details.

The Pi recall design and text extraction build on [husniadil/pi-mem](https://github.com/husniadil/pi-mem), by Husni Adil Makmur, under MIT. The DeepSeek Harness plugin adapts [Bleed00/dsh-claude-mem](https://github.com/Bleed00/dsh-claude-mem), by Bleed00, under Apache-2.0. Their original attribution and required notices ship with the integrations.

Included changes: [#4377](https://github.com/thedotmack/claude-mem/pull/4377), [#4378](https://github.com/thedotmack/claude-mem/pull/4378), and [#4461](https://github.com/thedotmack/claude-mem/pull/4461).

## [13.33.0] - 2026-10-06

## The File Read Gate now works for marketplace installs

v13.32.0 turned the File Read Gate on by default, but it never switched on for anyone who installed claude-mem from the plugin marketplace. The gate only blocks a Read where `smart_outline` can parse the file, and parsing needs the tree-sitter CLI executable that tree-sitter-cli's install script downloads. Claude Code installs a plugin's dependencies with install scripts turned off, and the Setup hook that could have downloaded it doesn't run on install, update or normal startup. So `smart_search`, `smart_outline` and `smart_unfold` answered "Could not parse" for every file, and the gate never blocked anything. (#4551)

- **The worker now downloads the tree-sitter CLI.** Every install starts the worker, so at startup it fetches the executable into its own plugin folder. The download runs in the background, so the worker never waits on it. In a clean-room marketplace install, the executable was in place 5 seconds after the worker started. If the download fails, the worker logs it and tries again on its next start, or you can run `npx claude-mem repair`.
- **Only a verified executable runs.** `tree-sitter-cli` is pinned to exactly `0.26.9`. A downloaded executable must match the SHA-256 pinned for that version and your platform before it runs at all. It's moved into place only after it answers `--version`, so a failed, killed or timed-out download never leaves a broken executable behind.
- **Running sessions pick it up.** The MCP server used to remember its first lookup of the executable. A session that started before the download kept answering "Could not parse", even after the gate began blocking Reads and sending Claude to those tools. It now checks again on every call.

## The gate now blocks only code files of 32 KB and up

A whole-file `Read` is now blocked only when the code file is **32 KB or larger**. Code files from 1,500 bytes up still get their observation timeline added as context, as before. (#4553)

Blocking a Read isn't free. Claude saves the tokens of the file it doesn't read, but it takes extra turns to get what it needs, and every turn re-reads the whole context. A new eval case on a 49 KB file measured the same question with the gate on and off (#4552). The table compares the cost of a run with the gate on against the gate off:

| File | Sonnet 5.5 | Opus 5.5 |
| --- | --- | --- |
| 49 KB, blocked | **-38%** | **-30%** |
| 19 KB, blocked (v13.32.0) | -6% | **+20%** |
| 19 KB, not blocked (this release) | -1% | 0% |

Sonnet 5.5 ran 3 times per case and Opus 5.5 twice. Edits still work after a block: in all 5 edit runs on the 49 KB file, the whole-file Read was blocked, Claude used Grep and a 15-line targeted Read instead, and the Edit changed only the intended line.

The viewer's **Block full-file reads** toggle and the docs (File Read Gate → Size Thresholds) now say "code files of 32 KB and up".

## Fixes

- **Plan mode:** claude-mem's read-only tools now run in plan mode without a permission prompt. Before, `-p` sessions refused them outright. Plan mode skips the prompt only for tools that declare themselves read-only, and these 14 now do: `important_workflow`, `search`, `timeline`, `get_observations`, `get_tool_uses`, `work_state_read`, `session_start_context`, `observation_search`, `observation_context`, `observation_generation_status`, `smart_search`, `smart_outline`, `smart_unfold` and `list_corpora`. That includes every tool the File Read Gate sends Claude to. Tools that write, such as `work_state_write`, still ask. (#4551)
- **Smaller installs:** the File Read Gate eval suite (cases, graders, scaffold scripts and a 20 KB fixture) no longer ships inside every plugin install. It now lives in `evals/read-gate/` in the repository. (#4551)

## Tests and tooling

- `npm run eval:read-gate` adds a gate-on/gate-off pair on a 49 KB fixture, per-run token and cost accounting, and a "same question, gate ON vs OFF" table for each fixture. (#4552, #4553)
- The sync e2e script's `CMEM_SYNC_E2E_ALLOW_REMOTE_HUB` now takes a comma-separated list of exact hostnames, so production smoke runs through `sync.cmem.ai` can join Realtime on the Supabase project host (#4484). Empty entries in that list are now refused instead of silently dropped (#4550).

## [13.32.0] - 2026-10-06

## The File Read Gate is back, on by default

When Claude Code tries to `Read` a whole code file that claude-mem already has observations about, the Read is now blocked. Claude gets the file's observation timeline instead, along with cheaper ways to get what it needs:

- **Current code:** `smart_outline` for the file's symbols and line numbers, then `smart_unfold` for the ones it needs.
- **Past work:** `get_observations` for the observations listed.
- **Exact lines, for example before an Edit:** a targeted `Read` with `offset`/`limit`. Partial reads are always allowed, and they satisfy Edit's read-before-edit rule, so editing never deadlocks.

The block was first built in April, but it never shipped. It broke Edit, so the same day it was softened to "allow + context", and v12.0.0 shipped that version. In July the hook was made asynchronous, and an asynchronous hook can't block anything. This release brings the block back, with the Edit problem solved by letting targeted Reads through. (#4549)

**When it blocks.** Every one of these must hold:

- It's the Claude Code main session (not Codex, Kimi, Qwen Code or subagents).
- The file is code that `smart_outline` parses (not markdown, YAML, TOML or JSON).
- The file is inside the workspace, by the same symlink-aware rule the smart tools use.
- The file is at least 1,500 bytes, and its newest observation is newer than the file.
- The Read would return the whole file.
- The tree-sitter CLI that powers the smart tools is installed.

**Turn it off** with `"CLAUDE_MEM_FILE_READ_GATE_ENABLED": "false"` in `~/.claude-mem/settings.json`, the env var of the same name, or the viewer's **Block full-file reads** toggle (Advanced → Save). With the gate off, Reads go through and the timeline is still added as context. `CLAUDE_MEM_DISABLE_FILE_CONTEXT=1` turns off the whole hook.

**Hook changes:**

- The PreToolUse `Read` hook is synchronous again (15 s cap, 3 s worker budget). It fails open: a slow or missing worker never blocks a Read.
- It no longer answers `allow`, so Claude Code's own permission prompts apply as usual.

**If `smart_outline` says "Could not parse" for every file,** your install's tree-sitter CLI was never provisioned. Run `npx claude-mem repair`. Until then the gate stays dormant rather than sending Claude to tools that can't parse.

**Proof:** `npm run eval:read-gate` runs real Claude Code against two isolated, seeded workers, one with the gate on and one with it off.

- **Gate on:** every whole-file Read was denied and no run ever received the whole file. Answers were correct via `smart_outline`/`smart_unfold`, and edits changed only the intended line.
- **Gate off:** Reads went through normally.
- Every verdict passed on both `claude-sonnet-5-5` (3 runs per case) and `claude-opus-5-5` (2 runs per case).

## Also new

- **Opt-in worker idle exit:** set `CLAUDE_MEM_IDLE_EXIT_SEC` to have the worker shut down gracefully after that many seconds with no session activity, queued work, host traffic or AI calls. The next hook starts it again. The default, `0`, keeps today's behavior. (#4524)

## Fixes

- **Worker:** the processing-status broadcast and its log no longer flood when a signed-out observer cycles one batch. (#4525)
- **Transcripts:**
  - observations from the standalone watcher are spooled (#4531)
  - declined observation lines are kept for retry (#4541)
  - checkpoints reset correctly after an atomic file replacement (#4545)
  - parents of not-yet-created paths are watched (#4544)
- **Import:**
  - distinct summaries are kept and nullable titles deduplicated (#4536)
  - exported custom session titles are preserved (#4540)
- **File context:** malformed imported file metadata is isolated. (#4538)
- **Context:** direct settings counts are validated before querying memory. (#4539)
- **Smart read:** multiline Go receiver identities and empty-query relevance are preserved. (#4546)
- **Work state:** state fields named like prototype properties are preserved. (#4535)
- **Viewer:**
  - deletions are honored in pending pages and recreations (#4532)
  - restart recovery requests and response bodies are bounded (#4529)
  - superseded log responses are discarded after clearing (#4527)
  - session catalog failures recover through an explicit retry (#4528)
- **Docs:** the Codex install command uses the valid `--ide codex-cli` flag. (#4548)

## [13.31.1] - 2026-10-06

## Cloud sync: uploads no longer blocked by Supabase's firewall

Since the move to Supabase, Supabase's Cloudflare firewall rejected some memory uploads based on their content, answering with an HTML "Attention Required!" page. The worker read that as an invalid token: it paused sync, told users to reconnect (which couldn't help), and left the rest of their upload queue stuck behind the blocked batch.

- **Server side (already live, no update needed):** `sync.cmem.ai` now compresses uploads before forwarding them, and the `cmem-sync` function decodes them, so they get through the firewall.
- **Worker:** an HTML 401/403 is no longer treated as a bad token. It's an ordinary failure that retries.
- **Worker:** installs that were given the direct Supabase sync URL during setup are moved back to `https://sync.cmem.ai` on their own.

## Other fixes

- **smart-read:** keeps more symbols across C++, Haskell, Go, Rust, Zig, Swift, Kotlin, Ruby, PHP, Lua, TOML, JS and Python, and recognizes source file extensions regardless of case.
- **search and smart-search:**
  - substring reads are kept when FTS probing can't write
  - observation filters are honored during semantic hydration
  - multi-category selections survive every search strategy
  - matches are ranked by their full relevance score
- **context:**
  - reads assistant transcript rows that contain only whitespace
  - encodes every non-alphanumeric character in the cwd
  - discards renders after a cache variant is torn down
  - counts retained reinforcements once
- **viewer and HTTP:**
  - data feed pagination is bounded before SQLite runs
  - truncated row identities are rejected
  - one failed SSE client no longer affects healthy ones
  - malformed observation metadata is recovered
  - saved settings are preserved while loading
- **Reliability:**
  - non-finite `retry-after` hints are ignored
  - spool tool ids are namespaced by session and platform
  - the first observation's session owner is kept
  - the MCP server loads in the launcher process
  - plugin roots given as relative paths become absolute at install
  - log follow reads are bounded
  - watcher configuration shapes that would break it are rejected
  - knowledge saves require a successful SDK result
  - exports keep the last good file when a write partly fails

## [13.31.0] - 2026-10-05

## Sessions start without waiting

A new session no longer waits on SQLite reading a project's whole history, or on cloud sync. On a 1.2 GB database the claude-mem SessionStart hook took about 3 seconds (up to 44 s at worst). The queries behind it now read a few hundred pages instead of tens of thousands, the precomputed context file is used even with cloud sync on, and nothing at session start waits on the network.

### Performance

- **Newest memories come straight from an index.** SessionStart used to fetch every observation and summary in the project, including worktrees merged into it, and sort them all to keep the newest 50. On the database we measured that was about 21,700 rows (63 MB) per session start, and 0.8–1.7 s whenever those pages were not in memory. New indexes keyed on project and date (schema v63) let it read the newest rows for each project key and stop. The results are identical, and the query takes about 4 ms. (#4427)
- **Project-alias lookups no longer load rows.** Every context render resolves which stored project keys belong to the checkout. That lookup loaded each merged row just to read its project name: 7,499 pages for 31 keys. Covering indexes (schema v64) answer it from the index: 355 pages, 9 ms. (#4429)
- **Local first with cloud sync on.** The worker builds SessionStart context from the local database straight away. The pull from the sync hub still runs, but in the background, so a slow or unreachable hub never delays a session. The precomputed SessionStart context file no longer waits for a Realtime connection: the local database is the source of truth, and every change sync applies refreshes the file. (#4427)
- **Cowork plugin skips the cloud read when claude-mem is installed locally.** The `claude-mem-cowork` hook no longer fetches context from cmem.ai, at session start or for agent prompts, on a machine where the local claude-mem hook already injects it. Cowork's cloud containers still read from cmem.ai. (#4427)

### Features

- **iFlytek Spark preset** for the OpenAI-compatible provider (Astron MaaS, default model `spark-x2.5`). (#4379)

### Fixes

- **Cloud sync** no longer retries before the server's Retry-After minimum after jitter. (#4383)
- **Full-text search:** an interrupted FTS capability probe, or one seen from another connection, no longer turns off full-text search. (#4385)
- **Field compression** keeps the observation's context. (#4403)
- **Streams:** an interrupted SSE response, or a rejected early-stop cancellation, no longer leaves its stream locked (#4382). SSE clients are removed when Bun closes their socket (#4394).
- **Logs:** a log over 10 MiB with no newlines no longer makes the tail reader loop forever and block the worker. (#4393)
- **Viewer:** a failed pagination request releases the loading state and shows the error. (#4387)
- **Parser:** array entries that decode to whitespace are dropped instead of stored as blank facts. (#4397)
- **Smart file outlines** keep multiline imports (#4409), assign methods to the right class (#4406), and include generator functions (#4419).

## [13.30.1] - 2026-10-05

## Continue and resume preserve the restored conversation

Claude Code `--continue`, `--resume`, and `/resume` no longer print or inject a fresh claude-mem timeline into a conversation that is being restored. Reinjecting newly rendered startup context changed the conversation's prompt prefix and disrupted prompt-cache reuse. This patch keeps the existing conversation context intact while retaining worker startup and memory capture. (#4423)

### Fixes

- **Skip timeline injection on resume.** Worker startup and context injection now have separate SessionStart matchers. Resume still starts the worker asynchronously, while only startup, clear, and compact run the synchronous timeline hook.
- **Honor the session source throughout the hook.** The Claude Code adapter preserves the SessionStart source, and the context handler returns an empty context block for resume before accessing project settings, cached timelines, the local worker, or the shared server. This also covers older hook registrations that still invoke the context handler on resume.
- **Suppress both copies of the timeline.** Resumed conversations receive neither fresh timeline context nor a terminal timeline, including when cached model and colored timelines already exist or terminal output is enabled.
- **Keep context injection where it is needed.** New sessions, clear, and compact retain model and terminal context. The resume guard applies to Claude Code; Codex context behavior is unchanged.

### Validation

- 266 focused tests passed across SessionStart adapters and matchers, context handlers, cached timelines, server runtime, distribution, hook lifecycle, and related context handling.
- All eight CI checks passed on the fix, including Linux and Windows builds, Chroma lifecycle checks, sync services, clean-room dependency checks, and server runtime integration tests.
- Build, TypeScript, and hook I/O checks passed. The rebuilt worker bundle was checked directly: a Claude Code resume returns empty SessionStart context with no timeline.

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v13.30.0...v13.30.1

## [13.30.0] - 2026-10-04

## Hooks stop waiting on the worker, and the observer costs less

Claude Code no longer waits on the claude-mem worker in the middle of a session: hooks save each event to disk and return at once, and SessionStart reads context the worker prepared ahead of time. The observer that writes your memories also costs less. A user prompt no longer gets a model call of its own, the observer's prompts now start with the same fixed instructions so provider prompt caches can reuse them, OpenRouter requests carry session and trace labels that keep a session on the provider holding its cache, observer thinking on the Claude path is really off, and a slow reply is waited for instead of being paid for twice. The release also fixes search, file context, hooks, the CLI, very large transcripts, and sign-in on Linux and Windows.

### Features

- **Hooks save and return.** The observation, file-edit, Stop and SessionEnd hooks write each event to a file under `~/.claude-mem/state/hook-spool/` and exit, without waiting on the worker or starting it. The worker picks the files up within moments, and an event delivered twice replaces its file instead of being stored twice. Files still unprocessed after 7 days move to `hook-spool/expired/` and are logged. This replaces the SessionEnd replay queue. (#4368)
- **SessionStart context is ready before you start.** The worker prepares SessionStart context in `~/.claude-mem/state/context-cache/`, refreshing it about 2 seconds after anything that could change it, so a new session reads a file instead of waiting on the worker or on a cloud pull of up to 1.5 seconds. A missing or stale (over 24 hours old) file, or a context showing an observer or sync health notice, falls back to the live path. With cloud sync on, the file is used only while live updates are connected and caught up, so a memory deleted on another device is never served from it. (#4368, #4370)
- **Observer prompts that providers can cache.** A provider's prompt cache (OpenRouter's, or the cmem.ai gateway's) can only reuse the part of a prompt that starts exactly as before. The observer's first and follow-up prompts now both open with the same block of fixed instructions, which depends only on the mode, followed by the session's context, the user's request and the follow-up text. In the code mode, two sessions' prompts now share their first ~7,260 characters, up from 422 (and from none between a first and a follow-up prompt). Only the order changed, plus one word ("below" became "above") in 33 modes, and the Claude SDK and Codex paths open the same way. (#4415)
- **Session and trace labels on OpenRouter requests.** Observer requests that reach OpenRouter, directly or through the cmem.ai gateway, now include a `session_id` (a one-way SHA-256 hash of the Claude Code session id) and a `trace` with a random `trace_id` per observer conversation, `trace_name` `claude-mem observer`, a `generation_name` naming the request (`init`, `observation`, `summary`, `field_compression` or `telegram_wrapup`) and `claude_mem_version`. OpenRouter uses the session id to keep a session on the provider that holds its prompt cache, and OpenRouter Broadcast maps the labels to PostHog's `$ai_session_id`, `$ai_trace_id` and `$ai_span_name`. No path, project name or text you wrote is included, and custom base URLs and `openai-compatible` endpoints get neither field. (#4418)
- **One fewer observer call per prompt.** A user prompt used to get an observer request of its own, which nearly always came back as "nothing to record": a full prompt for a nine-token reply. The prompt now goes out with the next observation or summary, in that event's single request, for the HTTP providers and the Claude SDK alike. Set `CLAUDE_MEM_OBSERVE_BARE_PROMPTS=true` (default `false`) to bring back the separate request. (#4336)
- **Slow replies are waited for, not paid for twice.** OpenRouter and OpenAI-compatible observer requests now stream behind the scenes, so a slow but working reply is kept alive by its progress (a 90-second idle limit and a 300-second cap) instead of being cut off at a fixed deadline and billed again. `CLAUDE_MEM_LLM_TIMEOUT_MS` now applies only to requests that do not stream: Gemini, Codex, the cmem.ai gateway, and an endpoint that rejects streaming, which is detected once and remembered. A paid request is resent only when the provider provably did no work (a 429 or a refusal before sending); each batch gets at most two paid sends, and a batch that uses them up is parked and logged, never silently dropped. (#4368)
- **Worker startup is reported, not guessed.** The worker streams its startup phases (`starting`, `db_ready`, `routes_ready`, then `ready` or `failed`) at `GET /api/ready`. Hooks read that once instead of polling and assuming a worker is stuck once it has been up 300 seconds, and restarts are limited so a failure that repeats on every start cannot cause a restart loop. `CLAUDE_MEM_WEDGED_WORKER_UPTIME_S` now applies only to the launcher's port reclaim. (#4368)
- **Long knowledge-base calls stay alive.** When the MCP client asks for it, corpus `prime` and `query` answer as a stream with a heartbeat every 10 seconds, so a long prime can run for up to 15 minutes instead of hitting a 30-second deadline, and the work stops if the client disconnects. (#4368)
- **Cloud sync live updates over Supabase Realtime.** For cmem.ai Pro cloud sync, the worker gets live updates from a private Supabase Realtime channel instead of the sync hub's WebSocket and pulls whenever another device announces changes. A server without Realtime leaves the client polling, and `CLAUDE_MEM_CLOUD_SYNC_WS=false` still turns live updates off. (#4368)

### Fixes

- **Observer thinking is really off on the Claude path.** #3245 meant to turn it off but used an option name the Agent SDK ignores, so roughly 70% of the observer's output tokens on Claude Sonnet 4.5 went to thinking. The observer now passes the SDK's actual `thinking` option. (#4335)
- **Very large transcripts.** The Stop hook reads a transcript backwards from the end in bounded chunks instead of loading the whole file. A transcript over 2 GB no longer fails with `ENOMEM` and loses the session summary, and a large one no longer costs hundreds of milliseconds and gigabytes of memory on every Stop: a 2.16 GB transcript now takes about 1 ms and 27 MB. (#4338)
- **Sign-in on Linux and Windows.** claude-mem now reads `~/.claude/.credentials.json` (or the one under `CLAUDE_CONFIG_DIR`), where Claude Code keeps its login, before libsecret or Windows Credential Manager. A leftover Credential Manager entry from another account no longer hides the current login, libsecret is not queried on every observer start, and a libsecret miss no longer logs a misleading warning. A working `CLAUDE_CODE_OAUTH_TOKEN` now wins over an expired stored login. macOS still checks the keychain first. (#4369)
- **"Invalid API key" false alarms.** Only the Claude CLI's own invalid-key status line counts as a bad key, so an observer reply that quotes the phrase is no longer treated as an authentication failure. (#4337)
- **Worker start on Linux after an unclean shutdown.** An older PID file without a start token is trusted only if that process really is the worker, so a PID reused by another program no longer blocks the worker from starting. (#4349)
- **Search.** Underscores and percent signs in file names now match literally instead of acting as wildcards (#4354). Folder search and folder `CLAUDE.md` generation filter to a folder's direct children before paging, so files deeper down no longer crowd out the folder's own files, and the next page no longer repeats ones already shown (#4361). `/api/search/observations` now respects `projects` for Chroma results too, instead of returning observations from every project (#4367).
- **File context.** Observations from a worktree that was merged into its parent project now appear in file context (#4351). XML character references in observer output are decoded, so a file written as `src/A&amp;B.ts` is stored and found as `src/A&B.ts`, and titles, facts and summaries no longer keep escape codes (#4360). A shell read that uses `--`, such as `cat -- -notes.md`, is now recognized (#4357).
- **Hook input.** Hooks decode their input as UTF-8 across reads, so a character split between two reads (Japanese text, emoji) is no longer stored as replacement characters. (#4356)
- **CLI.** `claude-mem search` uses the configured worker address, including a host or port saved in `settings.json` and IPv6 hosts such as `::1` (#4362). Folder `CLAUDE.md` generation handles tracked folders with non-ASCII names and file names that contain newlines (#4355).
- **Transcript watcher.** A `transcript-watch.json` config or state file saved with a UTF-8 byte-order mark, as some Windows editors and PowerShell do, now loads in the watcher and in the Codex and Grok Bot installers, instead of failing or silently resetting read positions and replaying transcripts. (#4352)
- **Memory edits through the API.** `PATCH /v1/memories/:id` keeps the fields you leave out and clears a field you set to `null`, instead of resetting omitted fields to their defaults. An edit that would leave a memory with no searchable text is rejected with a 400. (#4353)

### Internal changes

- **Cloud sync server.** The sync server no longer scans a user's whole change history on every pull, pulls and status checks no longer take a per-user lock, `/health` no longer touches the database, and database sessions get statement, lock and idle-transaction timeouts, passed in a form Neon honors. Together these stop the lock pile-ups that took the only sync machine out of service. A new `FORWARD_ORIGIN` mode forwards sync traffic to the Supabase `cmem-sync` function for the move to Supabase. (#4347, #4368)
- **Request ids and error bodies.** HTTP observer requests carry a per-batch `x-client-request-id` in place of the unused `x-claude-mem-prior-request-id`, and error bodies are read up to 64 KiB. (#4368)
- **Tests and docs.** A two-device cloud sync end-to-end matrix against Supabase, coverage for the v21 schema repair alongside the v41 origin index, and fixes for leaks and races in the full test suite (#4350, #4368). The cloud sync, configuration and OpenAI-compatible provider docs are updated.

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v13.29.0...v13.30.0

## [13.29.0] - 2026-10-03

## The agent keeps its to-do list in claude-mem

Every session now opens with a work-state section ahead of memory: a rule telling the agent to use claude-mem's `work_state_write` and `work_state_read` tools as its canonical to-do list, then whatever is still open in the project. Claude Code gives Claude 5 models no native to-do tool, so until now nothing recorded what was in progress or what was left when a session ended. The rest of the release adds an `openai-compatible` provider with presets, a Codex subscription provider, Kimi Code and Oh My Pi support, an opt-in quota fallback, and fixes across capture, search, the worker and Windows. Several defaults changed; see **Upgrade notes**.

### Work state

- **Two MCP tools.** `work_state_write` appends one entry to a named list (fields capped at 2,000 characters as JSON) and replies with what is still open in that list. `work_state_read` returns every open item, or one list, and adds done and dropped items when `includeClosed` is true. (#4340)
- **Lists, items and state.** An entry with a `task` field is a to-do item with a `status` of `todo`, `doing`, `done` or `dropped`; any other field is state on the list. The latest value of each key wins, `null` clears a key, and `"status": "done"` closes the list. (#4340)
- **SessionStart leads with it.** Context opens with the rule and every open item, each with how long ago it last changed, capped at 3,000 characters (806 when nothing is open); memory is fitted into what remains of the 10,000-character limit. The welcome hint for a project with no observations gets the same lead; the colored terminal preview does not. (#4340)
- **Scoped like memory.** Writes land under the checkout's primary project key and reads cover every key the checkout reads, so a list started in the main checkout also shows in its worktrees. Writes from projects matched by `CLAUDE_MEM_EXCLUDED_PROJECTS` are not saved. (#4340)
- **Kept in the database, not the repo.** Entries go to a new append-only `work_state_entries` table (schema v61), so lists never conflict on merge but are not in git, and reads and writes need the worker. The server runtime's SessionStart does not read this table yet. (#4340)

### Upgrade notes

- **Observer deadline raised to 3 minutes.** `CLAUDE_MEM_LLM_TIMEOUT_MS` now defaults to `180000` (was `30000`), and the new `CLAUDE_MEM_FIELD_OPTIMIZE_TIMEOUT_MS` for oversized-field condensation (a fixed 30 seconds before) defaults to the same. A `settings.json` holding exactly the old `30000` is moved once; any other value is kept. (#4278, #4287, #4136)
- **New OpenRouter default model.** OpenRouter retired `xiaomi/mimo-v2-flash:free`, so the default is now `cohere/north-mini-code:free`, and a stored `CLAUDE_MEM_OPENROUTER_MODEL` equal to the retired id is rewritten once when the base URL is blank or openrouter.ai. A retired or unknown model now fails with a `model_unavailable` error that names the setting. (#3662)
- **Subagent observations stay out of SessionStart.** `CLAUDE_MEM_CONTEXT_MAIN_AGENT_ONLY` (default `true`) leaves rows that carry both an agent id and an agent type out of the SessionStart window, in the worker and the server runtime. Search, timeline and `get_observations` still return them; set it to `false` for the old behavior. (#3310, #4290)
- **Hooks never block a session.** No claude-mem hook exits 2 any more, so an unexpected error or a worker outage no longer drops your prompt, denies a tool call or re-wakes Stop; the session continues without memory. After `CLAUDE_MEM_HOOK_FAIL_LOUD_THRESHOLD` (default `3`) unreachable-worker hooks in a row you get one notice per session to run `npx claude-mem restart`, and Claude Code hooks other than Setup exit 0 even when the plugin scripts are missing. (#2892, #3168, #3431)
- **UserPromptSubmit gets 15 seconds in Claude Code.** The hook timeout drops from 60 to 15 seconds, and session init spends one budget, `CLAUDE_MEM_SESSION_INIT_TIMEOUT_MS` (10 seconds; 7 on Windows, where longer saved values are cut to 7), across the whole worker round-trip. (#3440, #4299)
- **The worker refuses unknown host names.** As a DNS-rebinding guard, a request whose `Host` is a DNS name other than `localhost`, `*.localhost`, `host.docker.internal`, `CLAUDE_MEM_WORKER_HOST`, the `CLAUDE_MEM_PUBLIC_URL` host or an allowed origin gets a 403; IP addresses still work. If you open the viewer through another host name (a `.local` name, a reverse proxy), add its origin to the new `CLAUDE_MEM_ALLOWED_ORIGINS` (comma-separated) and restart the worker. (#3514)
- **Antigravity users: re-run install.** Earlier installs wrote `~/.gemini/config/hooks.json` in a shape `agy` ignores, so nothing was captured. Run `npx claude-mem install --ide antigravity` to rewrite it in `agy`'s named-hook schema; `npx claude-mem antigravity-cli status` reports entries left to migrate. (#4274)

### Providers and gateways

- **New `openai-compatible` provider.** `CLAUDE_MEM_PROVIDER=openai-compatible` runs the observer against any OpenAI `/chat/completions` endpoint, configured with `CLAUDE_MEM_OPENAI_COMPAT_PRESET`, `CLAUDE_MEM_OPENAI_COMPAT_BASE_URL`, `CLAUDE_MEM_OPENAI_COMPAT_MODEL` and `CLAUDE_MEM_OPENAI_COMPAT_API_KEY`. Endpoints on localhost or a private network need no key, and a selected but half-configured provider falls back to Claude. (#3942)
- **Presets.** `nvidia-nim`, `deepseek`, `groq`, `together`, `ollama`, `lmstudio` and `vllm` (#3942), `orcarouter` (#3581), `opencode-go` and `opencode-zen` (#3623), `minimax` and `minimax-cn` (#3376), `api-route` (#4325) and `opper` (#4333). Model ids are passed verbatim, and a leading `<think>…</think>` block is stripped from replies so inline reasoning is not stored (#3376).
- **Endpoint settings in the viewer.** A new "OpenAI-compatible endpoint (BYOK)" provider option edits the preset, base URL and model (the key stays in `settings.json` or `.env`), and the OpenRouter block shows `CLAUDE_MEM_OPENROUTER_BASE_URL`, read-only while it points at the claude-mem observer. The settings API rejects base URLs that are not http(s). (#3433)
- **Codex subscription provider.** `CLAUDE_MEM_PROVIDER=codex`, or `npx claude-mem install --provider codex [--model <id>]`, runs the observer through the Codex CLI app-server on your ChatGPT subscription; run `codex login` first. `CLAUDE_MEM_CODEX_MODEL` (empty uses Codex's default) and `CLAUDE_MEM_CODEX_REASONING_EFFORT` (default `low`) are optional, and `CLAUDE_MEM_CODEX_PATH` (default `codex`) can be set only in `settings.json` or the environment. (#3882, #4216, #4318)
- **Codex throughput.** Codex runs up to `CLAUDE_MEM_CODEX_MAX_CONCURRENT_AGENTS` requests at once (default `2`) and sends consecutive queued observations in one request, up to `CLAUDE_MEM_CODEX_OBSERVATION_BATCH_SIZE` items (default `8`) and `CLAUDE_MEM_CODEX_OBSERVATION_BATCH_MAX_CHARS` characters (default `32000`). The viewer does not expose these three; set them in `settings.json`. (#4260, #4261)
- **Codex failures are classified.** A request Codex refuses the same way every time becomes a setup error with a remedy instead of an endless retry, app-server internal errors (-32603, -32700) are transient, and an empty reply goes through the normal skip handling. On Windows the default `codex` command launches the `codex.cmd` shim. (#4222, #4316, #4323)
- **Several keys per provider.** `CLAUDE_MEM_GEMINI_API_KEYS`, `CLAUDE_MEM_OPENROUTER_API_KEYS` and `CLAUDE_MEM_OPENAI_COMPAT_API_KEYS` take extra keys, separated by commas or newlines. A key that hits a rate limit, a spent quota or an auth failure is set aside for 1 minute, 30 minutes or 6 hours and the next key is used; the cmem.ai gateway never uses a pool. (#3941)
- **Quota fallback provider (opt-in).** `CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER` (`claude`, `gemini`, `openrouter` or `openai-compatible`; empty, meaning off, by default) takes observer work while the selected provider is in a quota cooldown and hands it back once the primary answers its probe. `CLAUDE_MEM_QUOTA_FALLBACK_MODEL` picks the model for a Claude fallback, both are in the viewer, and authentication failures are never routed around. (#4268, #4306)
- **cmem.ai trial-expiry fallback works again.** Since v13.24.11 a terminal gateway rejection never moved memory to your Anthropic plan. Now `allowance_exhausted`, `key_invalid`, `subscription_inactive` or any gateway 401/403 switches to Claude at once and resumes the buffered work there, the SessionStart notice relays the gateway's own message and link, and unattended resumes on the gateway are capped at 3 in a row. (#4276, #4273, #4306)
- **OpenRouter request options.** `CLAUDE_MEM_OPENROUTER_REASONING_EFFORT` (`none`, `minimal`, `low`, `medium` or `high`; empty sends nothing) sets reasoning for requests to openrouter.ai only (#3001). `CLAUDE_MEM_OPENROUTER_EXTRA_BODY` (empty by default) merges a JSON object into OpenRouter-provider requests, never to the cmem.ai gateway, and cannot override `model`, `messages`, `stream` or the token caps (#3040).
- **Gateways that stream by default.** Requests to openrouter.ai and custom base URLs send `stream: false` in the worker and the server runtime, so a gateway that streams unless told otherwise no longer fails every observation (#3668, #4317). A litellm "Unable to get json response" reply is retried (#3263), and an OpenRouter reply cut at the output cap is logged with the cap and request id (#3620).
- **Observer output cap and system prompt.** The new `CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS` (default `4096`) sets the output cap on OpenRouter, openai-compatible, cmem.ai gateway and Gemini observer requests, which now carry the observation schema in the system message (`systemInstruction` on Gemini). (#3868)
- **Gemini replies and throttles.** The Gemini provider reads the answer parts of a reply instead of a leading reasoning part, which had stored nothing (#4090). A 429 that names only a per-minute limit is retried after Google's delay instead of pausing capture for 30 minutes, read from the structured error details (#4089, #4243).
- **Daily caps and region refusals.** A per-day 429, such as OpenRouter's `free-models-per-day`, counts as a spent daily allowance in the worker and the server runtime (#4089, #4308). Gemini's "User location is not supported" pauses capture as `location_unsupported` with advice to choose another `CLAUDE_MEM_PROVIDER`, without rotating through the key pool (#4147, #4308).
- **HTTP provider errors.** On openai-compatible endpoints a context-length refusal recycles the observer generation instead of dropping the batch, a per-minute 429 that links to a billing page stays a rate limit, and a key pool waits for a briefly throttled key instead of arming the 30-minute breaker (#4317). An OpenRouter or openai-compatible request that gets no response names the error code and host, with a Local Network permission hint for hosts on your network (#4115, #4320).

### New hosts and harnesses

- **Kimi Code CLI.** `npx claude-mem install --ide kimi`, or `npx claude-mem kimi install|status|uninstall`, writes hooks to `$KIMI_CODE_HOME/config.toml` and the MCP server to `$KIMI_CODE_HOME/mcp.json` (default `~/.kimi-code`). Memory is injected on a session's first prompt and after compaction, tool output and failed calls are captured, and Kimi's bookkeeping tools (to-do, task and cron) are skipped. (#3676, #3547)
- **OMP (Oh My Pi).** `npx claude-mem install --ide omp` installs a hook at `~/.omp/agent/hooks/pre/claude-mem.ts` (under `$PI_CODING_AGENT_DIR` when set) that records sessions, every prompt, tool results and summaries and injects memory before model calls. Its worker requests time out after 5 seconds. (#3556, #4315)
- **DeepSeek Harness transcripts (opt-in).** The transcript watcher can tail zstd-compressed `*.jsonl.zstd` session logs, and the repository's `transcript-watch.example.json` has a `dsh` schema and watch entry for `~/.dsh/sessions` to copy into `~/.claude-mem/transcript-watch.json`. (#3691)
- **OpenCode plugin loads and files sessions correctly.** On OpenCode 1.18 the plugin failed with "Plugin export is not a function"; it now loads, tags sessions `opencode`, keys them by checkout like other hosts, and records the real prompt (#3803). Memory context is added to each request's system prompt, and captures refused while the worker boots are retried for about 10 seconds (#3208, #4091).
- **OpenCode configuration.** Install registers the claude-mem MCP server in `opencode.json` (#3621), stops writing memory into the global `~/.config/opencode/AGENTS.md` and removes a block an older install left there, and a failed context fetch is retried after a minute instead of on every system prompt (#4314).
- **Codex hooks.** Codex hook events keep `tool_use_id`, `agent_id` and `agent_type`, so dedup and the subagent settings apply (#4329). Codex's own helper prompts (task titles, memory consolidation, onboarding) no longer become sessions (#2810), and worktrees at `~/.codex/worktrees/<id>/<repo>` file memory under `<repo>` instead of `<repo>/<repo>` (#3643).
- **Codex subagent capture (opt-in).** Codex hooks do not fire for subagent threads, so set `CLAUDE_MEM_CODEX_SUBAGENT_INGESTION=true` (default `false`) for a transcript watch scoped to subagent rollouts. `CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS=true` still wins. (#3655, #4321)
- **Antigravity, Qwen Code and the `claude` alias.** Sources named `agy`, `antigravity` or `antigravity-*` are recorded as `antigravity-cli` with their own viewer badge (#4147), and `--ide claude` and `hook claude <event>` behave like `claude-code` (#2835). A host-sent `submitted_prompt` is stored as the prompt, and an empty one no longer stores a `[media prompt]` row for every tool round in Qwen Code (#4224).
- **Grok Bot brainbeat webhook (opt-in).** Set `CLAUDE_MEM_GROK_BOT_WEBHOOK_URL` and claude-mem POSTs each observation that matches the Grok Bot awareness triggers to it, sending `CLAUDE_MEM_GROK_BOT_WEBHOOK_SECRET` as a header when set. It is off while the URL is empty. (#3846)

### Memory, context and search

- **Named environments.** `CLAUDE_MEM_PROJECT_ENVIRONMENTS` (default `[]`, off) takes a JSON array of `{"name", "patterns"}`, and folders matching an environment's globs share one project named after it. `npx claude-mem project merge <from> <into> [--dry-run]` folds one project's memory into another without rewriting rows, runs inside the worker when one is up, and reaches other devices through cloud sync. (#2737, #4297)
- **Stable project names.** `CLAUDE_MEM_PROJECT_NAME_SOURCE=git-remote` (default `path`) names projects by the `org/repo` slug of the git `origin` remote (#2827), and outside git an empty `.claude-mem-project` file (or `.claude-mem.json`) at the project root gives every subfolder the root's name (#3311). Search covers every key a checkout has used, so memory filed under an older name is still found (#4303).
- **Case-insensitive project keys.** Checkouts whose folder names differ only in case share one memory bucket in context, search and folder `CLAUDE.md`, including every Chroma path. (#3536, #4301)
- **Worktree and submodule memory.** The startup sweep that folds merged worktrees into their parent project works again and adopts observations from deleted worktree checkouts. A session inside a git submodule uses a `<superproject>/<path>` key and reads the superproject's memory. (#3525, #4291)
- **Opt-in ACT-R ranking.** Setting `CLAUDE_MEM_REINFORCE_ALPHA` (default `0`, off) above 0 lets older observations re-confirmed on later days climb into the SessionStart window; the newest quarter of the window always stays by recency. (#3414)
- **Opt-in near-duplicate dedup.** With `CLAUDE_MEM_DEDUP_ENABLED=true` (default `false`), an observation whose normalized title matches one in the same project, platform and agent scope is merged into it instead of stored again. Near matches are only listed at `GET /api/dedup/candidates`, and `POST /api/dedup/scan` backfills. (#3063, #4294)
- **Import Claude Code auto-memory.** `npx claude-mem memory ingest [--source <dir> | --all] [--dry-run]` stores Claude Code's auto-memory files (`~/.claude/projects/<encoded-cwd>/memory/*.md`) as observations with no model call, from the checkout you run it in. It skips `MEMORY.md`, symlinked notes and notes over 64 KiB, and dedupes re-runs. (#2829, #4322, #4307)
- **Keyword matching.** Multi-word queries now require every word anywhere instead of one exact phrase, punctuation-only tokens are dropped (#4180), and mixed Latin and CJK queries match term by term (#4148). Searches with only `obs_type` or `concepts` return rows instead of a 400 (#3259).
- **SQLite fills gaps in semantic search.** A category Chroma returns nothing for (common with CJK queries or a tight date window) is refilled from SQLite FTS5 (#3173, #3285), and a query-filtered `build_corpus` with `CLAUDE_MEM_CHROMA_ENABLED=false` falls back to full-text search (#4285).
- **Results and ordering.** Observation results are grouped under day headers (#3693), date-ordered searches merge keyword matches before cutting to the limit (#4174), `timeline` counts depth correctly when rows share the anchor's timestamp (#4104), and broad project filters on large Chroma collections are applied client-side (#3675).
- **Folder and file lookups.** Folder lookups match files stored project-relative and keep exact file matches Chroma did not rank, so opt-in folder `CLAUDE.md` files (`CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED`) are no longer empty (#3116). Search routes take `projects` as a comma-separated list or a repeated key and answer other shapes with 400 `INVALID_PROJECTS` (#4304).
- **Knowledge corpora.** `build_corpus` keeps the `dateStart` / `dateEnd` you pass and is no longer limited to 90 days of Chroma matches, and `rebuild_corpus` refuses a rebuild that would keep half or fewer of a corpus's observations unless called with `force: true`. (#4168)
- **SessionStart from every harness (opt-in).** `CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES=true` (default `false`), or **Include all sources at session start** in the viewer, loads recent observations from every harness for the project, not only the one starting. (#4251)
- **SessionStart fixes.** The last session summary shows again when it shares a timestamp with the newest observation (#4103), the terminal preview shows the observations the model received (#4254), and a resumed session such as `claude --resume` is set back to active (#4084).
- **New `/handoff` skill.** It writes a HANDOFF.md with the goal, current state, files in play, failed attempts, next steps and memory pointers, so a fresh session can continue. (#3748)

### Capture

- **Failed tool calls are observations.** Claude Code sends a failed tool call (a non-zero Bash exit, or a call you interrupted) to `PostToolUseFailure`, which claude-mem now registers; the stored tool use records the error and whether it was interrupted. (#4339)
- **Skip shell commands by pattern.** `CLAUDE_MEM_SKIP_BASH_PATTERNS` (empty by default) is a regular expression tested against each Claude Code `Bash` or Codex `exec_command` command, for example `^(ls|cat|pwd)\b`; a match skips the observation. (#3562)
- **Skip subagent observations (opt-in).** `CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS=true` skips every subagent tool call and `CLAUDE_MEM_SKIP_AGENT_TYPES` skips listed agent types (for example `workflow-subagent,Explore`), in the hook before any provider request. Both are off by default. (#2741)
- **Turn off the tool hooks from the environment.** `CLAUDE_MEM_DISABLE_TOOL_HOOKS=1` makes the PreToolUse and PostToolUse hooks exit at once, and `CLAUDE_MEM_DISABLE_OBSERVATION=1` or `CLAUDE_MEM_DISABLE_FILE_CONTEXT=1` turns off one of them. They are read from the hook's environment, not from `~/.claude-mem/settings.json`. (#3316)
- **Record Claude Code advisor calls (opt-in).** With `CLAUDE_MEM_CAPTURE_ADVISOR_CALLS=true` (default `false`), the Stop hook stores each `advisor` call's advice, model and prompt locally at no token cost, readable at `GET /api/advisor-calls` and never synced. Worker runtime only. (#3165)
- **Summaries survive a session that ends mid-tool-call.** An empty last assistant message no longer skips the summary: the hook reads the transcript, or names the last tools used. (#3184)
- **Less observer noise.** The default `code` mode tells the observer to record a fact once instead of re-confirming it during reviews, retries and polling (#3352), and a prompt that queues no work no longer starts an observer request (#3467).
- **Faster hooks.** The SessionStart worker start runs async while the context hook stays synchronous (#3401), hooks use a valid `CLAUDE_PLUGIN_ROOT` instead of scanning the plugin cache (#3470), and hook processes no longer read viewer assets at import (#3667).

### Viewer and settings

- **Sessions view.** The viewer has Timeline and Sessions tabs. Each session opens a page you can filter by observation category, and you can delete a whole session unless it is still running or holds memories synced from another device. (#3458)
- **Delete memories from the viewer.** Observation and summary cards have a delete button with a confirmation, deletes are cloud-sync safe, and other open tabs drop the row live. Browser DELETEs are accepted only from the viewer's own page or an origin in `CLAUDE_MEM_ALLOWED_ORIGINS`. (#2925, #4288)
- **Settings saves.** A save is validated only on what it changes (#4320), never writes a value that only echoes an environment variable into `settings.json` (#4324), and shows the server's reason when it fails (#3474); a body-less `POST /api/settings` gets a 400 (#3632).
- **settings.json handling.** The installer moves a corrupt `~/.claude-mem/settings.json` to `settings.json.corrupt-<epoch-ms>` instead of wiping it, and the worker and viewer refuse to write over one (#3472). When the file's `env` block holds `CLAUDE_MEM_*` keys, they win over stale root copies, which the next save removes (#4286).
- **Links behind a port-forward.** `CLAUDE_MEM_PUBLIC_URL` (empty by default) sets the browser-reachable base for viewer links in the welcome hint, SessionStart, the per-prompt banner and health notices, for remote sandboxes and dev containers. (#3323)
- **Theme colors before the theme loads.** The fallback colors match the dark theme, and source badges use theme tokens in both themes. (#4328)

### Installer and CLI

- **Fresh installs load in Claude Code.** The npm package ships `.claude-plugin/marketplace.json`, so a clean install no longer ends with "Marketplace thedotmack failed to load: cache-miss". (#3441)
- **Installs that used to abort.** npm 11.16+ no longer aborts with EALLOWSCRIPTS (#3258). Worker liveness comes from the PID file, so slow refusals (WSL2) and a port held by another process no longer stop an install before sign-in (#4119), and a port taken again mid-install warns instead of aborting (#4289).
- **tree-sitter CLI is provisioned.** The installer runs tree-sitter-cli's install step when the binary is missing, so `smart_search` and `smart_outline` work on installs that suppress lifecycle scripts, and `doctor` gains a "tree-sitter CLI" row. (#3254)
- **Old plugin versions are pruned.** Install and update remove superseded plugin cache versions, keeping the newest 2, the running worker's and the one Claude Code has registered; `npx claude-mem prune [--dry-run] [--keep <n>]` runs it on demand. (#4106)
- **`update` keeps your provider setup.** A non-interactive update keeps `openai-compatible` setups, and Gemini or OpenRouter keys that live only in a key pool or `~/.claude-mem/.env`. (#4312)
- **`doctor` and `status` find cache installs.** The CLI resolves the plugin root the way the worker does and prefers the newest complete copy, so working cache installs are no longer reported missing. (#3535)
- **Externally managed workers.** `CLAUDE_MEM_WORKER_AUTOSTART=false` (default `true`) makes hooks, the MCP server, `start` and the installer use a running worker but never launch, stop or recycle one. (#2828, #4289)
- **Smaller fixes.** Marketplace installs record the install marker instead of printing "runtime not yet set up" at every Setup (#3113), `/api/import` reports rejected rows instead of aborting the batch (#4051), and CMEM Pro trial copy says "up to 14 days" (#4265).

### Server runtime

- **SessionStart reads the shared server.** With `CLAUDE_MEM_RUNTIME=server`, SessionStart renders context from the server's rows in one `/v1/context` read sized to the host's hook limit, with short display refs that point to `observation_search`, and `start` no longer probes or spawns a local worker. (#3227, #4112, #4290, #2867)
- **Server API.** `/v1/context` no longer needs a `query`: without one it returns the newest observations (50 by default, at most 200) (#4079). The `observation_add` MCP tool now sends `content`, which `/v1/memories` validates; every call had failed with a 400 (#4143).
- **Generation.** The `CLAUDE_MEM_SERVER_GENERATION_CONCURRENCY` environment variable (unset means 1, clamped at 64) sets parallel jobs per lane (#4078), summaries read the session's first and last 500 events (#4137), provider calls time out after 10 minutes (#4123), and empty replies fail at once instead of being retried (#3368).
- **Custom generation provider.** `CLAUDE_MEM_SERVER_PROVIDER=custom` with `CLAUDE_MEM_CUSTOM_PROVIDER_MODULE=<absolute path>` loads your module's `createProvider(helpers)` factory at server start. (#3228)

### Reliability: worker and hooks

- **A wedged worker is reclaimed, on evidence only.** A claude-mem worker that holds its port and PID file but stops answering health is replaced once it is older than `CLAUDE_MEM_WEDGED_WORKER_UPTIME_S` (default 300) and its identity checks pass; a foreign process on the port is never touched. (#4129)
- **Port handling.** Hooks prove the port is free before spawning (#3219) and wait until a killed worker's port can be bound (#3416). An unbindable port is reported as a boot failure (#4299), and a worker that dies before binding exits 78 and logs its last boot step (#3558).
- **PID files.** A `worker.pid` whose process is alive but never healthy is removed once the port is free, Bun is also found through `BUN_INSTALL` (#3306), and PID namespaces such as `bwrap --unshare-pid` no longer delete a healthy worker's PID file (#4158).
- **Self-healing.** When Claude Code's auto-updater leaves the `claude` CLI unspawnable, the worker restarts itself, at most 3 times an hour (#3291). The daemon moves its working directory to the data directory, ending `EPERM` spawns from a launch folder it cannot re-enter (#3252), and an unwritable process registry degrades to memory with one warning instead of crashing (#4142).
- **Hook output is flushed.** Hooks wait for stdout to finish before exiting, so a large SessionStart context read through a pipe is no longer cut off. (#4331)
- **Full-text index bloat.** Index triggers fire only when indexed columns change, the unused `user_prompts_fts` table is dropped, and existing bloat is merged away once, in small background steps starting a minute after the worker starts. (#3284)
- **Buffered work resumes.** Work paused by an observer deadline resumes with backoff without waiting for another prompt (#4273), and a summary that arrives during an idle shutdown goes to a new observer (#3421).
- **Diagnostics.** `/api/health` fills `ai.lastInteraction` (#3197), stopped workers are recognized under Bun and Node (#3447), malformed input and circular log data no longer overflow the stack (#3264), and object log context prints as JSON (#4157).

### Reliability: observer and quota

- **Budgets follow the model's context window.** The observer resolves its model's window (or `CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW`), retires a conversation at half of it using measured tokens, caps each tool field at a tenth, and stubs out old tool payloads on HTTP providers (#3625, #2957, #3151). A context-length refusal recycles the conversation and keeps the batch, and retry loops no longer grow history (#3625, #3479).
- **Replies that are not answers keep their batch.** Prose or empty replies get one retry in a fresh conversation (#3624), Claude CLI transport-error text is retried (#3460), drifted XML tags are corrected instead of copied (#3475), and capitalized tags from local models parse (#4113).
- **Field condensation.** Screenshots (MCP image blocks and `data:image` URLs) are replaced with a marker before condensation, a field over half the context window is truncated without a call (#4327), and a condense reply cut at the token limit is not stored (#4332).
- **Claude observer.** The empty tool list reaches the Claude CLI as `--tools=` (#3615), `CLAUDE_CODE_TMPDIR` is kept (#4162), the default macOS profile can refresh its token (#4153), a signed-out CLI shows in `/api/health` and the SessionStart banner (#4154), and the working directory is created before spawn (#4117).
- **Quota state per Claude account.** Rate-limit readings and cooldowns are tagged with the account that recorded them, so switching with `CLAUDE_MEM_CLAUDE_CONFIG_DIR` no longer inherits a pause (#4272, #4296). Queues held by a cooldown resume when it ends (#4110).
- **Quota windows.** The `seven_day_overage_included` window is tracked and pauses work only when a request is refused on it (#4132, #4293), the five-hour and seven-day windows refresh from the CLI's live figures (#4226), and `/api/health` marks expired windows and stores reset times in one unit (#4072, #4155, #4263).
- **Accurate outage banners.** A quota outage older than 30 minutes shows as a last-known-state note (#4085), expired cooldowns are not shown as active (#4116), and the banner stays out of the observer's own briefing (#4225).
- **No lost or misfiled observations.** The stall timer pauses while a reply is stored, so a slow store no longer stores a batch twice (#4077), and stored IDs stay paired with their observations when a batch holds an untitled one (#4294).

### Reliability: Chroma, transcripts and cloud sync

- **Corrupt collections are rebuilt.** Only a confirmed HNSW segment error on 2 batches drops a collection, which is then rebuilt from SQLite; a failed drop is retried and a chroma-mcp hung on a read is restarted (#3203, #4295). `doctor` reports chroma-mcp exits, the prewarm breaker and dropped collections (#3393).
- **Slow writes no longer kill chroma-mcp.** A timed-out request fails only that call and leaves the row pending, writes get `CLAUDE_MEM_CHROMA_MUTATION_TIMEOUT_MS` (default `600000`), and NUL bytes are replaced before writes. (#3571)
- **Chroma versions and settings.** chromadb is pinned to 1.5.9 (#3384), and the local store now records its writer epoch, so a future downgrade reports vector search unavailable instead of crashing on a newer store (#3466). `CLAUDE_MEM_CHROMA_EMBEDDING_FUNCTION` (default `default`) picks the embedding function for new collections; the API-backed ones send memory text to their vendor (#3422).
- **Backfill.** Title-only observations are indexed (#4264), partial failures finish as `rows_pending` and retry only the failed rows (#4279), and shutdown stops a backfill instead of reporting it complete (#4120).
- **Prewarm and locks.** A failing uvx prewarm backs off after 5 failures and stops after 20, with `UV_LINK_MODE=copy` on Windows (#4111), and a writer lock left by a reused PID is reaped (#4239).
- **Transcript turns are kept.** Transcript-watched sessions such as Codex rollouts record each user turn, so their observations are no longer lost (#3654). A turn the worker did not record is retried from its own line or zstd frame, and records caught mid-write are neither dropped nor duplicated (#4313, #4192, #4193).
- **Transcript watcher.** A turn with no known working directory waits for one instead of being filed under `~/.claude-mem` (#4319), a vanished session file no longer stops the watcher (#3642), and match rules gain `all`, `any`, `starts_with` and `not_starts_with` (#4223).
- **Cloud sync of large prompts.** Prompt text is cut to 200,000 bytes before it is read, which ended `SQLiteError: out of memory` crashes, and a prompt too large for one sync body uploads truncated with a marker (#3537). Prompts dead-lettered for size before this are re-queued once (#4311).
- **Cloud sync pull and status.** One pulled operation that can never apply is set aside in `sync_pull_quarantine` instead of stopping the pull, and `/api/sync/status` reports `pullQuarantine` (#4346). Status probes share one request with a 20-second limit, and background pulls wait out the retry delay after a failure (#4330).

### Security and privacy

- **Opt-in secret redaction.** With `CLAUDE_MEM_REDACT_ENABLED=true` (default `false`), 11 built-in patterns (AWS, GitHub, OpenAI, Anthropic, Slack, Stripe and Google keys, JWTs, PEM private keys and claude-mem's own keys) are replaced with markers before tool data, prompts and the last assistant message are stored. `CLAUDE_MEM_REDACT_DISABLED_BUILTINS` and `CLAUDE_MEM_REDACT_CUSTOM_PATTERNS` adjust the set, and server-runtime event bodies and tool log lines are covered too. (#2616, #4298)
- **Sign-in sends a usage summary.** The installer's cmem.ai sign-in request now also carries `install_state` (`fresh` or `update`) and a summary of the last 28 UTC days of local memory: per-day observation counts and discovery-token sums only, with no prompts, observation text, paths or project names. The installer prints the same figures as "Your memory so far". (#4266)
- **cmem account keys stay on the gateway.** A `cm_pro_` key is sent only to the cmem.ai gateway, from every key pool and the server runtime; before, one placed in a Gemini key setting was sent to Google (#4309, #4276). `GET /api/settings` also masks key pools stored as JSON arrays (#4309).
- **settings.json is owner-only.** Every writer creates `~/.claude-mem/settings.json` with mode 0600, and the cloud-sync skill no longer asks you to paste a sync token into chat. (#3498)
- **Excluded projects stay excluded.** Summaries skip unknown sessions and excluded checkouts, so an excluded OpenCode checkout no longer gets a session and an observer call every turn (#4310), and UserPromptSubmit honors `CLAUDE_MEM_EXCLUDED_PROJECTS` (#3311).
- **Less text leaves the machine.** Telegram session wrap-ups give file counts instead of paths (#4145), and recalled titles written into Grok Bot memory are stripped of control characters and fenced as untrusted text (#4146).
- **Telemetry.** New `worker_start_failed` and `supervisor_registry_degraded` events, a `top_abort_reason` field, `rate_limit`, `auth`, `deadline_exceeded`, `output_retry` and `drift` in `abort_reason`, and `chroma_zero_results` in `fallback_reason`. Telemetry stays opt-out with `npx claude-mem telemetry disable`.

### Windows

- **Worker starts.** Workers start through `Start-Process -WindowStyle Hidden` instead of Node's detached spawn, so no console window opens (#3529). The 2-minute spawn cooldown now starts only when a worker crashed during boot or could not be launched, not after any failed start (#3408).
- **Ports and locks.** The worker's listening socket is no longer inherited by child processes, a `spawn.lock` held by a dead PID is broken (#3309), and a start-token probe that times out no longer removes the PID-reuse guard (#4165).
- **Launching tools.** PATH lookups run `where.exe` directly (#3321), and an observer executable that cannot be spawned (a missing binary, or a `.cmd` shim Node refuses) is reported once as a setup error, with native `.exe` files preferred (#4122).
- **Dates.** When Bun cannot resolve the system time zone, dates fall back to a fixed UTC or ISO form instead of dropping SessionStart context or failing search. (#4126, #4302)

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v13.28.0...v13.29.0

## [13.28.0] - 2026-09-26

## Non-interactive installs now finish, and capture the signup

`npx claude-mem install` run without a TTY (an AI agent, CI, a script) used to stop on "provider must be explicit". It now completes on its own and still gives the user a way to sign in afterwards.

### Installer

- **Provider resolves instead of aborting.** A fresh non-interactive install with no `--provider` defaults to your Anthropic plan (local memory). An existing config keeps its saved provider, so `npx claude-mem update` never flips a CMEM Pro install to something else.
- **Saved personal providers are validated, not assumed.** A kept `gemini` / `openrouter` provider needs a usable key: saved in `~/.claude-mem/settings.json`, or exported in the environment. A saved CMEM gateway config still requires its saved key, because the worker locks that tuple to the key on disk (an exported replacement base URL and key together are accepted).
- **Deferred sign-in link.** Every non-interactive install that skipped sign-in prints an optional sign-in link as its last line, after the success line, so an agent relaying the output can show it to the user. It is best-effort, never changes the exit status, and is skipped when `CI` is set.
- **30-minute browser sign-in wait.** Interactive OAuth polling now honours the pairing's `expires_in` (capped at 30 minutes; 4 minutes when the server reports none) instead of a fixed short budget.
- **Persisted providers skip the blocking OAuth gate.** A non-interactive run that reuses a saved account-backed provider no longer opens a browser and polls until the pairing expires.
- **Accurate install summary.** The `Account:` line reflects whether a login actually ran: `OAuth login complete`, `Kept existing account (no login this run)`, or `Not required (local provider / host observer)`.
- **Provider error labels.** OAuth start failures are classified as `http_error` / `network` / `timeout` / `bad_body`; an abort that fires while the 2xx body is still streaming is a `timeout`, not `bad_body`.

### Telemetry

- New events: `installer_oauth_start_failed` (`outcome`, `interactive`, `phase`: login / deferred) and `installer_oauth_deferred` (`interactive`, always `false`).
- `install_completed` gains `provider_source`: `flag` / `default` / `persisted` / `prompt`.
- `installer_oauth_timeout` gains `phase` (login / enrollment).
- The installer scrubber drops persisted key values before any event leaves the machine.

### Privacy note

Local installs contact cmem.ai once, at signup, to create the sign-in link. Nothing else is sent to cmem.ai. Product telemetry is a separate, opt-out channel (`npx claude-mem telemetry`). The public docs, the `/how-it-works` skill, and the installer summary line now all say this plainly.

### Docs

- Installation, CMEM Pro headless, Cursor, and Telemetry pages updated for the non-interactive flow, the deferred link, and the new events.

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v13.27.1...v13.28.0

## [13.27.1] - 2026-09-26

## Fixes
- **Grok Bot live INDEX lists the seat's own rows first** (#4240). Each seat's 80-row `zz-claude-mem-inject.md` now lists that seat's project rows before any house-wide rows; house rows only fill the remaining slots, and the house query is skipped when the seat fills the window.
- **Seat self-saves show up in the INDEX.** Rows saved through `POST /api/memory/save` (for example Grok Bot `grok-seat-save`) were excluded by the concept filter; the seat query now includes them, and a successful manual save triggers an INDEX refresh.

## Also in this range
- Agent cost report: read-only GitHub merged-PR wins source (#4241).

## [13.27.0] - 2026-09-26

## Agent Cost Report — weekly rebuild

The `agent-cost-report` skill is rebuilt around measured data (#4238):

- **Dollars from transcripts.** Claude Code and Codex transcript tokens priced at OpenRouter list prices, labeled ESTIMATED; note-taker (observer) cost priced separately and never added to the headline; measured provider spend only from a sanctioned source (OpenRouter per-key snapshot, shown with its UTC bucket label); "unavailable" is never shown as $0.
- **Default window** is the last 7 full days in PT, today excluded; single-session and project scopes supported.
- **Timing-style report.** Self-contained `report.html` (no script, no external resources) plus PDF, `report.json`, `line-items.csv`, `evidence.json`: hero, Wins vs mistakes with two timelines on one day axis, cost ribbon, donut, day chart, useful ring, folded Details.
- **Behavior metrics.** A human/bot tagger on every user turn, frustration episodes, the Frustration Arc patterns P1–P12 plus tool errors and hedging, a low same-session mistakes line (upper bound in Details only), rule effectiveness, and a 70% spot-check gate for summary tiles. Optional classifier, off by default, capped at $2.00.
- **Gaps stay honest.** Mac transcripts extrapolated (low confidence) until a device export is merged; Grok Bot usage shown as unavailable; win cost unmeasured until sessions are linked to PRs.
- **Pipeline CLI** (`scripts/acr.py`, stdlib Python): `prices`, `collect`, `rollup`, `review`, `render`, `pdf`, `measure-openrouter`, `collect --export-device`, `rollup --device-usage`, `behavior-sample`, `sync-check`. 117 unit tests; `VERIFICATION.md` records the checks.
- The four mirror plugins carry byte copies of the skill, and `agent-cost-report` is pinned as a first-party skill id.

## [13.26.1] - 2026-09-26

## Cloud sync fixes (CMEM Pro)

- **Lapsed trial or revoked token no longer retries forever.** When the sync server answers 401/403, claude-mem pauses cloud sync, re-checks once an hour, and resumes on its own after a renewal. Status explains the cause: renew at cmem.ai/pro (subscription inactive) or reconnect at cmem.ai → Connect (token no longer valid).
- **Sync failures are no longer silent.** A paused or long-failing sync now shows one plain-language line in the SessionStart context, and `/api/sync/status` gains `authError` and `health`. HTML error pages are summarized instead of dumped.
- **#4228:** installs with cloud sync off clear the leftover `sync_outbox` backlog on worker start.
- **#4086:** one op the sync server keeps rejecting (e.g. `revision_hash_conflict`) is quarantined after 3 attempts so the rest of the queue keeps uploading.

PR: #4236

## [13.26.0] - 2026-09-26

## CMEM Pro cloud sync moves off Cloudflare

The old Cloudflare Worker hub (`sync-hub.black-pond-afbb.workers.dev`) was failing every request because it hit Cloudflare Free plan caps. Cloud sync now runs on a new protocol-v2 hub at **https://sync.cmem.ai** (Fly + Neon Postgres).

### Plugin changes
- **Automatic hub URL migration:** on startup, a `CLAUDE_MEM_CLOUD_SYNC_HUB_URL` that still points at the legacy workers.dev host is rewritten to `https://sync.cmem.ai`. You don't need to reconnect.
- **Retry-After backoff:** cloud sync now honors `Retry-After` on 429/503 responses and stops hammering the hub.
- **Looser checkpoint check:** the push checkpoint validation is more tolerant, so a hub that moved no longer wedges sync.

### Infrastructure (#4232, #4233)
- New `services/sync-api`: a protocol-v2 port of `workers/sync-hub` on Postgres.
- The Worker gets `FORWARD_ORIGIN` pass-through mode, which proxies every request to the new hub and touches no Durable Objects or KV.

## [13.24.23] - 2026-09-11

- fix(supervisor): jail SDK subprocess cwd (#4054)
- fix(hooks): anchor project names to Claude project dir (#4055)

npm publish is handled separately.

## [13.24.22] - 2026-09-11

- fix(sqlite): skip empty-title observations at capture (#3176)

npm publish is handled separately.

## [13.24.21] - 2026-09-11

- fix(session): use latest user_prompts text on rehydration (#4049 / #4047)

npm publish is handled separately.

## [13.24.20] - 2026-09-11

- fix(build): stop regex bundle rewrite that can delete a declaration (#4044)
- fix(sync-hub): bound scheduled projection repair work (#4046 / #3555)

npm publish is handled separately.

## [13.24.20] - 2026-09-11

- fix(build): stop regex bundle rewrite that can delete a declaration (#4044)
- fix(sync-hub): bound scheduled projection repair work (#4046 / #3555)

npm publish is handled separately.

## [13.24.19] - 2026-09-11

- fix(cli-resolve): stop cold-start false "too old" and name spawn failures (#4036)
- fix(install): find bun/uv where installers place them (#4038)
- fix(worker): stop ENOENT when Bun runtime path is bad (#4039)
- fix(hooks): skip plugin cache sessions (#4042)
- fix(chroma): stop JSON parse crashes aborting sync (#4040)
- fix(settings): normalize localhost worker host to 127.0.0.1 (#4041)
- fix(oauth): sanitize macOS keychain account to match Claude Code (#4045 / #4037)

npm publish is handled separately.

## [13.24.18] - 2026-09-11

Ships from main since v13.24.17:

- #4029 — stop discarding session-summary responses (server-beta; rehost #3587 / recurrence of #1345)
- #4030 — bound session-summary input by payload size not event count (rehost #3584)
- #4032 — reuse OpenAI-compatible synthetic session IDs (rehost #3597)
- #4033 — trip worker-unavailable fail-loud latch once, then fail-open (rehost #3489)
- #4034 — test pin observation type handling against mode enum (rehost #3593)
- #4031 — bound sync_outbox growth when cloud sync unconfigured (rehost #3616; complementary to #4027)

Does not npm publish from this release authoring step. Prioritizer publishes from tag.

## [13.24.17] - 2026-09-11

- #4026 / #3575 — health probes honor the caller's remaining deadline
- #3445 — detect macOS Codex desktop-bundled CLI
- #4027 — register memory_session_id once (NULL-only); keep first id so sync outbox stops amplifying

## [13.24.16] - 2026-09-11

- #3629 — fix(observer): stop writing NULL memory_session_id at generator start
- #3640 — fix(install): write a runtime-only package.json / stop shipping dev tree-sitter grammars into the marketplace
- #3631 — fix(chroma): classify a dead-transport handshake as ChromaUnavailableError

## [13.25.3] - 2026-09-21

- #4166 — security: harden unauthenticated settings writes and telemetry error scrubbing (reported privately by Theon Alleyne)

## [13.24.15] - 2026-09-11

- #3727 / #3706 — daemon no longer inherits user project cwd; worker cwd is DATA_DIR (Windows folder lock fix)
- #4021 — test(windows): only skip the ghost gate for the one runtime signature

## [13.24.14] - 2026-09-11

- #4015 — skip creating empty CLAUDE.md files
- #4016 — scan configured dot-directories for transcripts
- #4017 — accept empty OpenRouter reasoning responses
- #4014 — tolerate negative statfs availability in cleanup
- #4019 — serialize FileTailer reads; clear partial on truncation
- #4018 — upgrade shell-quote to 1.9.0 (CVE-2026-13311)

## [13.24.13] - 2026-09-11

- #3726 — Windows CredRead shim compiles (OAuth token lookup)
- #4009 — ship bug-report CLI in the package
- #4010 — Windsurf hooks.json BOM-tolerant read
- #4011 — project-filter expand ~ with a path separator
- #4012 — stop reparenting ~user/ transcript watch paths

## [13.24.12] - 2026-09-11

- #4003 retry max_completion_tokens on GPT-5 400s
- #4005 use remote ancestry to adopt merged worktrees
- #4006 fail open on malformed hook stdin
- #3826 delete the stale trial acknowledgement constant
- #3773 mention Codex hook trust after install
- #4008 resolve Volta Bun shims to bun.exe

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v13.24.11...v13.24.12

## [13.24.11] - 2026-09-11

- #3994 CLAUDE_MEM_FETCH_VERBOSE
- #3992 ghost-gate fixture handshake
- #3996 strip image payloads from observation prompt
- #3998 requeue on observer transport failure
- #3999 pause session on reactive quota error
- #3995 fit session block to hook output limit
- #3997 CLAUDE_MEM_SERVER_MAX_OUTPUT_TOKENS
- #4000 configurable LLM per-attempt deadline

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v13.24.10...v13.24.11

## [13.24.10] - 2026-09-11

## What's Changed
* fix(sync): shrink content flush batches and raise hub push timeout by @thedotmack in https://github.com/thedotmack/claude-mem/pull/3991
* chore(release): 13.24.10 by @thedotmack in https://github.com/thedotmack/claude-mem/pull/3993


**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v13.24.9...v13.24.10

## [13.24.9] - 2026-09-11

## What's Changed
* chore(release): 13.24.8 by @thedotmack in https://github.com/thedotmack/claude-mem/pull/3981
* fix(worker): salvage prose-only observations instead of dropping them (closes #3351) by @rodboev in https://github.com/thedotmack/claude-mem/pull/3363
* fix(observer): skip textless assistant frames before batch confirm (Fixes #3492) by @stantheman0128 in https://github.com/thedotmack/claude-mem/pull/3501
* fix(installer): tolerate non-string OpenCode context bodies (refs #3330) by @rodboev in https://github.com/thedotmack/claude-mem/pull/3383
* fix(opencode): honor persisted worker port settings (closes #3365) by @rodboev in https://github.com/thedotmack/claude-mem/pull/3402
* fix(search): fall back after empty semantic misses (closes #3361) by @rodboev in https://github.com/thedotmack/claude-mem/pull/3399
* fix(chroma): tolerate CJK list backfill by @ousamabenyounes in https://github.com/thedotmack/claude-mem/pull/3430
* fix(sqlite): populate session_summaries files_read and files_edited (#3517) by @stantheman0128 in https://github.com/thedotmack/claude-mem/pull/3530
* fix(hooks): dedupe file-context injection per session (#3480) by @ousamabenyounes in https://github.com/thedotmack/claude-mem/pull/3486
* fix(observer): don't store observations parsed from the init reply by @sanztheo in https://github.com/thedotmack/claude-mem/pull/3877
* fix(hooks): stop login-shell PATH rebuild on Claude Code hooks (#3190) by @stantheman0128 in https://github.com/thedotmack/claude-mem/pull/3453
* fix: say why the worker died instead of listing suspects by @yetanotherflo in https://github.com/thedotmack/claude-mem/pull/3894
* fix(openrouter): never send an empty messages array to the API (Fixes #3491) by @stantheman0128 in https://github.com/thedotmack/claude-mem/pull/3493
* fix(server-beta): carry session folder onto generated observation metadata by @alessandropcostabr in https://github.com/thedotmack/claude-mem/pull/2671
* fix(server-beta): re-pin payload.generation_job_id on idempotent re-create by @alessandropcostabr in https://github.com/thedotmack/claude-mem/pull/3583
* fix(server-beta): accept contentSessionId on /v1/memories, mirroring /v1/events by @alessandropcostabr in https://github.com/thedotmack/claude-mem/pull/3586
* fix(search): answer CJK and Japanese queries by substring by @ntdatt812 in https://github.com/thedotmack/claude-mem/pull/3810
* fix(observer): recognise the CLI's signed-out wording as an auth failure by @ntdatt812 in https://github.com/thedotmack/claude-mem/pull/3786
* fix(observer): don't confirm the queued batch on mid-stream empty SDK chunks (#3869) by @thedotmack in https://github.com/thedotmack/claude-mem/pull/3984
* security: close credential leak paths (#3861 / #3680) by @thedotmack in https://github.com/thedotmack/claude-mem/pull/3985
* fix(sync): quarantine stale content-outbox origin_device_id after device remint by @thedotmack in https://github.com/thedotmack/claude-mem/pull/3987
* fix(opencode): read tool arguments from hook input (refs #3678) by @rodboev in https://github.com/thedotmack/claude-mem/pull/3766
* fix(opencode): stamp platformSource on worker posts (refs #3678) by @rodboev in https://github.com/thedotmack/claude-mem/pull/3767
* fix(windows): bound the port-occupancy probe so a ghost listener cannot hang the launcher by @weiconghe in https://github.com/thedotmack/claude-mem/pull/3989
* fix(observer): surface quota cooldown on observer-health and session-start by @thedotmack in https://github.com/thedotmack/claude-mem/pull/3986
* chore(release): 13.24.9 by @thedotmack in https://github.com/thedotmack/claude-mem/pull/3990

## New Contributors
* @sanztheo made their first contribution in https://github.com/thedotmack/claude-mem/pull/3877
* @yetanotherflo made their first contribution in https://github.com/thedotmack/claude-mem/pull/3894
* @ntdatt812 made their first contribution in https://github.com/thedotmack/claude-mem/pull/3810

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v13.24.8...v13.24.9

## [13.24.8] - 2026-09-11

Bugfix patch — eight fixes that landed after 13.24.7.

### Cloud sync
- **Stale device-id outbox heads**: ops stamped with a stale `origin_device_id` that the server rejects with `400 invalid_ops` are now quarantined instead of blocking the whole sync outbox forever (#3973)

### Hooks & sessions
- **`resume` matcher**: the SessionStart hook now fires on `claude --resume`, so resumed sessions get memory context injected (#3969)
- **Empty-string cwd**: an empty `cwd` is treated as absent and falls through to the normal fallbacks instead of resolving to the wrong project (#3977)

### Worker / runtime
- **bun-runner EPIPE**: `child.stdin` now has an error listener, so a worker that exits early no longer crashes the hook with an unhandled EPIPE (#3976)
- **Bun socket closed**: Bun's "socket connection was closed" error is classified as worker-unavailable, so it takes the graceful fallback path rather than surfacing as a hard failure (#3978)

### Providers
- **OpenRouter detection**: OpenRouter is classified by exact hostname, not a URL substring match, so lookalike base URLs are no longer misrouted (#3979)

### Database
- **session_summaries FK cascade**: `ON UPDATE CASCADE` is preserved when the `session_summaries` table is rebuilt by migrations (#3980)

### CI
- **grammar-lib-reuse test**: fixed a CI timeout and an inter-test state leak (#3975)

**Upgrade:** `npx claude-mem@13.24.8` or update the plugin from the marketplace.

## [13.24.7] - 2026-09-11

Post-13.24.6 stability & correctness fixes.

### Chroma / vector store
- **Chroma lock/owner**: reuse Chroma writer owner within process (#3919); reap unreadable writer lock past grace (#3916)
- **Chroma backfill**: stop a backfill run after repeated batch failures
- **Chroma-MCP reap**: reap chroma-mcp trees no worker owns at boot (#3905)

### Quota & resource management
- **Quota overage**: ignore inactive overage utilization (#3903)

### Grammar & parsing
- **Grammar-once**: build each grammar once instead of recompiling per query (#3926)

### Windows
- **Ghost listeners**: reclaim ghost listeners left by out-of-band worker deaths (#3900)

### Auth / config
- **OAuth CLAUDE_CONFIG_DIR**: honor CLAUDE_CONFIG_DIR for the Claude Code keychain entry and the SDK subprocess env (#3908)

### Codex
- **Codex reinject**: re-inject memory after compact and clear (#3880)

### Search
- **Search relevance**: hydrate Chroma matches in relevance order, not by date (#3881)

### Worker / supervisor
- **Field optimizer**: honor field optimizer deadline and compact Edit observer view (#3939)
- **Supervisor concurrency**: parked slot-waiters follow the live concurrency cap; a provider switch restarts a parked generator (#3909)

### OpenRouter
- **Model fallbacks**: map the model list onto the native models[] fallback array (#3971)

### Setup
- **Plugin deps**: guard plugin deps on completeness, not node_modules existence (#3972)

---

**npm publish** is handled separately by the Prioritizer.

## [13.24.6] - 2026-09-11

### Bug Fixes

- **Fix version-mismatch kill loop** — stale worker bundles stamped 13.24.1 triggered continuous recycle storms; worker-service now validates its own bundle version and exits cleanly on mismatch (#3940, #3961)
- **Corpus type filter** — observation type filters are now preserved through corpus build, fixing incorrect unfiltered results (#3892)
- **Title unwrap** — parser correctly unwraps label-wrapped observation titles instead of double-wrapping (#3907, #3947)

### Also included (landed between v13.24.5 tag and this release)

- fix(chroma): record failed live writes as pending (#3917, #3949)
- fix(sqlite): keep post-v7 columns through session_summaries rebuild (#3955)

### Notes

- v13.24.5 was published with bundles incorrectly stamped 13.24.1, causing the kill-loop. This release rebuilds all bundles with the correct 13.24.6 stamp.
- npm publish is handled separately by the Prioritizer.

## [13.24.5] - 2026-09-09

## CCS Align + overnight ships

Fleet can install from npm again (`npx claude-mem@13.24.5` / `latest`).

### Highlights since v13.24.1
- **CCS Align Phases 0–3** (#3934–#3937) — middle cache, exclude marks, rules walker, sign-off; skill at `plugin/skills/ccs-align`
- **Grok Bot awareness push pilot Phase 0+1** (#3931)
- **OpenRouter daily list-price history** for expense reports (#3932)

Main tip: `8bc631a7`

## [Unreleased]

### Grok Bot awareness push pilot (Phase 0 + Phase 1)

- Transcript watches now carry `agentId` from `agent-transcripts/<agent_id>/` through `ingestObservation`, so Grok Bot observations are labeled with the host agent.
- Agents that already have a `memory/` tree are watched even without `profile.json`.
- Grok Bot capture stays on the transcript watcher (no host hooks), so `#2188` empty-stdin / `CAPTURE_BROKEN` does not block this feed.
- After `processAgentResponse`, a fifth fire-and-forget consumer appends needle observations as `- YYYY-MM-DD [awareness] …` lines into `<agentDataRoot>/agents/<agent_id>/memory/log/YYYY-MM.md` for pilot agents LFG and Orifice. Atomic write + content dedupe. Never writes `profile.md` / user-memory / project memory. Gated by `CLAUDE_MEM_GROK_BOT_AWARENESS_*` settings.

## [13.24.1] - 2026-09-05

## Patch release — ship the rebuilt plugin bundles

`v13.24.0` bumped every manifest to 13.24.0 but never re-ran the build, so the committed
`plugin/scripts/*.cjs` artifacts still carried the 13.23.1 bytes. Because the Claude Code
marketplace installs straight from this repo (`.claude-plugin/marketplace.json` →
`"source": "./plugin"`), marketplace users on 13.24.0 were executing 13.23.1 code.

That mismatch put the worker in an unbounded kill/respawn loop: `ensureWorkerRunning()`
compares the resolved plugin version (13.24.0, from the plugin cache directory name)
against the worker's baked-in `__DEFAULT_PACKAGE_VERSION__` (13.23.1, reported by
`/api/health`), SIGKILLs on mismatch, and respawns the same stale file on the next hook
event — taking the in-flight observer down with it every time.

### What's in this release

- **Rebuilt plugin bundles** (#3857, merged as #3878) — `plugin/scripts/worker-service.cjs`,
  `mcp-server.cjs`, `server-service.cjs`, `transcript-watcher.cjs` and `plugin/sqlite/SessionStore.js`
  are regenerated from source, so the shipped artifacts match the manifest version.
- **Clean patch version** — 13.24.1 so existing 13.24.0 installs actually pull the corrected
  artifacts on upgrade rather than sitting on a cached, byte-identical 13.24.0.

### Upgrading

Marketplace users: update the plugin. npm users: `npx claude-mem@13.24.1`.

Ships the fix for #3857 (PR #3878).

## [13.24.0] - 2026-09-03

## Independent Cursor and Grok Bot marketplace plugins

### Ship claude-mem as two store plugins plus a host-observer install path (#3842)

claude-mem now installs as two independent Cursor marketplace plugins — `claude-mem-cursor` and `claude-mem-grok-bot` — instead of one glued listing. Each host can be installed alone. Grok Bot does not require Cursor hooks, the Claude CLI, or an xAI API key.

**Install matrix**

- `npx claude-mem install --ide cursor`
- `npx claude-mem install --ide grok-bot`
- both flags together is optional

**Observer**

- `--provider host` uses a local OpenAI-compat loopback so the already-logged-in host agent writes observations. No API key. Alias of OpenRouter + loopback URL + dummy key + host model.
- `--provider openrouter` remains the remote path (cmem.ai inference or any OpenAI-compat URL)
- Claude and Gemini providers stay

**Worker**

- Default stays local. Existing `--runtime server --server-url` still points at a remote worker.
- The host-observer shim never binds the worker port. If 37777 is taken, the shim uses 37778 (or `CLAUDE_MEM_HOST_OBSERVER_PORT`). A healthy worker is not restarted.

**Ingest**

- Cursor: existing `hook cursor` events with `platformSource=cursor`
- Grok Bot: no hooks. Transcript watcher on `agent-transcripts/*/*.jsonl` with `platformSource=grok-bot`
- `POST /api/memory/save` honors `metadata.platformSource`

**CLI**

- `npx claude-mem mcp` stdio entry
- `npx claude-mem hook cursor`

Docs: `docs/store-plugins.md` install matrix and public Mintlify page `docs/public/grok-bot/index.mdx`. Plugin ids locked: `claude-mem-cursor`, `claude-mem-grok-bot`.

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v13.23.1...v13.24.0

## [13.23.1] - 2026-09-01

## Fix: the quota guard and `usage_limit_hit` never fired

### The SDK's rate-limit message was matched by the wrong shape (#3838)

The quota guard (#2234) and the `usage_limit_hit` telemetry event added in 13.23.0 (#3837) both read the observer's SDK stream for a `system` message with subtype `rate_limit`. The SDK has never sent that. `SDKRateLimitEvent` in the pinned SDK (0.3.172) is a top-level `{ type: 'rate_limit_event', rate_limit_info }` message in the `SDKMessage` union, and no `system` subtype named `rate_limit` exists in its declarations.

So the guard never matched, `RateLimitStore` stayed empty, the subscription quota abort never fired, and `usage_limit_hit` stayed at zero across more than a thousand Claude-provider installs already running 13.23.0.

`extractRateLimitInfo` in `RateLimitStore.ts` now accepts the real shape and still tolerates the legacy `system`/`rate_limit` form. `ClaudeProvider` routes the stream through it. The guard logic and the event emission are unchanged.

Verified against the SDK's own type declarations and, independently, by Greptile's mocked-stream harness: subscription and OAuth sessions abort after a rejected event, API-key sessions stay exempt, and unrelated or malformed messages leave the store untouched.

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v13.23.0...v13.23.1

## [13.23.0] - 2026-09-01

## Telemetry: know when users run out of Claude Code usage

### New `usage_limit_hit` event (#3837)

claude-mem now reports to PostHog when the Claude subscription behind a session runs out of usage. Nothing tracked this before: the only quota signal was `abort_reason: quota` on the observer rollup, which fires when claude-mem's own guard stops early, not when the user's session is blocked. The Stop hook never fires on a limit-hit turn, so the transcript path could not carry it either.

The observer runs on the same account as the observed session, so the SDK's `rate_limit` stream reporting a window as `rejected` is the moment the user's own Claude Code session ran out. The worker captures the event there with:

- `limit_window` — five_hour / seven_day / seven_day_opus / seven_day_sonnet / overage / unknown
- `overage_status` — allowed / allowed_warning / rejected / unknown
- `is_using_overage` — boolean
- `resets_in_minutes` — whole minutes until the window resets, floored at 0
- plus the existing `ide`, `provider`, `observed_model`, `observed_billing`

Closed enums, a boolean, and one integer. The provider's limit message text never leaves the machine. All four keys are on the scrub whitelist and documented in `telemetry.mdx`.

**Deduped.** `RateLimitStore.set` now reports only a fresh rejection, so a window that stays rejected across many observer requests emits once. It emits again after a reset or an allowed snapshot in between. A worker restart while still capped re-emits once.

**Limits.** Fires only when the observer runs on Claude with a subscription login. API-key, Gemini, and OpenRouter observers never see the SDK rate_limit stream.

### Fix: quota refusals in Claude Code's real wording no longer drop work

`isQuotaLimitedObserverOutput` only matched "claude usage limit", "weekly", and "subscription" wordings. Claude Code actually writes "You've hit your session limit · resets …", "You've reached your Fable 5 limit…", and "You're out of usage credits…". Those turns were classified as ordinary prose and the queued batch was dropped. They now pause the generator and preserve the batch like every other quota refusal. The detector also skips XML like its two siblings.

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v13.22.0...v13.23.0

## [13.22.0] - 2026-09-01

## What's new

### Telemetry: observed model, source, and billing tier (#3836)

PostHog previously only knew the *observer* model (the model claude-mem uses to write observations). The `observer_turn_rollup` event now also reports the session being observed:

- **`observed_model`** — the model the user's IDE session is running (e.g. `claude-fable-5-1`), read from the transcript's last assistant entry on each Stop hook.
- **`observed_billing`** — a closed, low-cardinality enum: `max | pro | team | enterprise | subscription | api_key | bedrock | vertex | foundry | unknown`, detected in the hook process from Claude Code's environment and `~/.claude.json`'s `oauthAccount.organizationType`.
- **`ide`** and **`provider`** now actually reach PostHog on the rollup. The docs already claimed this; the rollup computation was dropping them.

### Storage

- `sdk_sessions` gains two nullable columns, `observed_model` and `observed_billing` (schema version 50). The migration is idempotent and runs on worker start.

### Privacy

- Only `oauthAccount.organizationType`, `oauthAccount` presence, and `customApiKeyResponses.approved` are read from `.claude.json`, and the parsed object is projected to those fields immediately. Parse failures log only the error class name, never the message.
- Both new properties are whitelisted in the telemetry scrubber and documented in `docs/public/telemetry.mdx`.

### Performance

- The Stop hook now reads the transcript once for both the last assistant message and the observed model (previously one read; the new field did not add a second).

## [13.21.2] - 2026-08-31

**Payment is deferred until after you've read the offer.**

Picking CMEM Pro in the installer opened a browser on a bare Stripe card form. `/api/pro/trial/claim` redirected a non-entitled user straight into Checkout, so `/pro` — the page that actually explains the plan — was only ever reached on an error or a cancellation.

The claim route now sends those users to `/pro?from=installer&pairing=…&trial=30` and starts Checkout only when the offer page's CTA asks for it. Nothing about the Checkout session changed — same trial length, same pairing metadata, same success and cancel URLs. It just happens after the offer instead of before.

That half is server-side and **already live for 13.21.0 and 13.21.1 too** — it changes where the route sends people, not the URL the installer opens.

**In this release:**

- **CMEM Pro is pre-selected** on the provider prompt. It is the recommended path, and selecting it no longer means "pay now".
- **Claude Code is pre-selected** on the IDE prompt, along with anything else detected.

Both prompts opened with nothing checked, which made the recommended path a required chore before the install could continue. They are still multiselects — uncheck and pick something else if you want.

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v13.21.1...v13.21.2

## [13.21.1] - 2026-08-31

**The trial is 30 days everywhere now.**

The installer's provider screen already advertised a 30 Day Free Trial and the server already issued 30-day checkout URLs — but every other surface still said 7, and the promo links carried no trial length at all.

That last part mattered more than copy. `cmem.ai/pro` is deliberately length-neutral without an explicit `?trial=`, so a click from the session-start banner, the viewer, or the context banner landed on a page that never named a trial length and sent no trial into Stripe Checkout. Those links now carry it.

- Every promo link emits `?from=<surface>&trial=30` — session-start banner, context banner, welcome hint, viewer header, installer, fallback notice.
- `PRO_TRIAL_DAYS` in `src/shared/pro-promo.ts` is the single knob, mirrored in the viewer's own copy (its tsconfig pins `rootDir` and cannot import the shared module).
- The installer's Next Steps screen shows the trial link again. `'installer'` was a declared promo source with no caller after the Next Steps trim in v13.21.0, so the last screen of the funnel never mentioned the offer. It shows for non-Pro installs only.
- Copy: "free week" → "free trial" in the fallback notice and the countdown line. README and install docs now say 30 days.

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v13.21.0...v13.21.1

## [13.21.0] - 2026-08-31

Installer release. Fixes the outage that made 13.20.0 uninstallable, and reworks the account/provider flow.

## Installs no longer hard-fail when cmem.ai is unreachable

13.20.0 required browser OAuth before the provider choice, unconditionally. When the server endpoint it depended on turned out not to be deployed, every install died on "Could not start OAuth login."

`--provider claude` now skips login entirely. It configures memory against your own Anthropic plan and never contacts cmem.ai, so there is no account question for login to answer.

Keyed on the explicit flag, not on reachability: falling back to a local install whenever cmem.ai happened to be down would silently change what you get. `gemini` and `openrouter` stay gated, because openrouter is the transport for the cmem gateway.

## The trial length is no longer pinned to 7 days

The installer used to require the checkout URL to say exactly `trial=7`, so the server could not change its own offer without breaking every published installer — and the rejection surfaced as "Could not start OAuth login", naming nothing. The URL shape is still validated strictly; the number is now the server's to choose.

## The provider screen is two lines

    Select Provider:
    ================
    [ ] CMEM Pro (30 Day Free Trial: Tokens for Observations + Real-Time Cloud
        Sync for Claude.ai, ChatGPT.com, anything that accepts an MCP Connector)
    [ ] Use your Anthropic Max Plan (no cloud sync, uses tokens for observations)

The nine-bullet benefits note that printed above it is gone.

## The billing acknowledgement moved to checkout

It was a terminal prompt asking you to confirm charge terms before you could see what you were agreeing to. It is a term of the charge, so it now appears on the screen that takes the card, above the pay button.

## Login is only about logging in

- A server-reported checkout stage during login no longer renders "Waiting for CMEM Pro setup in the browser...".
- The login hand-off prints the URL, then waits: `Continue setup in browser... (hit return to open automatically)`. The URL comes first, so headless and SSH sessions are never blocked.
- The post-login browser page now says "Close this window and go back to your terminal" instead of linking to the dashboard, which abandoned an install still waiting on that round-trip.

Fixed: the checkout hand-off briefly also waited for Return, which stalled the install outright. It opens directly again.

## Next Steps is shorter

Dropped the `CLAUDE_MEM_WELCOME_HINT_ENABLED` opt-out, the uninstall warning, and the A/B framing that presented "just start working" as a decision.

## [13.20.0] - 2026-08-31

Consolidates the observer, quota, and installer work onto one release.

## Observer no longer burns your allowance on doomed requests

An exhausted allowance used to buy one refused request per captured tool call, for the rest of the billing cycle: the generator exits on the refusal, and the next observation starts a fresh one that earns the same refusal.

- A quota breaker now withholds requests for a cooldown and then admits exactly **one** probe to re-check, instead of letting every live session through the moment the window elapses.
- The breaker persists, so restarting the worker no longer resets it.
- Quota returned as assistant prose (which aborts rather than throwing) now arms the breaker and the health ledger too. That path was previously invisible: the allowance was spent, nothing would ever store, and you were told nothing.
- Probe claims are scoped to the generator that took them, so an earlier generator's exit can't clear a later session's probe and wedge the provider shut.

## Capped users are no longer told to restart

Hitting your allowance is not an outage. The session-start warning stopped presenting it as one, and stopped recommending a restart that cannot help.

## Observer conversations are bounded

The observer now runs in bounded generations seeded from memory, and a recycled generation is briefed from the real session-start context rather than starting cold. A recycle resumes on its own, so the last observation of a session is no longer stranded waiting for a tool call that never comes. Two unbounded request loops were closed.

## Automatic fallback when the claude-mem key is exhausted

When the cmem gateway terminally rejects the delivered key, memory falls back to your Anthropic plan and says so once at session start. This is treated as the promised switch, not an outage, so it stays out of the health ledger and never triggers the outage warning.

## Installer: the login step is only about logging in

Every install is account-first, and the provider choice (CMEM Pro vs. your own Anthropic plan) now happens strictly after login. The login step carries no plan or pricing language:

- A server-reported checkout stage during login no longer renders "Waiting for CMEM Pro setup in the browser…". That wording is scoped to enrollment.
- The pre-login note explaining provider mechanics is gone. Both browser hand-offs now print the URL, then wait: `Continue setup in browser... (hit return to open automatically)`. The URL prints first, so headless and SSH sessions are never blocked — open it by hand and the wait clears on Return.
- Signup links were replaced with OAuth pairing, and signed-in provider transitions were hardened.

**Known limitation:** a non-interactive install that cannot reach cmem.ai now fails rather than silently configuring a local-only install, including runs that pass `--provider claude`. A bypass for explicit local providers is coming in the next release.

## [13.19.0] - 2026-08-31

## Restart the memory worker in one click

When the observer stops saving, the outage warning used to point at
`~/.claude-mem/settings.json`. A restart clears nearly every one of these
outages (a wedged or SIGKILL'd provider subprocess), so the warning now leads
with the restart, offered two ways:

```
Restarting the memory worker clears almost every outage. Do one of these:
  Click to restart:  http://localhost:37777/restart
  Or in a terminal:  npx claude-mem restart

Still failing after the restart? Run: npx claude-mem doctor
```

`GET /restart` serves a page whose button restarts the worker and waits until
the replacement is actually up before telling you so.

### The warning is also easier to see

- **Moved below the injected context.** The timeline runs long enough that a
  warning at the top had already scrolled off by the time context finished
  printing.
- **Shown in red** in the terminal. The agent's copy stays clean — ANSI escapes
  there are just noise in the model's context.

### Safety notes

The restart page is deliberately conservative:

- The `GET` is inert. Restarting is a `POST` behind a real click, so a page that
  merely names the URL in an `<img>` cannot bounce your worker.
- The route refuses to be framed (`frame-ancestors 'none'`, `X-Frame-Options:
  DENY`), so an attacker cannot frame it and harvest the click through an
  overlay.
- Success requires the successor, not the corpse: a *different* pid on `/health`
  (the dying worker answers for the whole graceful-shutdown window) **and**
  `/api/readiness` ok (a bound port is not a ready worker).

`/health` now reports `pid` to make that check possible.

## [13.18.1] - 2026-08-31

## Observer sessions stay silent and never contact other agents

The memory observer is a passive recorder by design, but nothing in its prompt actually said so. This release makes both rules explicit in `observer_role`, which is injected into the observer's prompt on every turn.

**SILENT BY DESIGN** — the observer session runs invisibly in the background. The session it watches does not know it is being observed, and it must stay that way: an agent that knows it is being watched changes its behavior in unpredictable ways, which corrupts the very record the observer exists to create.

**NO CONTACT** — never contact, message, ping, or notify any other agent or session, including the observed one. No spawning subagents, no asking for input, no attempting to influence work in progress. One-way recorder: observations in, XML out.

### Scope

Applied to all four base modes — `code`, `email-investigation`, `law-study`, and `meme-tokens`. The 32 localized and `--chill` variants override only placeholders and footers, so they inherit the new text automatically.

The mode-creator authoring reference also gained the rule (worked example plus a prompt-quality checklist item), so modes authored later carry it forward.

**Full changelog**: https://github.com/thedotmack/claude-mem/compare/v13.18.0...v13.18.1

## [13.18.0] - 2026-08-29

Every CMEM Pro trial offer is now 30 days.

The 7/14/30 installer split has been called — 30 won on signups. The installer offers 30 days on every run, and the session-start banner, context banner, welcome hint, viewer header, and cursor-hooks docs now say 30 days and pass trial=30 explicitly, so a click can't land on a shorter arm. 7 and 14 remain valid values on [cmem.ai](http://cmem.ai).

## [13.17.2] - 2026-08-29

## What changed

- **Fast, bounded Codex startup context.** Removes the synchronous version/dependency check and duplicate one-shot MCP startup from Codex `SessionStart`, uses the persistent local worker path, caps API requests at 2 seconds, and keeps the supported cold-start path bounded. Warm startup verification returned injected context in under one second. ([#3789](https://github.com/thedotmack/claude-mem/pull/3789))
- **7/14/30 installer-offer measurement.** Records every user-visible CMEM Pro offer surface as `pro_offer_viewed`, with `trial_days`, canonical `trial_variant`, and installer source/surface labels. Total displays and unique anonymous installs can now be compared with trial starts per arm. ([#3792](https://github.com/thedotmack/claude-mem/pull/3792))

## Privacy and behavior

Offer measurement uses the existing consent-gated anonymous install UUID and strict property whitelist. It never sends email addresses, sign-in links, pairing secrets, device codes, prompts, paths, or source content. This release does not change trial assignment, offer copy, pricing, or checkout behavior.

## [13.17.0] - 2026-08-28

Installer trial-length offers
- Assigns one stable 7-, 14-, or 30-day CMEM Pro trial offer per installer flow.
- Shows the exact assigned length consistently in prompts, retry/resend flows, activation summaries, and cmem.ai links.
- Sends the same trial length to the web start API and preserves it across reruns.
- Adds focused coverage for all three arms and legacy-state recovery.

## [13.16.1] - 2026-08-26

## 🪟 The Windows Megafix

Windows support goes from *technically works* to *actually solid*. Rollup of five fixes (#3661), validated on real Windows 11 hardware by a community tester who could reproduce the production failure on demand.

### Fixed

- **Chroma process-tree cleanup** (#3644) — worker shutdown/restart now kills the entire `uvx → uv → python → chroma-mcp` chain on Windows *and* POSIX, with PID-identity checks so a recycled PID is never mistaken for ours. No more zombie Python processes, no more port 37777 wedged under a dead PID.
- **`tree-sitter.exe` resolution** (#3647) — smart file reads no longer silently return nothing on Windows.
- **`~\` tilde paths** (#3648) — Windows-style home paths in settings expand correctly; POSIX paths containing backslashes are now explicitly left untouched (previously they could be mangled).
- **Git Bash preflight** (#3649) — `install`/`doctor` fail loudly with a clear message when Git Bash is unreachable, instead of every hook crashing cryptically. Checks every `git` on PATH, so non-standard installs (e.g. `D:\...`) resolve.
- **`npm run build-and-sync` on Windows** (#3657) — no rsync or POSIX shell needed; a portable mirror reproduces `rsync -a --delete` semantics on all platforms, and `worker:logs`/`worker:tail` work in PowerShell (and fix a broken `tail -f` invocation on macOS).

### Review hardening

- Mirror refuses overlapping source/destination roots before touching the filesystem (Greptile P1).
- Log tailing survives rename-and-recreate rotation via file-identity tracking (Greptile P2).
- Doctor: a missing npx install marker with deps present is a warning, not a failure — marketplace and dev installs never have one.

### Verification

2,700+ tests green on macOS/Linux/Windows CI, Greptile 5/5, cross-platform regression review found no blockers, and both doctor fixes re-confirmed on the tester's Windows 11 machine.

## [13.16.0] - 2026-08-25

## claude-mem for Cowork 🧠

Claude started remembering Cowork tasks today — this release takes it further.

### New: claude-mem-cowork plugin
A second plugin in the marketplace, built for **Cowork** (native Claude app — mobile, web, desktop cloud sessions):

- Hooks capture tool use in ephemeral Cowork containers and stream fragments to cmem.ai, where Pro runs the observer server-side
- Compiled observations are injected into every new session and every spawned agent
- **Fail-soft by design**: no API key → silent no-op; cmem.ai unreachable → events spool locally and flush later; every hook exits 0 unconditionally
- Credential redaction hardened: short and whitespace-bearing values, any Authorization scheme, Cookie headers, full URI userinfo
- mem-search + mem-setup skills bundled

Install in any Cowork session:
```
/plugin marketplace add thedotmack/claude-mem
/plugin install claude-mem-cowork@thedotmack
```
Then say "set up claude-mem".

Landing page: https://cmem.ai/cowork

### Also in this release
- Memory Prize scorecard and slides (hackathon 05)
- Overflow spool re-spools the remainder instead of dropping oldest events
- Marketplace version alignment

## [13.15.3] - 2026-08-20

## What's Changed

### OpenRouter attribution overhaul
- Renamed the OpenRouter app entry to **Claude-Mem** (display title only — the ranking identity is the referer URL, which is unchanged, so the accumulated leaderboard history stays intact)
- Centralized all attribution headers into a shared module (`src/shared/openrouter-attribution.ts`) so the worker and server providers can never drift apart and split the app entry
- Migrated from the legacy `X-Title` header to the canonical `X-OpenRouter-Title`
- Claimed marketplace categories via `X-OpenRouter-Categories: cli-agent,creative-writing`
- Env overrides (`CLAUDE_MEM_OPENROUTER_SITE_URL` / `CLAUDE_MEM_OPENROUTER_APP_NAME`) still work for forks and self-hosted gateways

### Fixes
- wowerpoint skill: corrected the share URL format (dropped the `/d/` path segment)

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v13.15.2...v13.15.3

## [13.15.2] - 2026-08-16

## Observer errors now tell you what happened and what to do

When the memory observer stops working — most commonly a CMEM Pro allowance that's been used up — claude-mem now says so in plain words, once, with the one thing to do about it. No more silent `OpenRouter upstream error (status 502)` retry loops.

### Fixes
- **Worker carries the gateway's error envelope** (#3601): the OpenRouter classifier now understands the cmem.ai gateway's `{code, message, action, url, request_id}` errors and, for plain OpenRouter, keeps the upstream body (e.g. `Key limit exceeded … Manage it using <url>`) instead of discarding it. 402 and "key limit exceeded" bodies are classified as quota exhausted and are **not retried**.
- **One log line per failure**: `Observer failed {kind, code, requestId} <message — action url (req id)>` replaces the five-line fan-out.
- **Session-start warning says the right thing** (#3601, #3612): the observer-health warning now shows the message, a `What to do:` line, the link, and the request id — and no longer tells Pro users to edit `~/.claude-mem/settings.json`. It also appears for projects that have no memories yet (previously the welcome hint hid it).
- **Observer-health alerting** (#3538): claude-mem alerts you at session start when observations stop flowing.

### Pro trial
- **7-day Pro trial surfaced everywhere the viewer URL is shown** (#3613): session-start banner, per-message banner, first-session welcome hint, installer "Next Steps", viewer header, and cursor-hooks docs — one source of truth (`src/shared/pro-promo.ts`) with per-surface `?from=` attribution links to https://cmem.ai/pro.

Pairs with the cmem.ai gateway change (claude-mem-pro #106): honest status codes (402/401/429/503, never 502), a 6-code error taxonomy, and an `x-request-id` on every error.

_Note: v13.15.1 was tagged but never released or published; 13.15.2 supersedes it._

## [13.15.0] - 2026-08-10

The npx installer can now start a free week of CMEM Pro end to end:

- **Trial funnel in `npx claude-mem install`** — pitch → email entry → magic-link → Stripe checkout, with the installer polling the pairing API and finishing setup automatically once the trial starts (#3524)
- **Device-code approval** — the terminal shows a short code (XXXX-XXXX) that you confirm in the browser before credentials are delivered, closing a pairing-secret disclosure vector (#3524)
- **Live model pricing** — the installer now fetches model pricing from the API instead of shipping hardcoded numbers (#3515)

Requires the cmem.ai backend released today (trial routes + `cli_pairings` device-authorization grant).

## [13.14.0] - 2026-08-08

## CMEM Pro is now the first option in the installer

`npx claude-mem` now leads its provider prompt with **CMEM Pro**, and every option shows what it actually costs per 1,000 observations — so the choice is made on price rather than brand recognition.

```
◆  Which memory provider do you want to use?
│  ● CMEM Pro — observer model, off your plan  ($0/1k observations · $30/mo, cloud sync included)  Recommended
│  ○ OpenRouter / any OpenAI-compatible key    (~$2.73/1k observations, billed to you)
│  ○ Gemini API key                            (~$3.39/1k observations, billed to you)
│  ○ Use your Anthropic plan                   (~$8.91/1k observations, billed to your Claude plan)
```

Anthropic moves last: it is the most expensive per observation and it bills your own Claude plan.

### Picking CMEM Pro

Opens `cmem.ai/pro?from=installer`, waits for the `cm_pro_…` key the signup flow hands back, writes it to settings, and points you at the browser to finish cloud sync. The key is pasted by hand — no polling, no device-code handshake.

### No new provider code

`OpenRouterProvider` is already a generic OpenAI-compatible client whose base URL and model both come from settings, so CMEM Pro is four settings writes:

```json
{
  "CLAUDE_MEM_PROVIDER": "openrouter",
  "CLAUDE_MEM_OPENROUTER_BASE_URL": "https://cmem.ai/api/inference/v1",
  "CLAUDE_MEM_OPENROUTER_MODEL": "cmem-observer",
  "CLAUDE_MEM_OPENROUTER_API_KEY": "cm_pro_<hex>"
}
```

`'cmem'` is a prompt-only sentinel and never reaches `settings.json` — the worker still only understands `claude | gemini | openrouter`.

### Cost figures

New `src/npx-cli/cmem-pro-costs.ts` derives every label from one constant (`ratePerM × TOKENS_PER_OBSERVATION / 1000`), so re-pricing is a one-line edit. CMEM Pro deliberately carries no computed $/1k — it is a flat subscription that does not bill your tokens.

`CMEM_PRO_ORIGIN` overrides the origin so the whole funnel can be walked against a dev server.

### Notes

- `openBrowser()` is best-effort; the URL is printed first, so headless boxes just get a copy-pasteable link.
- Existing installs are unaffected — this changes the prompt, not any persisted provider.

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v13.13.1...v13.14.0

## [13.13.1] - 2026-08-03

## What’s new

- Adds an interactive `/mode-creator` workflow that turns a user’s domain and note-taking needs into a custom claude-mem mode.
- Guides capture-type and tag design, including specialized suggestions when standard code mode is a useful baseline.
- Installs custom modes in durable user storage and reports the active mode in startup context.
- Adds optional tag-triggered Telegram notifications with guided bot configuration and verification.
- Includes mode-authoring and Telegram references, secure helper scripts, documentation, distribution coverage, and runtime tests.

## Compatibility

This patch release has no intended breaking changes.

## [13.13.0] - 2026-08-02

## Sensitive observation type

Adds a ninth observation type to the code mode: **`sensitive`** — information that isn't quite private, but that you wouldn't want leaking into further content development in the wrong context. Internal URLs, unreleased plans, personal details, business metrics, client or partner names.

These fire a **Telegram notification** by default, the same way `security_alert` does.

### Configuring

Notifications are controlled by `CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES` in `~/.claude-mem/settings.json`. The default is now `security_alert,sensitive`. Set the key to any comma-separated list of types, or to an empty string to turn notifications off entirely.

Existing installs are migrated automatically: if your trigger list is still the old default of exactly `security_alert`, it is rewritten to include `sensitive`. A customized list is left untouched. Without this migration the new type would never have notified on any existing install, because a fresh `settings.json` is seeded with every default and persisted values win on load.

If you had deliberately set your trigger list to exactly `security_alert` and want it to stay that way, set it to something explicitly different after upgrading — the migration cannot distinguish that case from the seeded default.

### Also in this release

- **Observer prompt fix.** The `type_guidance` prompt still described "6 options" and never listed `security_alert` or `security_note` from #2084. That string is the only type prose the observer model sees — the per-type `description` fields are never injected into any prompt — so those types have been under-emitted since April. It now enumerates all nine.
- Corpus filters, the OpenClaw detailed feed, and the weekly-digests legend all recognize the new type.
- BMP-safe fallback for the new emoji, so injected context can't contribute a surrogate pair (the #2787 failure class).
- Built plugin artifacts are regenerated, picking up the chroma concurrent-write fix from #3462 that had not yet been built into the shipped bundles.

**Full changelog**: https://github.com/thedotmack/claude-mem/compare/v13.12.4...v13.13.0

## [13.12.4] - 2026-07-23

Four root-cause fixes from the post-v13.12.2 issue batch.

## Fixes

### Shutdown teardown no longer skipped on a non-listening server handle (#3380)
`performGracefulShutdown` treated Node's `ERR_SERVER_NOT_RUNNING` from `server.close()` as fatal in step 1, which skipped session drain, MCP close, Chroma stop, DB close, and supervisor stop — the Windows port-hold symptom. An already-closed server now counts as closed (explicit code check, everything else still rejects), and `Server.listen()` assigns the handle only once actually listening, so a failed bind can no longer leave a stale non-listening handle for shutdown to trip on. (#3387)

### Concept tags participate in context injection again (#3379)
The observer prompt's own guidance format taught the model to emit `keyword: description` concept tags, which the exact-match injection SQL silently excluded — observations tagged that way never surfaced. Concepts are now truncated at the first colon at the parse boundary, the producer prompts in all four modes require bare keywords, and migration v49 backfills stored rows — requeueing corrected native rows for cloud re-push (sync_rev bump + synced_at reset, mirroring the prompt-repair convention) and guarded by `json_valid` so a malformed row cannot abort boot. The injection query itself is unchanged. (#3389)

### Background init no longer aborts on orphaned rows; adoption race and logging fixed (#3378)
The v7/v9 table-rebuild migrations copy child tables with foreign keys enforced, so historical orphaned observations/summaries (no `sdk_sessions` parent) threw `FOREIGN KEY constraint failed` in the SessionStore constructor and the worker never reported ready. A pin-down test proved the site red→green; the fix repairs stub parents in-place before both rebuild copies — orphaned rows are user data and are never deleted. Also: adoption errors now log as real text instead of `[object Object]`, and the worktree-adoption kick moved after DB init so its write connection no longer races boot migrations (`database is locked`). Complements the stale-worker recycle fix shipped in 13.12.3. (#3390)

### Maintainer directives no longer ship to end users (#3381)
Root CLAUDE.md's `Local Status Notes` and `Daily Maintenance` sections — including an autonomous upgrade-and-commit directive — shipped verbatim to every marketplace git-clone install and were obeyed by end-user Claude instances (the #2537 `.npmignore` guard only covers the npm tarball, see #3359). Those sections now live in gitignored `CLAUDE.local.md`; tracked CLAUDE.md keeps only contributor content, and the maintainer sync copies the slim file over any stale marketplace copy. (#3391)

## Verification
Full suite 2539 pass / 0 fail, tsc clean, anti-pattern sweep over the round's diff clean, worker restart cycle at 13.12.4 shows none of the fixed failure signatures.

## [13.12.3] - 2026-07-23

## Hotfix: self-perpetuating stale-worker recycle loop (#3378)

**The bug.** On a version mismatch, hooks asked the running (stale) worker to restart itself — and the dying worker spawned its successor using its *own install's* code and resolver. A ≤13.11.0 worker would respawn its own version, re-bind the worker port before the hook's correctly-resolved lazy-spawn could, and the mismatch recurred on every prompt, forever. One report measured **2,424 recycles in a single day**, with every `UserPromptSubmit` ending in a ~40s hook timeout. Because the buggy handoff ran inside the *old* install's process, fixing the new version's resolver alone could never break the loop.

**The fix.** Hooks no longer delegate the recycle to the corpse. On version mismatch the hook now:

1. reads the owner-verified worker PID file,
2. `SIGKILL`s the stale worker — the only teardown guaranteed to execute zero stale-version code,
3. waits for the port to actually close, and
4. spawns the resolved installed version itself, via the existing lazy-spawn path and the single version oracle.

The dying-worker successor handoff now serves only CLI-initiated `claude-mem restart`, where the running install *is* the resolved install.

**If you're currently stuck in the loop:** just update. The first hook that runs after this version installs will kill the resident stale worker and take over — no manual cleanup needed.

**Not addressed in this release** (still open): the `FOREIGN KEY constraint failed` background-init error also reported in #3378, and the Windows stale-socket port hold in #3380.

## [13.12.2] - 2026-07-23

**54 community bug-fix PRs merged in one pass.** Every open PR in the repo (157 total) was evaluated against a strict rubric — now codified in [`docs/merge-rubric.md`](https://github.com/thedotmack/claude-mem/blob/main/docs/merge-rubric.md): root-cause corrections only, with no guards, circuit breakers, fallbacks, retries, fail-open modes, self-healing machinery, truncation, or bolt-on second systems.

### Windows
- Zombie-held worker ports now detected correctly, ending infinite startup-failure loops (#3356)
- Console-flash sweep: `windowsHide` on every remaining live spawn path — git, npm, IDE detection, Codex installer, worker wrapper, taskkill, MCP launcher (#3335, #3320, #3319, #3305, #2921)
- `bun.exe` resolved to its absolute path and spawned directly, skipping `cmd.exe` (which silently drops >8191-char PATH) (#3235, #3247)
- Worker ESM main detection via `pathToFileURL` (#3318); UTF-8 BOM tolerated in settings JSON read (#3307)
- `Start-Process` argument quoting survives spaced profile paths (#3293); `codex.cmd` shim quoting fixed (#3220)
- PowerShell call operator (`&`) added to Cursor/Windsurf hook commands (#2507)
- Missing Windows credential treated as absent instead of a spurious read failure (#3265); tests run on Windows via `fileURLToPath` (#3312)

### Search & data integrity
- Semantic search preserves Chroma relevance ranking instead of silently reordering by recency (#3325)
- `type=<custom>` and non-category `type` filters no longer return empty results (#3281); `date_from`/`date_to` honored in worker searches (#3201)
- Merged-project records hydrate correctly on semantic-search ID lookups and worktree adoption patches Chroma by typed doc targets (#3342)
- `getUserPromptsByIds` applies `limit` after relevance reordering (#3347)
- Chroma watermark gaps persist across bootstrap and live sync — no more permanently stranded rows (#3364); duplicate IDs reconciled in place, stopping unbounded index growth (#3268)
- Custom observation types preserved instead of being misclassified as `bugfix` (#3185); `files_modified` is now evidence-gated from actual write/edit tool events (#3180)
- Tool payloads no longer double-encoded in observation prompts (#3150)
- Context generation opens SQLite strictly read-only under concurrent sessions (#3233)
- MCP `tools/list` advertises only tools that work in the active runtime (#3065); `search` routes to the Postgres-backed `/v1/search` in server runtime when it can serve the query faithfully (#3082)

### Worker & providers
- `CLAUDE_MEM_MAX_CONCURRENT_AGENTS` actually enforced via atomic slot reservations (#3294)
- Observations attributed to the current prompt's project after repo/worktree switches (#3237); claimed batches preserved on auth-failure prose instead of being deleted (#3236)
- Worker startup waits through cold and concurrent readiness windows (#3238)
- Observer thinking disabled so thinking-only skips can't trigger harness re-prompts (#3256); observer SDK sessions no longer pollute the user's project transcript tree (#2942)
- `CLAUDE_MEM_TIER_SUMMARY_MODEL` honored on OpenAI-compatible providers (#3257)
- Stale default model ids updated: Sonnet/Opus (#3187) and retired Gemini models (#3283)
- `__IMPORTANT` MCP tool renamed `important_workflow` so strict clients can load the server (#3295); tsconfig `moduleResolution` moved to `bundler` for TS 6 (#3296)

### Hooks, context & installers
- `CLAUDE_MEM_EXCLUDED_PROJECTS` honored on session-start injection (#3358); subagents without MCP tools skip file-context injection (#3341)
- `~` expanded in `CLAUDE_MEM_DATA_DIR` (#3350) and `CLAUDE_CODE_PATH` (#3275); Homebrew `uvx` path shared with the worker preflight (#3276)
- SessionStart no longer dumps raw JSON at the top of every session (#3282); Codex no longer receives a duplicate context payload (#3241) and transcripts continue after archival (#3223)
- Worktree compound keys preserved from subdirectories (#3304)
- Azure AI Foundry auth env preserved through the SDK sanitizer (#3314); invalid corpus names return 400 instead of 500 (#3251)
- Codex plugin cache actually installs during setup — best-effort wrapper deleted, fail-fast (#3066)
- `mergeSettings` and server bootstrap no longer destroy top-level settings keys (#2928, #2929)
- version-bump skill frontmatter name matches its directory (#3313)

### Docs
- New [`docs/merge-rubric.md`](https://github.com/thedotmack/claude-mem/blob/main/docs/merge-rubric.md) — the acceptance bar for bug-fix PRs, distilled from this sweep.

Thanks to everyone who contributed fixes: @rodboev, @stantheman0128, @huiihao, @jamincollins, @quinnmacro, @justindeisler, @davertor, @BBD-Resources, @povesma, @laihenyi, @LPdsgn, @KJJisBetter, @Steaeavean, @XX888QM, @rapidtackgithub, @SamuelZ12, @DNA, @girish-kanjiyani7, @E0993599799, @eslonaguiar, @desmond-rai, @Reese-max, @Wasabi-221, @mic2112, @yaw-sh, @derrickchwong, @SaadSharif4, @katsugtgz, @manoi-bms, @percy-raskova, @ShiroKSH, @eralpozcan, @anupamme, @SejiL, @remten341, @danscMax, @jamesdsizemore, and the PostHog bot fleet.

## [13.12.1] - 2026-07-23

## Critical fix: worker restart storm

Fixes an infinite worker restart loop triggered by plugin upgrades. The worker-script resolver ranked plugin cache directories by **mtime**, so when Claude Code stamped a superseded version dir with `.orphaned_at` (bumping its mtime), every restart respawned the **old** version while hooks on the new version kept demanding a restart — spawning hundreds of processes until the host machine exhausted its process table.

All four resolvers (worker successor, MCP launcher, Codex Windows launcher, POSIX hook prelude) now rank cache dirs by **version** — never mtime — skip orphan-stamped dirs, and share one deterministic version oracle with the staleness detector (`checkVersionMatch`), making the restart loop structurally impossible.

**Recommended upgrade for all users.** Note: the vulnerable resolver is the one running *during* an upgrade, so machines are protected from the next upgrade onward.

Details: #3371

## [13.12.0] - 2026-07-22

## Two-Lane Cloud Sync (cmem.ai Pro)

This release ships the complete two-lane sync architecture between your local claude-mem database and the cmem.ai sync hub (PR #3333):

- **Per-user Durable Object sync hub** — a Cloudflare Worker (`workers/sync-hub`) serving isolated HTTP push/pull lanes per user (Phase 1)
- **Client apply path + schema migration v41** — deterministic application of remote changes into the local SQLite store (Phase 2)
- **Hub push/pull transport + mutation outbox** — local mutations queue durably and survive offline periods and retries (Phase 3)
- **Advisory WebSocket speed layer** — near-real-time sync nudges; correctness never depends on the socket staying up (Phase 4)
- **Guardrails + monitoring** — kill switch, watchdog, canary, and a full sync-matrix E2E suite (Phase 5)
- **Canonical v2 projection pipeline** and SyncHub-only client cutover
- Hardened verifier authentication on the sync hub

**Cloud sync is off by default.** `CLAUDE_MEM_CLOUD_SYNC_HUB_URL` defaults to empty. Configure a hub URL to send memory records through [cloud sync](https://docs.claude-mem.ai/cloud-sync). [Usage telemetry](https://docs.claude-mem.ai/telemetry) is separate and defaults on.

### Fixes

- Restored process-global `mock.module` cleanup that broke CI under Linux readdir ordering

## [13.11.0] - 2026-07-13

## Worker-native cloud sync (PR #3182)

The standalone `cloud-sync.mjs` daemon is retired. The worker now syncs memories itself — every local write nudges a background flusher that drains unsynced rows to cmem.ai, with no separate process to install or babysit.

**New:**
- `CloudSync` flusher: write-site nudges, 1.5s debounce coalescing write bursts, single-flight flush, 200-row/2MB pages, 30s request timeout, capped exponential backoff on failure
- `GET /api/sync/status` — pending counts per kind, last flush time, last error
- `/cloud-sync` skill — status checks, first-run credential migration from the legacy `.cloud-sync.env`, daemon retirement, and worker restart runbook

**Fixed:**
- Prompts now join through `sdk_sessions` to push their real `memory_session_id`/`project` instead of an unresolvable fallback — cloud-side prompt-to-session views (Summary ⇄ Prompt toggle, Replay) can now actually find their prompt
- Schema v40 self-repair: on upgrade, every previously-synced prompt (including ones uploaded by the legacy daemon) is re-queued and re-pushed through the fixed mapper; a backfill lane header suppresses realtime broadcast storms during that re-push
- Closed a race where a session's memory id registering while its prompt's upload was still in flight could leave that prompt permanently mis-keyed in the cloud — the stamp is now guarded per row and re-pushes with the corrected mapping instead

**Migration:** fully automatic and backward compatible. Existing standalone cloud-sync users are migrated on first `/cloud-sync` run after upgrading; installs with no cloud sync configured are unaffected.

## [13.10.3-community-edge.0] - 2026-07-09

Community edge release for integrated batches 4-9. See PR #3172
    and plans/2026-07-07-community-edge-batches-4-9-integration.md.

## [13.10.2] - 2026-07-05

Patch release focused on cross-platform stability and worker/runtime correctness.

## Fixes
- **Worker host**: clients now honor `CLAUDE_MEM_WORKER_HOST` (the address the server actually binds), with IPv6 literals bracketed correctly in health checks and display URLs.
- **Worker identity**: cache/marketplace/MCP/CLI/restart launches converge on one worker bundle (stops version-skew from two builds on one port).
- **Windows**: centralized spawn shims remove the `shell:true` footgun; codex hooks emit a Windows-executable command instead of a POSIX-only one.
- **Install**: `repair` now restores the marketplace runtime root (not just the cache); ships the `plugin/sqlite` runtime modules that were causing `MODULE_NOT_FOUND` on clean installs.
- **SQLite/settings**: atomic settings writes, `busy_timeout` to avoid `SQLITE_BUSY` under concurrent worker/hook access, a migration column re-check, and removal of an index create that could crash boot on legacy duplicate rows.
- **Supervisor**: preserves `HTTPS_PROXY` and Bedrock/Vertex skip-auth env for the SDK subprocess.
- **Worktree**: relative `gitdir:` pointers resolved correctly.

## Docs
- New Release Branches guide (main / core-dev / community-edge) with instructions for running the non-stable lines locally.

Deliberately excluded: client-side observer truncation (kept out per #3096) and project-identity re-keying (kept the #2663 repo-root key).

## [13.10.1] - 2026-07-04

## Fixes

- **Codex SessionStart hook no longer fails at startup.** When a hook errored before its handler ran (missing `session_id`, invalid `cwd`, or a missing transcript path), claude-mem fell back to a bare `{"continue":true}` regardless of which hook fired. Codex's strict `SessionStart` validator rejects that shape as "invalid session start JSON output," breaking context injection at Codex startup. The fallback now emits a valid `hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "" }` for the `context` hook, matching what Codex expects.
- Fixed a related gap where the Codex adapter silently dropped an explicit empty-string `additionalContext` from its output instead of preserving it, which could leave the SessionStart payload incomplete.

Closes #2947, #2972. Supersedes #2953 and #2948.

## [13.10.0] - 2026-07-04

## Antigravity CLI support, Gemini CLI removed

Google deprecated Gemini CLI's free/individual tier (cutoff June 18, 2026) in favor of **Antigravity CLI**, the official successor announced May 19, 2026. This release migrates claude-mem accordingly.

### Removed
- Gemini CLI host integration (adapter, installer, IDE-detection entry, hooks, dedicated docs/tests). The separate, still-supported Gemini LLM/observation provider (`CLAUDE_MEM_GEMINI_API_KEY`, `GeminiProvider`) is unaffected.

### Added
- Full Antigravity CLI (`agy`) support at feature parity: hooks (7-event map sharing Gemini CLI's proven `~/.gemini/settings.json`), dual MCP server registration, and `GEMINI.md`/rules-file context injection.
- `npx claude-mem antigravity-cli install|status|uninstall` subcommand support.

Verified end-to-end against a real live Antigravity CLI install, including hook firing, MCP tool registration, and context injection.

## [13.9.3] - 2026-07-03

## Changes

- fix: eliminate all 331 error-handling anti-patterns detected by scanner (#3119)
- chore: repo-wide over-engineering cleanup — ponytail audit wave 1 & 2 (#3120)
  - Removed dead code, unused dependencies, and unused cmem-sdk client surface

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v13.9.2...v13.9.3

## [13.9.2] - 2026-07-01

## Bug Fix

**Removed client-side context truncation from the provider layer.**

The `OpenAICompatibleProvider` applied a sliding-window truncation to conversation history — a hardcoded 20-message cap and a 100k-token "safety" limit layered on top of the model's own context window. In practice it fired on message count alone, dropping conversation messages at ~12k tokens (nowhere near the token limit) and silently corrupting history, mislabeled as "runaway cost" prevention. This broke setups whose real model context window bore no relation to those hardcoded assumptions.

The full conversation history is now sent to the provider, which owns its own context window.

### Removed
- `OpenAICompatibleProvider.truncateHistory()` and the `requireNonEmptyToTruncate` flag
- `truncateHistoryForOpenRouter` / `truncateHistoryForGemini` wrappers and their message/token constants
- `CLAUDE_MEM_{GEMINI,OPENROUTER}_MAX_CONTEXT_MESSAGES` / `_MAX_TOKENS` settings, defaults, and validation
- Related tests, docs, and installer references

Merged in #3096. Verified: `tsc` clean, 2248 tests passing, build-and-sync clean.

## [13.9.1] - 2026-06-29

## What's Changed

Patch release shipping the platform-source recovery work merged in #3088, plus dependency and Codex hardening.

### Fixes
- **codex:** load startup context through MCP, with HTTP fallback to the worker
- **codex:** avoid shell spawning the Codex installer
- **recovery:** scope memories by platform source
- **observer:** drop invalid prose and pause on quota
- **chroma:** prewarm uvx and harden shutdown
- **deps:** surface dependency-health preflight and degrade gracefully when CLI deps are missing
- **telemetry:** replace Bun UUIDv5 dependency

### Tests
- Stabilize session init after the server rename
- Restore Chroma MCP mock to prevent cross-suite leakage

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v13.9.0...v13.9.1

## [13.9.0] - 2026-06-29

## Highlights

### 🚀 New: \`claude-mem/sdk\` (cmem-sdk)
A fully in-process capture → compress → semantic-search pipeline with **no HTTP worker and no Redis**. Import \`createCmemClient\` from \`claude-mem/sdk\`, point it at Postgres + a running \`uvx chroma-mcp\` + an LLM provider, and call \`capture\`/\`generate\`/\`search\`/\`context\`/session methods directly.

- New reference docs: **CMEM-SDK Reference** under *SDK & Embedding*.
- Bundle keeps \`pg\`, \`zod\`, \`@modelcontextprotocol/sdk\`, and \`@anthropic-ai/sdk\` external so consumers resolve them against the installed package.

### ♻️ Server runtime rename
\`server-beta\` → \`server\` across the runtime, with intentional back-compat aliases for existing settings files. Removed inert \`ProviderRegistry\`/\`EventBroadcaster\` boundaries and consolidated the queue resolver.

### 🐛 Fixes
- \`generate()\`: a provider crash or parse error no longer leaves a job stuck in \`processing\`; it is transitioned to terminal \`failed\` with \`last_error\` recorded before re-throwing.
- \`search()\`: empty-query path now reports \`chroma: false\` (filter-only, not degraded) instead of falsely claiming a Chroma result.
- CI: the docker e2e job now calls the renamed \`e2e:server:docker\` script.
- Docs: corrected \`sdk.mdx\`'s stale parse-error behavior note.

**Full PR:** #3077

## [13.8.0] - 2026-06-21

## Telemetry: observation volume on per-session rollups

Carries generation-side observation volume and type mix on the `observer_turn_rollup` event so cache-value KPIs survive the migration off the legacy per-occurrence `session_compressed` / `context_injected` streams.

### What's new
- **`observer_turn_rollup`** now sums `observations_created` and the `obs_type_*` family (bugfix / discovery / decision / refactor / other) across every compression turn in a session. Paired with `total_cost_usd`, this makes **cost-per-observation** and **observation-type-by-model** derivable from the rollup alone.
- **`context_injected_rollup`** carries `total_observations_injected` and `total_tokens_saved_vs_naive` — context-cache value (observations served × cost/obs) is now derivable from the rollup.
- `scrub.ts` whitelist extended for the new aggregate keys; all values are counts/sums only — never names, prompt text, or raw strings.
- Public `telemetry.mdx` docs updated to document the new rollup fields.

### Merge notes
- Merged latest `main` (Ponytail audit, v13.7.1), which removed fabrication tracking; the now-stale `fabrication_count` / `fabricated_count` references were dropped from code and docs accordingly.

Full changes: https://github.com/thedotmack/claude-mem/pull/3017

## [13.7.1] - 2026-06-21

Cleanup + reliability release. No new user-facing features.

## Fixed
- **Node version floor corrected.** `engines.node` now requires `>=20.12.0` to match the stdlib `util.parseEnv` adopted during the audit. It previously advertised `>=20.0.0`, where `util.parseEnv` is `undefined` — causing silent credential-load failures (and a hard throw in `saveClaudeMemEnv`) on Node 20.0–20.11. Fixed in both the npm package and the generated plugin manifest. (#3021)

## Changed (internal)
- **Ponytail audit — −10.4k lines** of dead/redundant code removed across 8 slices (worker HTTP routes, agents, session/rate-limit, search pipeline, providers, storage/shared).
- **Provider refactor.** New `OpenAICompatibleProvider` base class unifies the Gemini and OpenRouter session lifecycle; per-provider behavior preserved via abstract flags (`requireNonEmptyToTruncate`, `forwardEmptyMessageResponse`).
- **Infra deduplication.** Consolidated `parseRetryAfterMs` (3→1), `waitForExit` (2→1), request-auth helpers (2→1), and `resolveQueue` (2→1); a `CREDENTIAL_KEYS` loop replaces three duplicated copy blocks.
- **Worker-restart hardening** via a single-spawn gate.
- **Deterministic dependency closure** for the bundled plugin runtime.

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v13.7.0...v13.7.1

## [13.7.0] - 2026-06-20

## PostHog telemetry overhaul

A ground-up rebuild of claude-mem's telemetry — per-session rollups, unified instrumentation, and real (redacted) error tracking. Grounded in live PostHog data: the raw-event volume was confirmed to be **legacy-fleet decay** (raw `session_compressed` fell ~75% in two days as installs updated), so this is the proper rebuild, not a hotfix.

### What's new
- **Per-session rollups** — `observer_turn_rollup` is now emitted **once per session at session end** (`rollup_reason` = session_end | worker_shutdown | safety_flush, plus `window_seq`) instead of per 5-minute wall-clock window. Memory-bounded with a safety sweep; drains correctly on worker shutdown.
- **Unified instrumentation** — a single `instrument()` path fans out to the local logger (full fidelity) and telemetry (scrubbed/rolled-up). The logger stays telemetry-free.
- **Redacted error tracking** — real error messages + trimmed stacks now reach PostHog as `$exception` events, consent-gated, profile-less, and fingerprint rate-limited. An allow-then-redact scrubber strips home dirs, absolute paths, DB connection-string credentials, URL userinfo, emails, API tokens (sk-/phc-/ghp-/AWS AKIA/JWT), hex, and IPv4; messages cap at 500 chars, stacks at ~2KB. Autocapture is fully redacted (on-disk source context is stripped, never sent).
- **New kill-switch** — `CLAUDE_MEM_TELEMETRY_ERRORS=0` disables error capture independently of analytics.
- **Docs** — `telemetry.mdx` rewritten to document the new model, the error-tracking opt-in + one-way-door note, and the opt-out switches.

### Privacy
This release begins collecting redacted error messages/stacks (a deliberate, consent-gated shift from whitelist-only telemetry). Raw paths, prompts, project names, source code, and model output are still never collected. Opt out of all telemetry with `CLAUDE_MEM_TELEMETRY=0` / `DO_NOT_TRACK=1`, or errors-only with `CLAUDE_MEM_TELEMETRY_ERRORS=0`.

## [13.6.2] - 2026-06-17

## What's Changed

### Telemetry cost reduction (#2977)
- **TelemetryBuffer rollup windows** — high-volume `session_compressed` and `context_injected` events are now aggregated into 5-minute rollup windows (`observer_turn_rollup`, `context_injected_rollup`) before forwarding to PostHog, replacing ~45M individual events/month with ~20K rollup records. Cuts the projected PostHog bill from ~$7,700/mo to ~$10/mo without losing aggregate shape (counts, sums, averages, top model, per-outcome buckets).
- **Outcome visibility in `context_injected_rollup`** — added `outcomes_ok` / `outcomes_error` buckets so a window of 100% failed injections is distinguishable from one of zero-token successes.

### CI
- **Windows build pinned to `windows-2022`** — the `windows-latest` image moved to `windows-2025` (Visual Studio 18), which the bundled `node-gyp@11.5.0` can't detect, breaking native `tree-sitter` rebuilds. Pinned to `windows-2022` (VS2022) until node-gyp gains VS18 support.

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v13.6.1...v13.6.2

## [13.6.1] - 2026-06-15

Patch release.

- feat(telemetry): backfill historical token-savings economics (#2934) — backfills inferred generation-cost economics into anonymized daily telemetry rollups, with scrub coverage and tests.

Full changelog: https://github.com/thedotmack/claude-mem/blob/main/CHANGELOG.md

## [13.6.0] - 2026-06-13

## 📊 Historical Telemetry Backfill

claude-mem's growth metrics now extend back before telemetry existed. On the first worker start after this upgrade, each install performs a **one-time backfill** of anonymized daily activity rollups into PostHog via historical-migration ingestion — so installs-over-time, reconstructed WAU/MAU, and cohort retention reflect real usage history instead of starting at the telemetry ship date.

### What gets sent
**Anonymous counts only — never titles, prompts, file contents, or project names:**
- One profile-less `historical_activity` event per active day: observation/session/summary/prompt counts, observation-type breakdown, session outcomes, platform buckets, subagent counts, and compression discovery-token totals — all tagged `backfilled: true`
- One `install_inferred` event carrying the install's first active date, drawn from trustworthy session timestamps

### Privacy & safety
- Honors the exact same consent gates as live telemetry: `DO_NOT_TRACK`, `CLAUDE_MEM_TELEMETRY=0`, and `telemetry.json` opt-out. Opting out before your first post-upgrade worker start prevents the backfill entirely; a later opt-in still backfills.
- Runs **once per install**, latched by a completion marker written only after confirmed delivery — failed sends retry on the next worker start, and deterministic event uuids make retries duplicate-safe.
- `CLAUDE_MEM_TELEMETRY_DEBUG=1` dry-runs the full payload to stderr without sending anything.
- Legacy epoch normalization and corrupt-row guards keep bad timestamps out of the historical record; partial days are never shipped.

Full disclosure documented at [docs.claude-mem.ai/telemetry](https://docs.claude-mem.ai/telemetry).

**PR**: #2912

## [13.5.7] - 2026-06-13

## What's Fixed

### Stale Claude CLI can no longer silently kill every observation (#2911)

If an abandoned npm-global `claude` binary sat earlier in PATH than your current install, every Observer spawn died instantly at flag parsing — worker healthy, zero observations, nothing in the logs. The resolver now:

- **Probes every candidate for capability**, not just existence: each CLI is tested with `--permission-mode dontAsk --version`, the exact flags claude-mem passes on every agent spawn. Binaries that reject them (older than the 2.1.x line) are skipped up front with a clear warning.
- **Prefers the newest capable version** — PATH order only breaks ties, so a stale binary can't shadow a current one.
- **Fails loud, never silent**: an explicit `CLAUDE_CODE_PATH` that's too old throws with the version and the remedy; if every CLI found is too old, the error names each path and version.
- **Self-heals on CLI updates**: successful resolutions are cached 15 minutes, failures are never cached — updating your CLI is picked up on the next observation without a worker restart.
- **Keeps a 2KB stderr tail** from SDK children, included in exit warnings (and read on `close`, so it's never truncated) — a CLI dying at flag parsing now says why at default log level.

### Build

- Bundle-size budgets are now advisory warnings instead of hard build failures.

## [13.5.6] - 2026-06-11

## Worker restart: single source of truth (#2894)

This release rearchitects worker lifecycle management to eliminate the restart races behind version-recycle ping-pong storms, EADDRINUSE failures, and "healthy worker reports as not running" lies.

### Highlights

- **Self-replacing worker** — on restart, the dying worker spawns its own successor the moment its port frees. Old and new workers never coexist, and nothing external races to spawn into the gap. Hooks wait for the successor and lazy-spawn only as a fallback, at most one recycle per hook event.
- **Restarts prove themselves** — `worker-service restart` now polls `/api/health` until the pid changes AND the version matches the new build, prints `Worker restart verified (pid, version)`, and exits 1 on failure instead of reporting success over a dead or stale worker. The daemon's generic start-failure path also exits 1 now.
- **One spawn gate** — a `wx`-flag lockfile (`spawn.lock`, 60s mtime staleness, owner-checked release) serializes every external spawn path: hook lazy-spawn, MCP server, and the CLI restart fallback. Lock losers wait for the winner's worker instead of colliding. The two divergent Bun resolvers are unified (closing the kill-then-can't-respawn path), and the MCP server now prefers the marketplace worker script over stale plugin-cache copies.
- **PID file demoted to diagnostics** — liveness truth is the port + `/api/health`. Every PID-file deletion is owner-guarded, so a dying worker can never clobber its successor's file; `status` reports pid/version/uptime/workerPath from health alone and survives PID-file deletion.
- **First-run fix** — settings bootstrap notices now go to stderr, never stdout: the very first hook invocation on a fresh install no longer emits corrupted JSON to the hook framework.
- **Build chain hardened** — the dev sync-script's installed-version cache mirror (which wrote new code into old version dirs, manufacturing permanent version disagreement) and its duplicate HTTP restart trigger are deleted; `build-and-sync` restarts through one verified CLI path.
- **Test hygiene** — the test suite can no longer touch the real `~/.claude-mem` (a preload tripwire isolates every run), ending sentinel-PID and corrupt-JSON pollution of production state.

### Validation

Triple-restart soak (3× consecutive verified restarts, zero duplicate/EADDRINUSE events), plus a live re-creation of the original stale-launcher bug under concurrent session crossfire: one recycle per stale instance, convergence in 16 seconds, zero ping-pong over an 8.5-minute watch. 2,247 tests pass.

## [13.5.5] - 2026-06-10

## Telemetry Reliability Signals (Plan 14)

claude-mem instrumented success well — failure was invisible. This release adds the five highest-value missing reliability signals (#2874). Everything is closed-enum/count-only, whitelisted in the scrubber, and disclosed in both the [public docs](https://docs.claude-mem.ai/telemetry) and `claude-mem telemetry`.

### Search retrieval quality (`search_performed`)
- `result_count`, `search_strategy` (`chroma|fts|filter_only`), `chroma_available`, `fallback_reason` (`none|chroma_connection|chroma_error|chroma_not_initialized`)
- Zero-result rate is now computable, and Chroma's silent degradation to FTS is visible.

### Compression trust (`session_compressed`)
- `fabrication_detected` / `fabricated_count` — commit-hash fabrication by the observer model, on every emit path
- Respawn-gated invalid-output events: `invalid_output_class` (`xml|idle|prose|poisoned`), `consecutive_invalid_outputs`, `respawn_triggered`
- `outcome: aborted` with `abort_reason` (`idle|shutdown|overflow|restart_guard|quota|poisoned|none`), emitted where all abort flows converge

### Worker lifecycle
- New `worker_stopped` event: `uptime_seconds`, `shutdown_reason` (`stop|restart|signal`)
- Crash detection via clean-shutdown sentinel: `worker_started` now reports `previous_shutdown` (`crash|clean|unknown`) and `previous_uptime_seconds`
- Memory health: integer `process_rss_mb` / `heap_used_mb` on lifecycle events and the heartbeat

### Hook failures
- New `hook_failed` event over the direct CLI transport (the worker being unreachable IS the failure being reported), threshold-gated on the fail-loud counter and awaited before process exit so events survive short-lived hook processes

### Fixes
- **CI**: the PostHog `disableGeoip` regression test was order-dependent and failed full-suite runs (CI on main had been red since v13.5.4). `posthog-node` is now mocked globally via a bun test preload — which also guarantees test runs can never construct a real PostHog client and flush fabricated events into production analytics.
- Windows-managed shutdown IPC now forwards the restart reason for `shutdown_reason` fidelity.

## [13.5.4] - 2026-06-10

## Fixed

- **Telemetry geolocation: closed the ~98.5% "unknown location" gap.** The posthog-node SDK assumes server deployments and stamps `$geoip_disable: true` on every event by default. claude-mem's worker runs on the user's own machine, so this needlessly suppressed PostHog's ingest-side GeoIP on all worker events (`worker_started`, `session_compressed`, `context_injected`, …). The client now passes `disableGeoip: false`, letting PostHog derive coarse location (country / region / city) at ingestion — from the request IP, which is then discarded. CLI events (`install_*`) were already unaffected.

## Privacy

- No change to the IP promise: raw IP addresses are still **never attached to events by the client and never stored** — the sender IP is used transiently at ingest for the coarse-location lookup, then discarded.
- The telemetry docs (https://docs.claude-mem.ai/telemetry) and the `npx claude-mem telemetry enable` consent screen now disclose the ingest-derived coarse location.

## Tests

- New regression test asserts the PostHog client is constructed with `disableGeoip: false` (telemetry suite now 58 tests, all passing).

## [13.5.3] - 2026-06-10

## Telemetry: real data edition

Every analytics number claude-mem reports about itself is now real, provider-reported data — plus a new daily install-state snapshot so we can see the actual state of the installed base.

### Fixed: the four session_compressed data-quality bugs

- **Claude token counts were placeholders.** The Agent SDK attaches an early-streaming usage snapshot to assistant messages (`output_tokens` of ~2–10, regardless of actual output). The `session_compressed` event is now fired from the SDK **result** message, which carries the finalized per-turn usage — verified empirically (placeholder said 8, result said 45). Compression ratios for Claude models drop from a nonsensical 6,000–38,000 to the true ~10–100 range.
- **`cost_usd` is now real and populated.** Claude: computed from the SDK's cumulative `total_cost_usd` delta between consecutive turns. OpenRouter: `usage.cost` + `cost_details.upstream_inference_cost` (covers BYOK), with usage accounting requested from openrouter.ai only. Gemini reports no cost, so the field stays honestly absent — never estimated.
- **Impossible compression ratios (< 1, or exactly 0.0) eliminated.** Custom OpenAI-compatible gateways that report suffix-only or one-sided token usage can no longer produce half-real events: usage is now both-sides-or-nothing, ratios require input > 0, and a new `endpoint_class` property (`openrouter` | `custom`) lets dashboards segment gateway-reported data.
- **`model` is never silently missing or wrong.** The model that actually served the request (`response.model`) is stamped instead of the raw configured string, array-typed model settings are normalized, error-path events now carry the model, and `unknown` is the floor everywhere — non-string values previously vanished in the telemetry scrubber.

### New: install-state snapshot

`worker_started` (start + daily heartbeat) now reports an aggregate snapshot of the local memory DB as person properties: observation/session/summary/project counts, DB file size, install age in days, observations in the last 7/30 days, and days since the last observation. Counts and day-deltas only — never project names, text, or any content. Makes retention, scale, and activity cohorts directly sliceable in analytics.

### Also fixed

- The `ide` person property on `worker_started` never populated — the lookup queried a legacy table and silently threw on every start since it shipped.
- Epoch math now normalizes legacy seconds-unit rows (a few hundred per install) that would have reported install ages of ~20,000 days.

All new properties are whitelisted in the scrubber, documented at https://docs.claude-mem.ai/telemetry, and shown in the `npx claude-mem telemetry` consent screen. Telemetry remains anonymous and opt-out (`npx claude-mem telemetry disable`).

## [13.5.2] - 2026-06-10

## What's New in 13.5.2

Platform and toolchain telemetry to diagnose the install → live-worker activation dropoff (anonymous, opt-out — see `npx claude-mem telemetry`):

- Every event now carries `os_version` (kernel release — distinguishes Windows 10 vs 11, macOS releases), `is_wsl`, and `node_version` alongside the existing `os`/`arch`/`runtime` fields.
- `install_completed` now reports `interactive` (TTY vs scripted), `install_method` (npm / bun / pnpm / yarn), and detected `bun_version`, `uv_version`, and `claude_code_version`.
- `install_failed` carries the same install context so aborted installs are sliceable by platform too.
- New fields are person properties as well, so activation funnels can be broken down by OS version, WSL, and install method.
- Scrub whitelist, consent screen, docs, and tests updated for every new property.

## [13.5.1] - 2026-06-10

## What's New in 13.5.1

Deep telemetry instrumentation (anonymous, opt-out — see `npx claude-mem telemetry`):

- **`context_injected`** now reports token economics and observation-type breakdowns via the new `generateContextWithStats()` context builder, so we can measure real context savings.
- **`session_compressed`** enriched with provider, model, real per-call token counts (Claude, Gemini, and OpenRouter at parity), latency, and observation-type breakdown.
- **Lifecycle events** now create person profiles with IDE, provider, and mode properties, unlocking retention/cohort analytics (DAU/WAU via daily worker heartbeat).
- `worker_started` capture moved after DB init so it reflects a genuinely live worker.
- Telemetry scrub whitelist expanded and tested for all new properties; consent screen and docs list every property collected.

## [13.5.0] - 2026-06-10

## Anonymous usage analytics (PostHog) — and the v13.5.0 release

claude-mem now ships anonymous, privacy-hardened usage analytics. This is the first release with any telemetry, and it follows the standard dev-tool model (Homebrew, Next.js, Astro): **on by default, one command to opt out, and incapable of carrying your content by construction.**

### What's collected

Eight events (`install_completed`, `install_failed`, `uninstall_completed`, `worker_started`, `session_compressed`, `context_injected`, `search_performed`, `error_occurred`), identified by a random install UUID generated locally. Every property passes a strict whitelist scrubber — only numbers, booleans, and values from closed sets we define (platform, version, IDE choice, durations, counts) can leave your machine.

**Never collected — enforced by whitelist, not blocklist:** prompts or conversation content, file paths, source code, project or repo names, search queries, error messages, IP addresses, hardware identifiers, env values, emails, or any PII.

The list above describes v13.5.0. Later releases added redacted error messages and stacks. See the [current telemetry disclosure](https://docs.claude-mem.ai/telemetry#error-tracking) for what is sent and how to turn it off.

### Opting out

Any one of these turns it off:

- `npx claude-mem telemetry disable`
- `DO_NOT_TRACK=1` (the universal standard — overrides everything)
- `CLAUDE_MEM_TELEMETRY=0`

`npx claude-mem telemetry status` shows the current state and which setting decided it. The installer asks once at the end of `npx claude-mem install`, and your answer is never re-asked.

Full documentation of every field and event: https://docs.claude-mem.ai/telemetry

### Also in this release

- Install flow: live progress for dependency steps and a consent prompt at the end of install
- `npx claude-mem telemetry [status|enable|disable]` CLI command
- Worker shutdown now flushes telemetry with a hard 3s bound — never delays stop

## [13.4.2] - 2026-06-09

## What's new

**Installer: \"work email\" opt-in** — the CMEM Online signup prompt in `npx claude-mem install` now asks for your *work* email (placeholder `you@company.com`). This surfaces which orgs are adopting claude-mem.

## [13.4.1] - 2026-06-08

## What's new

### 🟣 CMEM Online email opt-in during `npx claude-mem install`
An optional, interactive email opt-in now appears at the start of the installer. Press Enter to skip — it never blocks or fails the install.

- Collects an email + an optional "what are you working on / how can we help your team" note.
- POSTs to the live `https://cmem.ai/api/waitlist` endpoint (handles persistence, dedup, and the confirmation email server-side). Overridable via `CLAUDE_MEM_SIGNUP_URL`; tagged `source: npx-installer`.
- Skipped automatically when non-interactive, under CI, or with `CLAUDE_MEM_ONLINE_OPTIN=false`.
- Signup is persisted locally so returning users aren't re-prompted; a failed send is retried silently on the next install.
- No secrets ship in the npx package — the endpoint is unauthenticated and the Resend key stays server-side. The waitlist endpoint was extended to capture the optional note.

### 🔴 Fixes
- Remove a duplicate `ModeManager` import that was breaking the typecheck.
- Exempt the `transcript-watcher-entry` CLI process entry point from the console-logging guard.

## [13.4.0] - 2026-05-29

Clears a large defect backlog (plans 01–11 plus standalone fixes) and adds provider configurability. Test suite moved 46 → 0 failing and typecheck 24 → 0 errors over the branch.

### Features
- **Configurable OpenAI-compatible base URL** for the OpenRouter provider (`CLAUDE_MEM_OPENROUTER_BASE_URL`) — point claude-mem at DeepSeek, LM Studio, or any custom OpenAI-compatible endpoint.

### Fixes (highlights)
- **Spawn contract (plan-02):** canonical `${CLAUDE_PLUGIN_ROOT}` resolution + Windows spawn fixes (codex.cmd, chroma-mcp cmd.exe quoting).
- **Worker lifecycle (plan-03):** Windows PID-reuse start-token guard.
- **Output fidelity (plan-11):** commit-hash verification before persist; null-`cwd` no longer strips every hex string from summaries.
- **SQLite self-healing:** schema repair via `sqlite3 .recover`; close DB handle on repair error paths (no leaked write lock).
- **SessionMessageBuffer:** `clear()` now also resets the dedup set, so a previously-seen toolUseId can re-enter.
- **Standalone:** project name, dot-path encoding, path-match, CLAUDE.md denylist.

### CI / tests
- New CI workflow (typecheck · build · test · bundle-size + docker pg+valkey e2e) made green; removed npm-lockfile dependency to match the repo's no-committed-lockfile convention.
- Fixed `mock.module` logger leakage across test files and guarded sqlite3 `.recover` capability so CI runs cleanly.

Full diff: https://github.com/thedotmack/claude-mem/pull/2701

## [13.3.0] - 2026-05-21

## What's New

### New skills

- **design-is** (#2483) — audits a design against Dieter Rams' ten "Good design is..." principles. Produces per-principle 0–3 scores with file:line evidence and a NEW / REFINE / REDESIGN verdict, then hands off a ready-to-run `/make-plan` prompt.
- **weekly-digests** (#2399) — produces a chapter-per-ISO-week serial digest of a project's full claude-mem timeline. Sequential subagent pipeline keeps the narrative coherent across 30+ chapters.
- **oh-my-issues** (#2409) — root-cause issue clustering. Codifies the consolidation method that turned ~100 open issues into 6 plan-masters during the v13.0.1 cycle. Three modes: cluster pass, triage, bundle.

### Fixes

- **fix(mcp): drop duplicate root `.mcp.json`** (#2411) — Claude Code's `/doctor` was warning "MCP server mcp-search skipped — same command/URL as already-configured mcp-search" for every plugin user. The root copy was vestigial; the plugin's namespaced registration now wins.
- **fix: stop Codex transcript replay after hooks migration** (#2365) — disables the default `~/.codex/sessions/**/*.jsonl` watch (native Codex hooks are now authoritative). Repairs `~/.codex/config.toml` to set `[features] hooks = true` and `[plugins."claude-mem@claude-mem-local"] enabled = true` directly. Fixes transcript replay where files discovered after startup ignored `startAtEnd` and re-injected history.

Opt back into legacy Codex transcript ingestion with `CLAUDE_MEM_CODEX_TRANSCRIPT_INGESTION=true` if you depend on the JSONL watcher.

## [13.2.0] - 2026-05-12

## What's new

### `wowerpoint` skill — kawaii NotebookLM slide-deck generator

Turn one source document into a kawaii NotebookLM slide-deck PDF. Wraps the `notebooklm` CLI with the kawaii-prompt + `--format detailed` defaults and a spawn-subagent pattern so generation (~10 min) never blocks the main conversation.

- **Single-source-per-deck** is enforced by the workflow shape: confirm or write the source doc *before* adding it to NotebookLM. Don't paper over a weak source by stacking more sources — write a comprehensive doc first.
- **Slide-deck only.** Videos and podcasts from the same engine are noticeably worse and out of scope; the skill refers users to the `notebooklm` CLI directly for those formats.
- **Default prompt template:** `Use kawaii characters to tell the story of <subject>. Keep it warm and clear.` Pass any user-supplied prompt through verbatim.
- **Setup requires** `notebooklm-py` (via `uv tool install --with playwright`), `playwright install chromium`, and `jq`.
- **Spawn-and-end-turn** pattern: the subagent's completion notification fires when the PDF is on disk; the main conversation never blocks on the ~10 min render.

See PR #2430 for the full design notes and review history.

## Skills inventory

This release brings the plugin to **12 skills**: babysit, do, how-it-works, knowledge-agent, learn-codebase, make-plan, mem-search, pathfinder, smart-explore, timeline-report, version-bump, wowerpoint.

## [13.1.0] - 2026-05-11

## Server-beta event pipeline (phases 4–13)

This release lands the full server-beta track developed on `server-beta-phase-4-event-pipeline` — a self-contained Postgres + BullMQ event-to-observation pipeline with API-key auth, team/project scope, audit log, three AI providers (Anthropic, OpenAI, Google), a dedicated MCP server, legacy compat adapters for existing worker clients, a Docker/Compose stack, and a generation-job retry/cancel surface.

### Highlights

- **Event pipeline**: `agent_event` → `observation_generation_jobs` (outbox) → BullMQ worker → `observation` row. Idempotent enqueue, request-id propagation end-to-end, structured audit log.
- **API surface**: `POST /v1/events`, `POST /v1/sessions/start`, `POST /v1/sessions/:id/end`, generation-job list/retry/cancel, MCP routes, scoped reads.
- **Legacy compat**: `/api/sessions/observations` and `/api/sessions/summarize` shims map legacy worker payloads into the new event/job model without touching worker code. Both shims now wrap session lookup in their try/catch so Postgres failures return structured JSON, and `resolveServerSession` survives TOCTOU races via 23505 catch-and-refetch.
- **POST /v1/sessions/start** also catches 23505 on concurrent start with the same `externalSessionId` and refetches the winning row instead of returning 500.
- **Generation providers**: Anthropic, OpenAI, and Google with per-team-project scope enforcement and error classification.
- **Docker / Compose stack** and `bin/server-beta-cli` for local operator workflows.

### Bug fixes

- `resolveServerSession` Postgres errors no longer escape `asyncHandler.catch(next)` and return HTML 500s to legacy clients.
- `POST /v1/sessions/start` no longer returns 500 to the loser of a concurrent same-`externalSessionId` race.

Full PR thread: #2383.

## [13.0.1] - 2026-05-10

## Bug fixes

### MCP server
- **#2371** — drop `${_R%/}` parameter-expansion trim in `.mcp.json` that tripped Claude Code's MCP validator

### Environment isolation
- **#2357** — block `ANTHROPIC_BASE_URL` leak; use a three-branch OAuth-skip predicate
- Add `CLAUDE_MEM_ENV_FILE` lazy resolver so tests (and multi-profile users) can redirect the env-file path without module-load-order constraints

### Worker lifecycle
- Classify Claude SDK HTTP 400 as **unrecoverable** so the worker stops retrying a doomed request
- Stop hook crash hardened: `onclose` handler now performs background tree-kill on unexpected subprocess exit

### Chroma
- **#2313** — enforce a single `chroma-mcp` subprocess per worker (singleton via `disposeCurrentSubprocess()` on every code path; tree-kill of orphans on dispose)
- Pin `onnxruntime>=1.20` and `protobuf<7` to fix `INVALID_PROTOBUF` on macOS arm64

### Build
- Polyfill `import.meta.url` to `pathToFileURL(__filename)` in the CJS worker bundle so ESM-style code resolves correctly (CodeRabbit-driven follow-up)

### Tests / review
- `tests/env-isolation.test.ts` no longer mutates the real `~/.claude-mem/.env`; OAuth spy wrapped in try/finally to avoid leaks across runs
- 3 new chroma-mcp regression tests for #2313 (singleton enforcement)

### Misc
- Daily dependency bump per CLAUDE.md maintenance policy

Full diff: https://github.com/thedotmack/claude-mem/pull/2394

## [13.0.0] - 2026-05-08

## Highlights

This is the **claude-mem 13** major release, landing the Server Beta runtime and the project's relicense.

### Server Beta runtime (opt-in)
- Independent server-beta service with its own lifecycle (`claude-mem server start/status/stop`)
- Postgres-backed observation storage
- BullMQ + Redis observation queue engine (gated behind `CLAUDE_MEM_QUEUE_ENGINE=bullmq`, fail-fast)
- New `/v1` REST API surface (events, sessions, memories, search, context, audit, jobs)
- API-key auth + Better-Auth proxy
- Outbox pattern for transactional event-to-job pipelines
- Generation-job primitives (`ServerJobQueue`, `ActiveServerBetaQueueManager`, deterministic colon-free SHA-256 job IDs)
- Docker Compose + E2E harness for the new stack

### Licensing
- Repository relicensed from **AGPL-3.0** to **Apache-2.0**
- `NOTICE` file added
- `docs/license.md` and `docs/ip-boundary.md` clarify the OSS / commercial boundary
- `ragtime/` subproject also relicensed to Apache-2.0

### Installer
- Server Beta is exposed as an installer option (default off — open-source core is unaffected)

## Migration notes
- Existing users on the worker-era plugin keep working — no breaking changes for the default install
- Server Beta is opt-in. Worker continues to run on its existing port and SQLite store.
- See `docs/migration-worker-to-server.md` for forward-looking migration guidance

## Compatibility
- Node ≥ 20, Bun ≥ 1.0
- Server Beta requires Postgres + Redis (only when enabled)

Full diff: https://github.com/thedotmack/claude-mem/compare/v12.7.5...v13.0.0

## [12.7.5] - 2026-05-07

Patch release for npx installs that hit an existing Codex marketplace registration.

Fixes:
- If Codex already has claude-mem-local registered from a different source, the installer now removes that stale registration and re-adds the local npx marketplace instead of failing.
- Keeps Codex plugin_hooks enablement and legacy AGENTS cleanup after the marketplace registration succeeds.
- Updates the release workflow instructions to use npm run build-and-sync instead of plain npm run build so the local marketplace and worker are synced during releases.

Validation:
- npm run build-and-sync
- bun test tests/install-non-tty.test.ts tests/infrastructure/plugin-distribution.test.ts tests/servers/mcp-tool-schemas.test.ts tests/setup-runtime.test.ts tests/hook-command.test.ts
- Docker smoke with codex-cli 0.128.0 reproducing the remote-to-local marketplace source conflict and verifying install completion.
- npx --yes claude-mem@12.7.5 --version

## [12.7.4] - 2026-05-07

Patch release for the Codex mem-search marketplace fix.

Highlights:
- Restores Codex access to the claude-mem MCP/search plugin by pointing the Codex marketplace at the bundled plugin root.
- Adds resilient MCP launcher fallbacks for local installs, Codex plugin cache installs, Claude plugin cache installs, and remote marketplace clones.
- Registers Codex plugin marketplaces during install, enables plugin_hooks, and cleans up legacy AGENTS-based Codex context injection.
- Includes the Codex session-start hook migration and Codex version-mismatch investigation plan.

Validation:
- npm run build
- bun test tests/install-non-tty.test.ts tests/infrastructure/plugin-distribution.test.ts tests/servers/mcp-tool-schemas.test.ts tests/setup-runtime.test.ts tests/hook-command.test.ts
- Docker smoke with codex-cli 0.128.0 for local install, remote marketplace add/upgrade, and MCP initialize.

## [12.7.3] - 2026-05-07

Patch release for the reliability fixes merged in PR #2344.

- Stops context-overflow and quota hard-stop failures from restarting observer generators and burning subscription quota.
- Makes Stop hook transcript lookup failures non-blocking, so missing worktree transcript paths do not re-wake Claude Code in a loop.
- Hardens MCP/plugin startup path resolution when host plugin-root environment variables are absent.
- Accepts legacy install markers while keeping new marker writes on the JSON format.
- Fixes export-memories to honor isolated data dirs, validate worker ports, and send the worker route's canonical session-id field.
- Makes pending_messages repair safer and removes stale worker_pid assumptions from the current queue/schema path.
- Adds a focused PR babysit status helper for low-noise review/check monitoring.

## [12.7.2] - 2026-05-06

### Fixed
- Disable Claude Code built-in auto-memory during claude-code installs by setting `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` in Claude settings.
- Make JSON config writes crash-safe, durable, symlink-safe, and safe for dangling symlink destinations.
- Add regression coverage for atomic JSON writes through symlinked and dangling-symlink settings paths.

## [12.7.1] - 2026-05-06

## Added
- Package the new `babysit` skill for monitoring PR checks, review comments, and unresolved review threads until a PR is merge-ready.

## Verification
- `npm run build`
- `npm publish` completed for `claude-mem@12.7.1`

## [12.7.0] - 2026-05-06

## Added
- Add native Codex hooks integration through the Codex plugin marketplace.
- Add Codex hook payload normalization, file-context extraction, and Stop hook observation support.
- Add Codex installer support for `npx claude-mem@latest install` with Codex CLI version guidance.

## Fixed
- Avoid slow observation flow retries by replacing the worker-side initialization wait with hook-side readiness polling.
- Keep Codex file-context extraction from consuming boolean flags like `cat -n`.
- Include `bun-runner.js` in hook distribution verification.

## [12.6.4] - 2026-05-05

## Fixed
- Drain invalid/non-XML observer responses so pending agent observations are cleared instead of retrying forever (PR #2316 / issue #2315).
- Correct all plugin manifest versions so Claude, Codex, OpenClaw, bundled plugin, and npm metadata agree on 12.6.4.

## [12.6.5] - 2026-05-05

### Added
- Installer now keeps the Claude Agent SDK as the single memory-agent path while supporting subscription auth, direct Anthropic API keys, and LiteLLM/custom gateway setup.
- Added gateway env support for `ANTHROPIC_AUTH_TOKEN` alongside `ANTHROPIC_BASE_URL`.

### Fixed
- Removed the fixed agent-pool slot timeout so queued memory-agent work waits for process availability instead of dropping pending messages under load.
- Reset generator failures back to pending messages instead of clearing queued work.

## [12.6.2] - 2026-05-05

## Fix: `npx claude-mem@latest install` no longer hangs on tree-sitter-swift

### What broke in 12.6.1

PR #2300 moved 21 tree-sitter grammar packages from root `devDependencies` → root `dependencies`. As a result, `npx claude-mem@12.6.1 install` started fetching all 21 grammars at npx time. `tree-sitter-swift`'s postinstall pulled a nested `tree-sitter-cli` that downloads a Rust binary from GitHub and SIGINT'd the install:

```
npm error path .../node_modules/claude-mem/node_modules/tree-sitter-swift/node_modules/tree-sitter-cli
npm error command failed
npm error signal SIGINT
npm error Downloading https://github.com/tree-sitter/tree-sitter/releases/download/v0.23.2/tree-sitter-macos-arm64.gz
```

npm doesn't honor the bun-only `trustedDependencies` allowlist, so postinstalls always run on a bare `npx` fetch.

### Fix (PR #2305)

Move the 21 grammar packages back to root `devDependencies`. The marketplace plugin install path is untouched — `plugin/package.json` keeps them as runtime deps and `bun install` (in `installPluginDependencies`) honors `trustedDependencies: ["tree-sitter-cli"]` to skip the harmful postinstalls on every other grammar. Smart-search/smart-outline/smart-unfold continue to work end-to-end.

PR #2300's `--legacy-peer-deps` and `--omit=dev` install.ts changes are kept — they fix a separate, valid marketplace ERESOLVE.

## [12.6.1] - 2026-05-05

## Patch release

### Fixed
- **install:** marketplace `npm install` no longer fails on tree-sitter peer-dep ERESOLVE. Tree-sitter grammar packages moved from `devDependencies` to `dependencies` and the install command updated to `--omit=dev --legacy-peer-deps` (#2300).
- **chroma-mcp:** removed ONNX/OpenBLAS thread cap from spawn env to restore performance on multi-core systems.

### Docs
- Documented the `--legacy-peer-deps` rationale in `runNpmInstallInMarketplace`.

## [12.6.0] - 2026-05-04

## Highlights

**17 issues fixed** and **4 new foundations** introduced via PR #2282 — a 24-cycle review-loop landed across 33 commits.

### New capabilities

- **OAuth keychain reader** (#2215) — `readClaudeOAuthToken()` reads from platform-native credential stores (macOS keychain, Windows DPAPI, Linux libsecret) at worker spawn-time. JWT exp / sidecar `expiresAt` validation refuses stale tokens. Re-login hint surfaced via SessionStart `additionalContext`.
- **Quota-aware wall-clock guard** (#2234) — new `RateLimitStore` with auth-type gate: `api_key` never aborts; cli/oauth aborts at per-window thresholds (5h:0.95, 7d_opus:0.93, 7d_sonnet:0.92). 15min reset-grace buffer with 0.85 utilization floor. `rateLimits` exposed on `/api/health`.
- **Network retry helper** (#2254) — `withRetry` honors `ClassifiedProviderError.kind`, exponential backoff with jitter, request-id capture for dedup logging.

### Foundations (new public modules)

- **F1 `spawnHidden`** (`src/shared/spawn.ts`) — `windowsHide: true` default; 8 spawn sites adopted.
- **F2 `paths`** (`src/shared/paths.ts`) — 24 hardcoded `homedir() + '.claude-mem'` sites collapsed into 18 named accessors. `CLAUDE_MEM_DATA_DIR` flows through 100% of runtime. Self-extending invariant test.
- **F3 `getUptimeSeconds`** (`src/shared/uptime.ts`) — fixes ms-bug at `Server.ts:165`.
- **F4 `ClassifiedProviderError`** (`src/services/worker/provider-errors.ts`) — `kind` union (`transient | unrecoverable | rate_limit | quota_exhausted | auth_invalid`); per-provider classifiers; `unrecoverablePatterns` allowlist deleted.

### Bug fixes

- #2188 — empty stdin no longer falls back to `'{}'`; diagnostic log + `CAPTURE_BROKEN` marker
- #2196 — `ANTHROPIC_BASE_URL` documentation added
- #2220 / #2253 — chroma-mcp CPU storm (Windows + macOS): thread caps, per-batch watermarks, telemetry off, `killProcessTree` on shutdown
- #2225 — opencode `_zod.def` crash: Zod schemas replace plain JSON-schema arg shapes
- #2231 — `SECURITY.md` at repo root populates GitHub Security tab
- #2233 — Part A: `stripCodeFences()` + fence example removed from prompt (Part B deferred)
- #2236 — observer agent visible windows on Windows (consumed F1)
- #2237 / #2238 — hardcoded paths (consumed F2)
- #2240 — dedupe `observationIds` before Chroma sync
- #2242 — `check-pending-queue.ts` points at `/api/processing-status` + `/api/processing`; honors `CLAUDE_MEM_WORKER_PORT`
- #2243 — `scripts/sync-marketplace.cjs` rsync excludes stale `scripts/package.json` + `scripts/node_modules`
- #2244 — `unrecoverablePatterns` allowlist deleted; worker dispatches on `error.kind`
- #2247 — Codex `task_complete` event added to session-end matched types
- #2248 — Cursor sessions never summarized: 3 bugs in stop→summarize path fixed (transcriptPath, type-only match, empty-text first-match) — 10-case regression test added
- #2250 — health endpoint uptime returns seconds (consumed F3)
- #2222 — `CLAUDE_CODE_PATH` desktop-app silent fail: rejects `Claude.exe` paths, falls back to real CLI binary

### Tests / CI

- 1454 pass / 77 fail — matches main baseline, zero net regressions
- All CI green: build, CodeRabbit (17 rounds resolved), Greptile (clean)

### Out of scope (deferred)

#2213 dual-queue avalanche, #2256 unbounded transcript retention, #2217 observation chunking, #2202 codex compression provider, #2249 Codex hook lifecycle migration, #2218 installer cache cleanup, #2167 parallel-agent throughput, #2191 Kiro IDE, #2212 Windows PTY, #2166 stable/beta channels.

---

**Full diff:** d384d3c5 → a3b161f8

## [12.5.1] - 2026-05-03

## Fixed

- **Install failure on Node 25+** — `bun install` no longer fails when trying to compile the unused `tree-sitter` runtime against Node 25's V8 headers (which require C++20). Added `trustedDependencies: ["tree-sitter-cli"]` to the plugin manifest so bun runs only the CLI's prebuilt-binary download script and skips all other lifecycle scripts — including the failing native compile and the unused `.node` bindings of all 24+ grammar packages. claude-mem only ever shells out to the prebuilt `tree-sitter-cli` Rust binary; the runtime native module was never imported. (#2278)

## Internal

- Sync the OpenClaw plugin manifest version (10.4.1 → 12.5.1) so it tracks with the rest of the package going forward; the version-bump skill already lists it but past releases skipped it.

## [12.5.0] - 2026-05-02

## Highlights

**Observation pipeline cleanup — kill the per-message retry counter.** The AI's parseable response is the only success signal; any other response (unparseable, empty, transport error) is a no-op. No more silent data loss after 3 retries.

## What changed

- **Parser:** collapsed to binary `{ valid: true, observations, summary } | { valid: false }`. No more `kind`/`skipped` enum dispatch in callers.
- **ResponseProcessor:** two branches only — parseable → store + clear pending → broadcast; not parseable → reset claimed-but-unprocessed messages to pending. Removed per-message FIFO popping and the summarize-special-case best-effort confirm.
- **PendingMessageStore:** 226 → 165 lines. Removed `markFailed` (the retry counter that silently dropped data after 3 attempts), `transitionMessagesTo`, `confirmProcessed`, `clearFailedOlderThan`, plus four other dead methods.
- **Provider cleanup:** removed `processingMessageIds` tracking from Claude, Gemini, OpenRouter providers. The session-scoped clear handles the success path; no per-message in-flight tracking needed.
- **GeneratorExitHandler:** drain-in-flight loop deleted; hard-stop / restart-guard paths now just clear pending for the session.
- **Schema migration v31 + v32:** dropped four dead columns from `pending_messages` — `retry_count`, `failed_at_epoch`, `completed_at_epoch`, `worker_pid`. Status enum reduced to `'pending' | 'processing'` (the unreachable `'processed'` and `'failed'` are gone).

## Bug fixes / polish

- **`SessionQueueProcessor`:** removed two arbitrary 1-second recovery sleeps after error in `claimNextMessage`/`waitForMessage`; let the iterator end cleanly so `GeneratorExitHandler` can restart it.
- **`Server.ts` + `SettingsRoutes.ts`:** unified four magic-number `setTimeout` exit-flush patterns (100ms × 2, 1000ms × 2) into one `flushResponseThen` helper using `res.on('finish', ...)`.
- **PR review feedback (21+ threads):** install.ts argument fixes, settings cache TTL, Dockerfile login-banner sourcing, docs port-model + Node version updates, regex whitespace fix, Date.UTC for year-mismatch test, sync-marketplace port range guard, banner inflate fail-open, version-bump arg validation.

## Net diff

`-181 lines` (worker-service.cjs unaffected; total source lines down).

## Migration

Existing databases auto-migrate on worker startup (schema v31 + v32 drop the dead columns). No user action needed.

## [12.4.9] - 2026-04-30

Patches in 7 critical fixes from PR #2219 (integration/critical-fixes-april):

- #2211 build/bundle drift — remove stale macOS binary + regen artifacts (closes #2158, #2200, #2154)
- #2204 strip privacy tags before summarization (closes #2149)
- #2205 preserve relevance order in semantic search (closes #2153)
- #2208 restore Windows spawn (PR #751 re-apply) + Windows CI
- #2209 Codex transcript ingestion + queue self-deadlock on Windows (closes #2192)
- #2206 isolate SDK boundary — close 6 issues at 3 call sites
- #2210 standalone batch — npm peer deps, marketplace self-heal, cache prune

## [12.4.8] - 2026-04-28

## Bug Fixes

- **timeline tool:** Coerce stringified numeric anchors (e.g. `"123"`) into the observation-ID dispatch path so they no longer fall through to ISO-timestamp parsing and return wrong-epoch windows. The HTTP layer always sends anchor as a string, so this fixes anchor lookups via MCP and HTTP across the board. (#2176)

## Tests

- Added a 7-case regression suite covering JS-number anchors, stringified-number anchors (incl. whitespace-padded), session-ID anchors (`S<n>`), ISO-timestamp anchors, garbage anchors, and explicit numeric-not-found behavior. The suite runs against a real in-memory SQLite `SessionStore` to exercise the full dispatch path.

## Refactors

- Extracted `parseNumericAnchor` helper in `SearchManager` to centralize anchor coercion across timeline handlers.

## [12.4.7] - 2026-04-26

## Cynical deletion + review fixes

This release wraps up the cynical-deletion sweep (PR #2141) — closing 27 issues by removing two anti-patterns that were breeding bugs:

- **Defenders** (orphan cleanup, duplicate liveness probes, restart-port-steal logic) replaced with fail-fast or single-source paths.
- **Tolerators** (silent JSON drops, drifted SSE/SQL filters, passthrough Zod schemas) replaced with strict boundaries.

### Highlights
- Multi-account isolation via `CLAUDE_MEM_DATA_DIR` + per-UID worker port (`37700 + uid % 100`), with `CLAUDE_MEM_WORKER_PORT` override (#2101)
- New `CLAUDE_MEM_INTERNAL=1` trust boundary replaces cwd-based observer-session detection
- Shared `shouldEmitProjectRow` predicate keeps SSE broadcast and pagination filters in sync
- Pinned `chroma-mcp` to 0.2.6 for reproducible installs
- Install/uninstall: shared `shutdown-helper` releases file locks before overwrite/delete (#2106)
- Migration 30: `observations.metadata` column added (#2116)
- Proxy env vars stripped from spawned subprocesses to prevent user proxy config leaking into AI API calls

### Review-comment fixes (post-PR)
- `worker-service` restart now exits 1 with error if `spawnDaemon` fails (Greptile P1)
- `shutdown-helper` distinguishes `AbortError` (slow worker) from connection-refused (gone) (Greptile P2)
- `hooks.json` `$HOME` cache lookup quoted to support paths with spaces
- `timeline-report` SKILL works on Windows (no `process.getuid()` requirement)
- `opencode-plugin` validates `CLAUDE_MEM_WORKER_PORT` before use
- `uninstall` only strips alias lines, not function declarations
- `MemoryRoutes` trims whitespace-only `project` before precedence resolution
- Migration 21 preserves `metadata` column when rebuilding observations table

### Closes
#2087, #2089, #2094, #2099, #2101, #2103, #2106, #2116, #2139, #2140, and 17 more (see PR #2141).

## [12.4.5] - 2026-04-26

## Bug Fixes

- **Fix observation persistence on fresh installs (#2139)**: `SessionStore` was missing migration 28's column additions, so freshly created `pending_messages` tables had no `tool_use_id` or `worker_pid` columns. Every queue claim and observation insert failed silently with "no such column" errors and nothing reached memory. Added `addPendingMessagesToolUseIdAndWorkerPidColumns` mirror in `SessionStore.ts` (matches the existing `addObservationSubagentColumns` / `addObservationsUniqueContentHashIndex` mirror pattern). Already-broken DBs at "v29 with no v28 columns" self-heal on next worker boot via column-existence guards. Dedup DELETE + UNIQUE index creation are now wrapped in a transaction matching the v29 mirror precedent.

Thanks to @drdah123 for the precise diagnosis and reproduction in the issue report.

## [12.4.4] - 2026-04-26

## Bug fix: stop draining the observation queue on /clear

When users typed `/clear` in Claude Code (or logged out, exited, or hit `prompt_input_exit`), every still-pending observation in the worker queue was being marked `abandoned` and never processed. The same shim was wired across Claude Code, Gemini CLI, the transcripts processor, OpenCode plugin, and OpenClaw — five surfaces, all draining the queue on what should be benign session-end signals.

This release removes the `SessionEnd → session-complete` hook entirely. The worker self-completes via its SDK-agent generator's finally-block, so no external completion call is needed. Pending observations now finish processing naturally instead of being abandoned.

Explicit user-initiated session deletion (via the viewer UI's `DELETE /api/sessions/:id`) still drains the queue — that's the only path that should.

### What changed

- Removed `SessionEnd` hook block from `plugin/hooks/hooks.json`
- Removed `POST /api/sessions/complete` route + Zod schema in `SessionRoutes.ts`
- Deleted `src/cli/handlers/session-complete.ts` and its registry entry
- Removed the call from `src/services/transcripts/processor.ts`
- Removed the call from the OpenCode plugin's `session.deleted` handler
- Removed the Gemini CLI installer's `SessionEnd → session-complete` mapping
- Removed `scheduleSessionComplete`, `pendingCompletionTimers`, and `completionDelayMs` from OpenClaw

### Background

This bug had been quietly draining queues since **November 7, 2025** (~6 months). The wiring crept in as a "cleanup hook stops the spinner" side effect (#4416), got rationalized as canonical architecture (#6682, #14793), and survived multiple refactors that preserved it instead of questioning it. Full timeline in PR #2136.

## [12.4.3] - 2026-04-25

One-time pollution cleanup migration plus the v12.4.1 / v12.4.2 ship-blocker fixes folded into a single release.

## Headline

**One-shot DB cleanup migration** (`CleanupV12_4_3.ts`) — runs once per data directory at worker startup, marker-file gated, opt-out via `CLAUDE_MEM_SKIP_CLEANUP_V12_4_3=1`. Cleans:
- `observer-sessions` rows that polluted user-facing search/timeline before the observer-sessions filter shipped (cascades to `user_prompts`, `observations`, `session_summaries`).
- Stuck `pending_messages` chains (≥10 rows per session in `failed`/`processing`) left over from the pre-v12.4.2 context-overflow loop.
- `~/.claude-mem/chroma/` and `chroma-sync-state.json` so `backfillAllProjects` rebuilds vectors from the cleaned SQLite.

Backups before any delete: `VACUUM INTO` first, with a `copyFileSync` fallback that also mirrors `-wal` / `-shm` sidecars so a WAL-mode restore is complete. Pre-flight `statfsSync` disk check before backup. The marker is only written after SQLite purges succeed; Chroma-wipe failures record the error on the marker rather than re-running the backup on every boot.

- **Context-overflow loop fix** (`SDKAgent.ts`): both overflow detection paths (`'prompt is too long'` / `'Prompt is too long'`) now clear `memorySessionId` and force a fresh session via the new `resetSessionForFreshStart` helper before aborting/throwing. Stops the infinite retry seen in pre-v12.4.2 logs.
- **`<task-notification>` storage leak** (`tag-stripping.ts` + `session-init.ts` + `SessionRoutes.ts`): dual-layer filter at the hook and at the worker HTTP boundary. `isInternalProtocolPayload` uses a tempered greedy body with negative lookahead so adjacent and surrounded protocol tags can't span across user text. 256 KB size guard before the regex prevents ReDoS on malformed payloads.

## v12.4.1 trivial fixes

- `mcpServers: {}` on `SDKAgent` and `KnowledgeAgent` spawns prevents host MCP server inheritance.
- `McpIntegrations.ts`: `.agent` → `.agents` path correction.
- `hooks.json`: `file-context` timeout `2000` → `60` (was 33 minutes); explicit `shell: bash` on hooks that use bash-only syntax.

## Cleanup-migration counts (sample run)

11 sessions + 3 cascade rows + 141 pending_messages purged in 1.1s; 277 MB pre-cleanup backup written.

## Tests

New: `tests/infrastructure/cleanup-v12_4_3.test.ts` — real on-disk SQLite under a tmpdir, exercises the happy path, idempotency, opt-out env var, no-DB marker, threshold-boundary preservation. Writing these tests caught a real counting bug (bun:sqlite `result.changes` inflates with FTS triggers) and the regex false positive (greedy `[\s\S]*` spanning two protocol blocks).

## Notes

- The migration is intentionally NOT atomic across the two transactions: if `runStuckPendingPurge` fails after `runObserverSessionsPurge` commits, the observer rows stay deleted and the cleanup retries on next boot. Both purges are idempotent.
- A user low on disk at first post-upgrade boot will retry on the next boot with adequate space (the marker is not written on disk-skip).

## [12.4.2] - 2026-04-25

## Two ship-blockers from yesterday's triage + 5 trivial fixes

### Worker reliability
- **Context overflow no longer loops forever.** When the Claude SDK throws `Prompt is too long`, `SDKAgent` now clears `session.memorySessionId` and sets `session.forceInit = true` before throwing — so the immediately-following crash-recovery spawn starts a fresh SDK session instead of resuming the same overflowed context. In the wild this had stranded 68+ pending messages on a single poisoned session before the windowed RestartGuard finally abandoned the queue.
- **`<task-notification>` payloads no longer pollute `user_prompts`.** Claude Code's autonomous protocol blocks (emitted on background `Agent` completion) were being captured as if they were user prompts — 471 such rows in one local DB. New `isInternalProtocolPayload()` predicate in `src/utils/tag-stripping.ts` blocks them at both the hook layer (`session-init.ts`) and the worker boundary (`SessionRoutes.ts`). Conservative deny-list — does NOT touch `<command-name>` / `<command-message>` which wrap real user slash-commands.

### Triage cleanup (from yesterday's open-issue review)
- **#2092**: `worker-service.cjs` build banner now CJS-safe (no `import.meta.url`); `node -c` passes for the first time in several releases.
- **#2100**: PreToolUse Read hook timeout reduced from `2000` (s, plainly a typo) to `60`.
- **#2131**: `"shell": "bash"` added to every hook in `plugin/hooks/hooks.json` so Claude Code on Windows routes through Git Bash instead of cmd.exe.
- **#2132**: Antigravity context file path corrected from `.agent/rules` to `.agents/rules`.
- **#2088**: Worker SDK `query()` calls now pass `mcpServers: {}` to suppress inheritance of the user's global MCP servers (Serena, etc.) into observer/knowledge sessions.

### Notes
- Cleanup of polluted rows is included in the worker — fresh installs are clean. To clean an existing DB: `sqlite3 ~/.claude-mem/claude-mem.db "DELETE FROM user_prompts WHERE prompt_text LIKE '<task-notification>%';"` (the AFTER-DELETE trigger handles FTS).
- The 5 triage fixes were authored from a multi-agent review of 38 open issues against the v12.3.0–v12.4.1 cleanup arc.

## [12.4.1] - 2026-04-25

## perf(chroma): Cache backfill watermarks to skip per-restart Chroma scans

Worker restarts were re-scanning Chroma's full metadata for every project on every boot to determine which sqlite ids were already embedded. With ~253 projects and ~92k embeddings, this pegged `chroma-mcp` at 100–422% CPU on each spawn.

### What changed
- New `~/.claude-mem/chroma-sync-state.json` watermark cache — per-project highest synced sqlite_id for observations, summaries, and prompts.
- Backfill SQL changed from `id NOT IN (huge list)` to `id > watermark`.
- Live `syncObservation` / `syncSummary` / `syncUserPrompt` bump the watermark on success.
- One-time bootstrap derives initial watermarks from a single Chroma scan if the state file is missing — after that, Chroma metadata is never scanned again on startup.
- Watermark advances per batch, so partial-failure runs resume cleanly.

### Result
- Chroma CPU on worker restart: **422% → 0%**.
- State file size for 253 projects: **~3.7 KB**.
- Backfill startup time: **seconds → near-instant** after bootstrap.

## [12.3.9] - 2026-04-22

## Highlights

### 🔐 Security observation types + Telegram notifier
- New observation types: `security_alert` 🚨 (high-priority, triggers notifications) and `security_note` 🔐 (low-priority).
- Fire-and-forget Telegram notifier — MarkdownV2 formatting, per-observation error isolation, no token logging.
- Five env vars control behavior. `CLAUDE_MEM_TELEGRAM_ENABLED` master toggle defaults on (no-op without bot token + chat ID).

### ⚡ Stop hook: fire-and-forget summarize
- Eliminated the ~110s terminal block when a session ended. Summarize handler now enqueues and returns immediately.
- Server-side `SessionCompletionHandler` finalizes off the hook's critical path (generator + HTTP fallback), with singleton sharing across the worker.

### 🐛 Hooks: worker-port precedence + Windows (#2086 / PR #2084)
- Hooks now resolve endpoint with the same precedence as the worker: env (`CLAUDE_MEM_WORKER_PORT`, `CLAUDE_MEM_WORKER_HOST`) > settings.json > defaults.
- Looser sed regex handles both quoted and unquoted JSON port values.
- Windows fallback to 37777 when per-uid formula doesn't apply.

### 🔧 Bug fixes (reviewer rounds on PR #2084)
- Don't remove in-memory session after a failed finalize; preserve crash-recovery state at 3 sites.
- Eliminate double-broadcast of `session_completed` on fallback path.
- Sync `DatabaseManager.getSessionById` return type.
- `TelegramNotifier` now respects `settings.json` (not just env).
- Hardcoded 🚨 emoji replaced with per-type mapping.

### 📝 Docs
- `version-bump` skill now covers `npm publish` + all 6 manifest paths so `npx claude-mem@<version>` always resolves. Adds `git grep` pre-flight for new manifests.

### ⚙️ Chores
-

## [12.3.8] - 2026-04-21

## 🔧 Fix

**Detect PID reuse in the worker start-guard so containers can restart cleanly.** (#2082)

The `kill(pid, 0)` liveness check false-positived when the worker's PID file outlived its PID namespace — most commonly after `docker stop` / `docker start` with a bind-mounted `~/.claude-mem`. The new worker would boot as the same low PID (often 11) as the old one, `kill(0)` would report "alive," and the worker would refuse to start *against its own prior incarnation*. Symptom: container appeared to start, immediately exited cleanly with no user-visible error, worker never came up.

### What changed

- Capture an opaque **process-start identity token** alongside the PID and verify identity, not just liveness:
  - **Linux**: `/proc/<pid>/stat` field 22 (starttime in jiffies) — cheap, no exec, same signal `pgrep`/`systemd` use.
  - **macOS / POSIX**: `ps -p <pid> -o lstart=` with `LC_ALL=C` pinned so the emitted timestamp is locale-independent across environments.
  - **Windows**: unchanged — falls back to liveness-only. The PID-reuse scenario doesn't affect Windows deployments the way containers do.
- `verifyPidFileOwnership` emits a DEBUG log when liveness passes but the token mismatches, so the "PID reused" case is distinguishable from "process dead" in production logs.
- PID files written by older versions are token-less; `verifyPidFileOwnership` falls back to the existing liveness-only behavior for backwards compatibility. **No migration required.**

### Surface

Shared helpers (`PidInfo`, `captureProcessStartToken`, `verifyPidFileOwnership`) live in `src/supervisor/process-registry.ts` and are re-exported from `ProcessManager.ts` to preserve the existing public surface. Both entry points updated: `worker-service.ts` GUARD 1 and `supervisor/index.ts` `validateWorkerPidFile`.

### Tests

+14 new tests covering token capture, ownership verification, backwards compatibility for tokenless PID files, and the container-restart regression scenario. Zero regressions.

## [12.3.7] - 2026-04-20

## What's Changed

**Refactor: remove bearer auth and platform_source context filter** (#2081)

- Drop bearer-token auth from the worker API. Worker binds localhost-only and CORS restricts origins to localhost — the token added friction for every internal client (hooks, CLI, viewer, sync script) with no real security benefit for single-user local deployments.
- Drop the unused `platform_source` query-time filter from the `/api/context/inject` pipeline (ContextBuilder, ObservationCompiler, SearchRoutes, context handler, transcripts processor). The DB column stays — only the WHERE-clause filter and its plumbing are removed.
- Replace the removed auth with a simple in-memory rate limiter (300 req/min) as a lightweight compensating control. Limiter normalises IPv4-mapped IPv6, emits `Retry-After` on 429, and has a size-guarded prune that never runs on localhost.

## Cleanup

- Deleted `src/shared/auth-token.ts` and all its dependents (`worker-utils.ts` Authorization header, `ViewerRoutes.ts` token injection, CORS `allowedHeaders: ['Authorization']`, `sync-marketplace.cjs` admin restart header).
- Stopped tracking `.docker-blowout-data/claude-mem.db` and added the directory to `.gitignore`.

## Full Changelog
https://github.com/thedotmack/claude-mem/compare/v12.3.6...v12.3.7

## [12.3.6] - 2026-04-20

## Viewer fix: drop the rate limiter

v12.3.5 kept the 300 req/min rate limiter from v12.3.3's "security hardening" bundle. That tripped the live viewer within seconds (it polls logs and stats) and served it "Rate limit exceeded" errors.

**Fix**: remove the rate limiter entirely. The worker is localhost-only (enforced via CORS), so there's no abuse surface to protect. Rate-limiting a single-user local process is security theater.

### Still kept from v12.3.3 hardening
- 5 MB JSON body limit
- Path traversal protection
- Localhost-only CORS
- Everything else from v12.3.5

No upgrade action required.

## [12.3.5] - 2026-04-20

## Restored v12.3.3 fixes minus bearer auth

v12.3.3 shipped 25 bug fixes under "Issue Blowout 2026" but also introduced bearer-token auth that broke SessionStart context injection for everyone. v12.3.4 rolled everything back to v12.3.2 to unblock users.

**v12.3.5 restores all 25 fixes**, with the bearer-auth mechanism surgically removed.

### Kept hardening from v12.3.3
- 5 MB JSON body limit
- In-memory rate limiter (300 req/min/IP)
- Path traversal protection on `watch.context.path`
- `RestartGuard` (time-windowed restart counter)
- Idle session eviction on pool slot allocation
- WAL checkpoint + `journal_size_limit`
- Periodic `clearFailed()` for pending_messages
- FTS5 keyword-search fallback when ChromaDB is unavailable
- `ResponseProcessor` marks non-XML responses as failed (with retry) instead of confirming
- `/health` reports `activeSessions`
- Summarize hook wraps `workerHttpRequest` in try/catch (no more blocking exit code 2)
- UserPromptSubmit session-init waits for worker health on Linux/WSL
- MCP loopback self-check uses `process.execPath` instead of bare `node`
- Nounset-safe `TTY_ARGS` in `docker/claude-mem/run.sh`

### Removed from v12.3.3
- `src/shared/auth-token.ts` (deleted)
- `requireAuth` middleware and its wiring in `Server.ts`/`Middleware.ts`
- `Authorization: Bearer` injection in `worker-utils.ts` (hook client), `ViewerRoutes.ts` (browser token injection), viewer `authFetch`, and the OpenCode plugin

### Upgrade notes
- `~/.claude-mem/worker-auth-token` from a previous 12.3.3 install is harmless and can be deleted.
- If your Claude Code session kept the 12.3.3 daemon alive, restart Claude Code once so the fresh 12.3.5 daemon takes over.

## [12.3.4] - 2026-04-20

## Rollback of v12.3.3

v12.3.3 (Issue Blowout 2026, PR #2080) broke SessionStart context injection — new sessions received no memory context from claude-mem. This release reverts to the v12.3.2 tree state while the regression is investigated.

### Reverted
- #2080 — Issue Blowout 2026 (25 bugs across worker, hooks, security, and search)

### Notes
No functional changes from v12.3.2. A follow-up release will re-land the v12.3.3 fixes individually once the context regression is identified and resolved.

## [12.3.3] - 2026-04-20

## Issue Blowout 2026 — 25 bugs across worker, hooks, security, and search

### Security Hardening
- Bearer token authentication for all worker API endpoints with auto-generated tokens
- Path traversal protection on context write paths
- Per-user worker port derivation (37700 + uid%100) to prevent cross-user data leakage
- Rate limiting (300 req/min/IP) and reduced JSON body limit (50MB → 5MB)
- Caller headers can no longer override the bearer auth token

### Worker Stability
- Time-windowed RestartGuard replaces flat counter — prevents stranding pending messages on long sessions
- Idle session eviction prevents pool slot deadlock when all slots are full
- MCP loopback self-check uses process.execPath instead of bare 'node'
- Age-scoped failed message purge (1h retention) instead of clearing all
- RestartGuard decay anchored to real successes, not object creation time

### Search & Chroma
- FTS5 keyword fallback when ChromaDB is unavailable for all search handlers
- doc_type:'observation' filter on Chroma queries feeding observation hydration
- Project filtering passed to Chroma queries and SQLite hydration in all endpoints
- Bounded post-import Chroma sync with concurrency limit of 8
- FTS5 MATCH input escaped as quoted literal phrases to prevent syntax errors
- LIKE metacharacters escaped in prompt text search
- date_desc ordering respected in FTS session search

### Hooks Reliability
- Summarize hook wrapped in try/catch to prevent exit code 2 on network failures
- Session-init gated on health check success — no longer runs when worker unreachable
- Health-check wait loop added to UserPromptSubmit for Linux/WSL startup race

### Database & Performance
- Periodic WAL checkpoint and journal_size_limit to prevent unbounded WAL growth
- FTS5 availability cached at construction time (no DDL probe per query)
- _fts5Available downgraded when FTS table creation fails

### Viewer UI
- response.ok check added to settings save and initial load flows
- Auth failure handling in saveSettings

## [12.3.2] - 2026-04-20

## Bug Fixes

- **Search**: Fix `concept`/`concepts` parameter mismatch in `/api/search/by-concept` (#1916)
- **Search**: Add FTS5 keyword fallback when ChromaDB is unavailable (#1913, #2048)
- **Database**: Add periodic `clearFailed()` to purge stale pending messages (#1957)
- **Database**: Add WAL checkpoint schedule and `journal_size_limit` to prevent unbounded growth (#1956)
- **Worker**: Mark messages as failed (with retry) instead of confirming on non-XML responses (#1874)
- **Worker**: Include `activeSessions` in `/health` endpoint for queue liveness monitoring (#1867)
- **Docker**: Fix nounset-safe `TTY_ARGS` expansion in `run.sh`
- **Search**: Cache `isFts5Available()` at construction time (Greptile review)

## Closed Issues

#1908, #1953, #1916, #1913, #2048, #1957, #1956, #1874, #1867

## [12.3.1] - 2026-04-20

## Error Handling & Code Quality

This patch release resolves error handling anti-patterns across the entire codebase (91 files), improving resilience and correctness.

### Bug Fixes

- **OpenRouterAgent**: Restored assistant replies to `conversationHistory` — multi-turn context was lost after method extraction (#2078)
- **ChromaSync**: Fixed cross-type dedup collision where `observation#N`, `session_summary#N`, and `user_prompt#N` could silently drop results
- **Timeline queries**: Fixed logger calls wrapping Error inside an object instead of passing directly
- **FTS migrations**: Preserved non-Error failure details instead of silently dropping them

### Error Handling Improvements

- Replaced 301 error handling anti-patterns across 91 files:
  - Narrowed overly broad try-catch blocks into focused error boundaries
  - Replaced unsafe `error as Error` casts with `instanceof` checks
  - Added structured error logging where catches were previously empty
  - Extracted large try blocks into dedicated helper methods
- **Installer resilience**: Moved filesystem operations (`mkdirSync`) inside try/catch in Cursor, Gemini CLI, Goose MCP, and OpenClaw installers to maintain numeric return-code contracts
- **GeminiCliHooksInstaller**: Install/uninstall paths now catch `readGeminiSettings()` failures instead of throwing past the `0/1` return contract
- **OpenClawInstaller**: Malformed `openclaw.json` now throws instead of silently returning `{}` and potentially wiping user config
- **WindsurfHooksInstaller**: Added null-safe parsing of `hooks.json` with optional chaining
- **McpIntegrations**: Goose YAML updater now throws when claude-mem markers exist but regex replacement fails
- **EnvManager**: Directory setup and existing-file reads are now wrapped in structured error logging
- **WorktreeAdoption**: `adoptedSqliteIds` mutation delayed until SQL update succeeds
- **Import script**: Guard against malformed timestamps before `toISOString()`
- **Runtime CLI**: Guard `response.json()` parsing with controlled error output

### Documentation

- Added README for Docker claude-mem harness

## [12.3.0] - 2026-04-20

## New features

### Basic claude-mem Docker container (`docker/claude-mem/`)
A ready-to-run container for ad-hoc claude-mem testing with zero local setup beyond Docker.

- `FROM node:20`; layers pinned Bun (1.3.12) + uv (0.11.7) + the built plugin
- Non-root `node` user so `--permission-mode bypassPermissions` works headlessly
- `build.sh`, `run.sh` (auto-extracts OAuth from macOS Keychain or `~/.claude/.credentials.json`, falls back to `ANTHROPIC_API_KEY`), `entrypoint.sh`
- Persistent `.claude-mem/` mount so the observations DB survives container exit

Validated end-to-end: `PostToolUse` hook → queue → worker SDK call under subscription OAuth → `<observation>` XML → `observations` table → Chroma sync.

### SWE-bench evaluation harness (`evals/swebench/`)
Two-container split (our agent image + the upstream SWE-bench harness) for measuring claude-mem's effect on resolve rate.

- `Dockerfile.agent` → `claude-mem/swebench-agent:latest` (same non-root, version-pinned approach)
- `run-instance.sh` — two-turn ingest/fix protocol per instance; shallow clone at `base_commit` with full-clone fallback
- `run-batch.py` — parallel orchestrator with OAuth extraction, per-container naming, timeout enforcement + force-cleanup, `--overwrite` guard against silent truncation of partial results
- `eval.sh` — wraps `python -m swebench.harness.run_evaluation`
- `summarize.py` — aggregates per-instance reports
- `smoke-test.sh` — one-instance smoke test

### Fixes / hardening (from PR review)
- `chmod 600` on extracted OAuth creds files
- Grouped `{ chmod || true; }` so bash precedence can't mask failed `curl|sh` installs
- macOS creds: Keychain-first with file fallback for migrated / older setups
- `smoke-test.sh` `TIMEOUT` now actually enforced via `timeout`/`gtimeout` plus `docker rm -f` on exit 124
- Container naming + force-cleanup in `run-batch.py` timeout handler prevents orphan containers
- Fixed stdin-redirection collision in the consolidated `smoke-test.sh` JSON parser
- Drop `exec` in `run.sh` so the EXIT trap fires and cleans the temp creds file

**PR:** https://github.com/thedotmack/claude-mem/pull/2076

## [12.2.3] - 2026-04-19

## Fixed

- **Parser: stop warning on normal observation responses (#2074).** Eliminated the `PARSER Summary response contained <observation> tags instead of <summary> — prompt conditioning may need strengthening` warning that fired on every normal observation turn. The warning was inherited from #1345 when `parseSummary` was only called after summary prompts; after #1633's refactor it runs on every response, so the observation-only fallthrough always tripped. Gated the entire observation-on-summary path on `coerceFromObservation` so only genuine summary-turn coercion failures log.

**Full diff:** https://github.com/thedotmack/claude-mem/compare/v12.2.2...v12.2.3

## [12.2.2] - 2026-04-19

## Subagent summary disable + labeling

Claude Code subagents (the Task tool and built-in agents like Explore/Plan/Bash) no longer trigger a session summary on Stop, and every observation row now carries the originating subagent's identity.

### Features

- **Subagent Stop hooks skip summarization.** When a hook fires inside a subagent (identified by `agent_id` on stdin), the handler short-circuits before bootstrapping the worker. Only the main assistant owns the session summary. Sessions started with `--agent` (which set `agent_type` but not `agent_id`) still own their summary.
- **Observations are labeled by subagent.** The `observations` table gains two new nullable columns — `agent_type` and `agent_id` — populated end-to-end from the hook stdin through the pending queue into storage. Main-session rows remain `NULL`. Labels survive worker restarts via matching columns on `pending_messages`.

### Safety

- Defense-in-depth guard on the worker `/api/sessions/summarize` route so direct API callers can't bypass the hook-layer short-circuit.
- `pickAgentField` type guard at the adapter edge validates the hook input: must be a non-empty string ≤128 characters, otherwise dropped.
- Content-hash dedup intentionally excludes `agent_type`/`agent_id` so the same semantic observation from a subagent and its parent merges to a single row.

### Schema

- Migration 010 (version 27) adds the two columns to `observations` and `pending_messages`, plus indexes on `observations.agent_type` and `observations.agent_id`. Idempotent, state-aware logging.

### Tests

- 17 new unit tests: adapter extraction (length cap boundary, empty-string rejection, type guards), handler short-circuit behavior, DB-level labeling and dedup invariants.

PR: #2073

## [12.2.1] - 2026-04-19

## What's Fixed

### Break infinite summary-retry loop (#1633)

When the summary agent returned `<observation>` tags instead of `<summary>` tags, the parser rejected the response, no summary was stored, the session completed without a summary, and a new session was spawned with ~5–6 KB of extra prompt context — repeating indefinitely.

**Three layers of defense (PR #2072):**

- **Parser coercion** — when a summary is expected, observation fields are mapped to summary fields (title → request/completed, narrative → investigated, facts → learned) instead of discarding the response.
- **Stronger prompt** — summary prompts now include an explicit tag-requirement block and a closing reminder so the LLM is much less likely to emit observation tags in the first place.
- **Circuit breaker** — per-session counter caps consecutive summary failures at 3; further summarize requests are skipped until a success resets it. Explicit `<skip_summary/>` responses are treated as neutral, not failures.

**Edge cases handled:**

- Empty leading `<observation>` blocks fall through to the first populated one.
- Empty `<summary></summary>` wrappers fall back to observation coercion.
- Multiple observation blocks are iterated via a global regex.

Full details: #2072

## [12.2.0] - 2026-04-18

## Highlights

**Worktree Adoption** — When a git worktree is merged back into its parent branch, its observations are now consolidated into the parent project's view, so memory follows the code after a merge.

## Features

- **Worktree adoption engine** — consolidates merged-worktree observations under the parent project (#2052)
- **`npx claude-mem adopt`** — new CLI command with `--dry-run` and `--branch X` flags for manual adoption
- **Auto-adoption on worker startup** — merged worktrees are adopted automatically when the worker service starts
- **CWD-based project remap** — project identity derived from `pending_messages.cwd`, applied on worker startup
- **Parent + worktree read scope** — worktree sessions now include parent repo observations in their read scope
- **Composite project names** — parent/worktree naming prevents observations from crossing worktrees
- **Merged-into-parent badge** — UI now flags observations that have been adopted from a merged worktree
- **Observer-sessions project hidden** — internal bookkeeping project no longer appears in UI lists

## Fixes

- Drop orphan flag when filtering empty-string spawn args (#2049)
- Self-heal Chroma metadata on re-run
- Schema guard, startup adoption path, and query parity hardening
- Git operation timeouts + dry-run sentinel fixes
- Context derivation uses explicit `projects` array rather than cwd

## Chores

- Removed auto-generated per-directory `CLAUDE.md` files across the tree

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v12.1.6...v12.2.0

## [12.1.6] - 2026-04-16

## Fix

**Critical regression fix (#2049): observations no longer save on Claude Code 2.1.109+**

Resolves 100% observation/summary failure on Claude Code 2.1.109+ caused by a latent bug in how the bundled Agent SDK emits the `--setting-sources` flag.

### Root cause

The Agent SDK emits `["--setting-sources", ""]` whenever `settingSources` defaults to `[]`. Our existing Bun-compat filter stripped the empty string but left an orphan `--setting-sources` flag, which then consumed the following `--permission-mode` as its value. Claude Code 2.1.109+ rejects this with:

```
Error processing --setting-sources:
  Invalid setting source: --permission-mode.
```

Every observation SDK spawn crashed with exit code 1 before any data could be written.

### Fix

`ProcessRegistry.createPidCapturingSpawn` now uses a pair-aware filter: when an empty-string arg follows a `--flag`, both are dropped together. The SDK default (no setting sources) is preserved by omission.

### Credits

Thanks to @GigiTiti-Kai for the detailed root-cause report in #2049.

## [12.1.5] - 2026-04-15

Users on v12.1.3 experience 100% observation failure due to empty-string arg filtering corrupting `--setting-sources` on Claude Code 2.1.109+. The fix already landed in v12.1.4 (commit 3d92684 — `fix: filter empty string args before Bun spawn()`). This release forces the update to propagate across npm and the marketplace so every user gets the fix.

## Backlog cleanup
Also shipped earlier today: the April 2026 backlog consolidation merged 93 PRs and 147 issues into 138 clean tracking issues (95 bugs, 43 feature requests).

## Upgrade
```bash
npm install -g claude-mem@12.1.5
```

## [12.1.4] - 2026-04-15

## Bug Fixes

- **Revert unauthorized $CMEM branding**: A prior Claude instance inserted `$CMEM` token branding into the context injection header during a compression refactor. Reverted back to the original descriptive format: `# [project] recent context, datetime`

## [12.1.3] - 2026-04-15

## What's Changed

### Reverted
- **Remove overengineered summary salvage logic** (#1850) — Reverts PR #1718 which fabricated synthetic summaries from observation data when the AI returned `<observation>` instead of `<summary>` tags. Missing a summary is preferable to creating a fake one with poorly-mapped fields.

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v12.1.2...v12.1.3

## [12.1.2] - 2026-04-15

## Community PRs merged (15)

**Runtime & reliability**
- #1698 Reap stuck generators in reapStaleSessions (@ousamabenyounes)
- #1697 Circuit breaker on OpenClaw worker client (@ousamabenyounes)
- #1696 Resolve Setup hook reference, warn on macOS-only binary (@ousamabenyounes)
- #1693 Session lifecycle guards to prevent runaway API spend (@ousamabenyounes)
- #1692 Resolve Gemini CLI 0.37.0 session capture failures (@ousamabenyounes)

**Cross-platform & hooks**
- #1833 Replace hardcoded nvm/homebrew PATH with login-shell resolution (@masak1yu)
- #1781 Filter empty-string args before Bun spawn() (@biswanath-cmd)
- #1780 Fix npx search, default Codex context to workspace-local AGENTS (@enma998)

**Data integrity**
- #1820 Use parent project name for worktree observation writes (@0xLeathery)
- #1771 Exclude primary-key index from unique-constraint check in migration 7 (@derjochenmeyer)
- #1770 Restrict ~/.claude-mem/.env permissions to 0600 (@derjochenmeyer)
- #1729 Preserve targeted file reads and invalidate on mtime (@quangtran88)
- #1776 Coerce corpus route filters (@suyua9)

**Docs**
- #1777 Document CLAUDE_MEM_MODE (@AviArora02-commits)
- #1765 Update opencode install instructions (@s-uryansh)

## Held for rebase
- #1748, #1694, #1695 — developed conflicts during batch merge

## Test baseline
1429 pass / 11 fail (improved from 18 fail at v12.1.1)

## [12.1.1] - 2026-04-15

14 community PRs merged + 1 post-merge bug fix. This patch addresses the most impactful bugs across summary persistence, MCP compliance, cross-platform compatibility, and data integrity.

### Highlights

**Summary pipeline fix** — When the LLM returns `<observation>` tags instead of `<summary>` tags (~72% of the time on v12.0.x), data is now salvaged into a synthetic summary instead of being silently discarded. (#1718)

**MCP compliance** — `list_corpora` now returns proper `CallToolResult` objects instead of bare arrays that crashed MCP clients. Search and timeline tools now declare `inputSchema.properties`. (#1701, #1555)

**Data integrity** — Ghost observations with no content fields are now filtered before storage. Search queries are now scoped to the current project via `WHERE project = ?`. (#1676, #1688... wait, #1688 wasn't in this batch)

### Bug Fixes

- **fix(ResponseProcessor):** salvage synthetic summary when AI returns `<observation>` instead of `<summary>` (#1718)
- **fix(ResponseProcessor):** broadcast uses `summaryForStore` to support salvaged summaries (post-merge fix for #1718)
- **fix(hooks):** soft-fail SessionStart health check on cold start (#1725)
- **fix(deps):** upgrade glob ^11.0.3 → ^13.0.0 for CVE fix (#1724, #1717)
- **fix(MCP):** wrap `list_corpora` response in CallToolResult shape (#1701, #1700)
- **fix(MCP):** declare inputSchema properties for search and timeline tools (#1555, #1384, #1413)
- **fix(config):** use bun to run mcp-server.cjs instead of node shebang (#1658, #1648)
- **fix(parser):** filter ghost observations with no content fields (#1676, #1625)
- **fix(chroma):** set cwd to homedir when spawning chroma-mcp to prevent .env.local crash (#1679, #1297)
- **fix(Windows):** avoid DEP0190 deprecation by using single-string spawnSync (#1677, #1503)
- **fix(worker):** suppress false ERROR when duplicate daemon loses port bind race (#1680, #1447)
- **fix(session):** expose `summaryStored` in session status for silent summary loss detection (#1686, #1633)
- **fix(cross-platform):** add .gitattributes to enforce LF endings on plugin scripts (#1678, #1342)
- **fix(tests):** remove leaky mock.module() that polluted parallel workers (#1666, #1299)

### Docs

- Add Language Support section to smart-explore/SKILL.md (#1670, #1651)
- Remove misplaced tree-sitter docs from mem-search/SKILL.md

### Contributors

@ousamabenyounes (10 PRs), @aaronwong1989, @kbroughton, @joao-oliveira-softtor, @octo-patch, @ck0park

## [12.1.0] - 2026-04-09

## Knowledge Agents

Build queryable AI "brains" from your claude-mem observation history. Compile a filtered slice of your past work into a corpus, prime it into a Claude session, and ask questions conversationally — getting synthesized, grounded answers instead of raw search results.

### New Features

- **Knowledge Agent system** — full lifecycle: build, prime, query, reprime, rebuild, delete
- **6 new MCP tools**: `build_corpus`, `list_corpora`, `prime_corpus`, `query_corpus`, `rebuild_corpus`, `reprime_corpus`
- **8 new HTTP API endpoints** on the worker service (`/api/corpus/*`)
- **CorpusBuilder** — searches observations, hydrates full records, calculates stats, persists to `~/.claude-mem/corpora/`
- **CorpusRenderer** — renders observations into full-detail prompt text for the 1M token context window
- **KnowledgeAgent** — manages Agent SDK sessions with session resume for multi-turn Q&A
- **Auto-reprime** — expired sessions are automatically reprimed and retried (only for session errors, not all failures)
- **Knowledge agent skill** (`/knowledge-agent`) for guided corpus creation

### Security & Robustness

- Path traversal prevention in CorpusStore (alphanumeric name validation + resolved path check)
- System prompt hardened against instruction injection from untrusted corpus content
- Runtime name validation on all MCP corpus tool handlers
- Question field validated as non-empty string
- Session state only persisted after successful prime (not null on failure)
- Refreshed session_id persisted after query execution
- E2e curl wrappers hardened with connect-timeout and transport failure fallback

### Documentation

- New docs page: Knowledge Agents usage guide with Quick Start, architecture diagram, filter reference, and API reference
- Knowledge agent skill page with workflow examples
- Added to docs navigation

### Testing

- Comprehensive e2e test suite (31 tests) covering full corpus lifecycle

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v12.0.1...v12.1.0

## [12.0.1] - 2026-04-08

## 🔴 Hotfix: MCP server crashed with `Cannot find module 'bun:sqlite'` under Node

v12.0.0 shipped a broken MCP server bundle that crashed on the very first `require()` call because a transitive import pulled `bun:sqlite` (a Bun-only module) into a bundle that runs under Node. Every MCP-only client (Codex and any flow that boots the MCP tool surface) was completely broken on v12.0.0.

### Root cause

`src/servers/mcp-server.ts` imported `ensureWorkerStarted` from `worker-service.ts`, which transitively pulled in `DatabaseManager` → `bun:sqlite`. The bundle ballooned from ~358KB (v11.0.1) to ~1.96MB (v12.0.0) and `node mcp-server.cjs` immediately threw `Error: Cannot find module 'bun:sqlite'`.

### Fix

- **Extracted** `ensureWorkerStarted` and Windows spawn-cooldown helpers into a new lightweight `src/services/worker-spawner.ts` module that has zero database/SQLite/ChromaDB imports
- **Wired** `mcp-server.ts` and `worker-service.ts` through the new module via a thin back-compat wrapper
- **Fixed** `resolveWorkerRuntimePath()` to find Bun on every platform (not just Windows) so the MCP server running under Node can correctly spawn the worker daemon under Bun
- **Added** two build-time guardrails in `scripts/build-hooks.js`:
  - Regex check: fails the build if `mcp-server.cjs` ever contains a `require("bun:*")` call
  - Bundle size budget: fails the build if `mcp-server.cjs` exceeds 600KB
- **Improved** error messages when Bun cannot be located (now names the install URL and explains *why* Bun is required)
- **Validated** `workerScriptPath` at the spawner entry point with empty-string and existsSync guards
- **Memoized** `resolveWorkerRuntimePath()` to skip repeated PATH lookups during crash loops, while never caching the not-found result so a long-running MCP server can recover if Bun is installed mid-session

### Verification

- `node mcp-server.cjs` exits cleanly under Node
- JSON-RPC `initialize` + `tools/list` + `tools/call search` all succeed end-to-end
- Bundle is back to ~384KB with zero `require("bun:sqlite")` calls
- 47 unit tests pass (44 ProcessManager + 3 worker-spawner)
- Both build guardrails verified to trip on simulated regressions
- Smoke test: MCP server serves the full 7-tool surface

### What this means for users

- **MCP-only clients (Codex, etc.):** v12.0.0 was broken; v12.0.1 restores full functionality
- **Claude Code users:** worker startup via the SessionStart hook continued working under Bun on v12.0.0, but the MCP tool surface (`mem-search`, `timeline`, `get_observations`, `smart_*`) was unreliable. v12.0.1 fixes that completely.
- **Plugin developers:** new build-time guardrails prevent this regression class from shipping again

PR: #1645
Merge commit: `abd55977`

## [12.0.0] - 2026-04-07

# claude-mem v12.0.0

A major release delivering intelligent file-read gating, expanded language support for smart-explore, platform source isolation, and 40+ bug fixes across Windows, Linux, and macOS.

## Highlights

### File-Read Decision Gate
Claude Code now intelligently gates redundant file reads. When a file has prior observations in the timeline, the PreToolUse hook injects the observation history and blocks the read — saving tokens and keeping context focused. The gate supports both `Read` and `Edit` tools, uses `permissionDecision` deny with a rich timeline payload, and includes file-size thresholds and observation deduplication.

### Smart-Explore: 24 Language Support
The `smart-explore` skill now supports **24 programming languages** via tree-sitter AST parsing: TypeScript, JavaScript, Python, Rust, Go, Java, C, C++, C#, Ruby, PHP, Swift, Kotlin, Scala, Bash, CSS, SCSS, HTML, Lua, Haskell, Elixir, Zig, TOML, and YAML. User-installable grammars with `--legacy-peer-deps` support for tree-sitter version conflicts.

### Platform Source Isolation
Claude and Codex sessions are now fully isolated with `platform_source` column on `sdk_sessions`. Each platform gets its own session namespace, preventing cross-contamination between different AI coding tools. Normalized at route boundaries for consistent behavior.

### Codex & OpenClaw Support
- Codex plugin manifest added for marketplace discoverability
- OpenClaw: `workerHost` config for Docker deployments
- OpenClaw: handle stale `plugins.allow` and non-interactive TTY in installer

## New Features

- **File-read decision gate** — blocks redundant file reads with observation timeline injection (#1564, #1629, #1641)
- **24-language smart-explore** — AST-based code exploration across all major languages
- **Platform source isolation** — Claude/Codex session namespacing with DB migration
- **CLAUDE.local.md support** — `CLAUDE_MEM_FOLDER_USE_LOCAL_MD` setting for writing to local-only config
- **OpenClaw workerHost** — Docker deployment support for OpenClaw plugin
- **Codex plugin manifest** — discoverability in Codex marketplace
- **File-size threshold** — skip file-read gating for small files
- **Observation deduplication** — prevent duplicate observations in timeline gate

## Bug Fixes

### Worker & Startup
- Fix worker startup crash with missing observation columns (#1641)
- Fix SessionStart hooks failing on cold start due to worker race condition
- Fix worker daemon being killed by its own hooks (#1490)
- Fail worker-start hook if worker never becomes healthy
- Fix readiness timeout logging on reused-worker path (#1491)
- Remove dead `USER_MESSAGE_ONLY` exit code that caused SessionStart hook errors
- Decouple MCP health from loopback self-check

### Data Integrity
- Fix migration version conflict: `addSessionPlatformSourceColumn` now correctly uses v25
- Add migration for `generated_by_model` and `relevance_count` columns
- Wire `generated_by_model` into observation write path
- Use null-byte delimiter in observation content hash to prevent collisions
- Persist session completion to database in `completeByDbId` (#1532)
- Handle bare path strings in `files_modified`/`files_read` columns (#1359)
- Guard `json_each()` calls against legacy bare-path rows
- Deduplicate session init to prevent multiple prompt records

### Security
- Prevent shell injection in summary workflow (#1285)
- Sanitize observation titles in file-context deny reason (strip newlines, collapse whitespace)
- Normalize `platformSource` at route boundary to prevent filter inconsistencies
- Escape `filePath` in recovery hints to prevent malformed output
- Address path safety, SQL injection, and gate scoping in file-read hook

### Windows
- Fix `isMainModule` CJS branch failure on Bun — add `CLAUDE_MEM_MANAGED` fallback
- Use `cmd /c` to execute `bun.cmd` on Windows
- Prefer `bun.cmd` over bun shell script on Windows
- Add `shell: true` on Windows to spawn bun from npm

### Cross-Platform
- Replace GNU `sort -V` with POSIX-portable version sort
- Resolve `node not found` on nvm/homebrew installations
- Resolve hook failures when `CLAUDE_PLUGIN_ROOT` is not injected (#1533)
- Fix bun-runner signal exit handling — scope to `start` subcommand only
- Guard `/stream` SSE endpoint with 503 before DB initialization
- Provide empty JSON fallback when stdin is not piped (#1560)

### Parser & Content
- Strip `<persisted-output>` tags from memory
- Strip `<system-reminder>` tags from persisted memory and DRY up regex
- Skip `parseSummary` false positives with no sub-tags (#1360)
- Handle bare filenames in `regenerate-claude-md.ts` (#1514)
- Handle bare filenames in `path-utils.ts isDirectChild`
- Handle single-quoted paths and dangling var edge case
- Strip hardcoded `__dirname`/`__filename` from bundled CJS output
- Add PHP grammar support to smart-file-read parser (#1617)

### Installer & Config
- Make post-install allowlist write guaranteed
- Harden plugin manifest sync script
- Fix `expand ~` to home directory before project resolution
- Update default model from `claude-sonnet-4-5` to `claude-sonnet-4-6` (#1390)
- Fix Gemini conversation history truncation to prevent O(N²) token cost growth

## Refactoring

- Rename formatters to `AgentFormatter`/`HumanFormatter` for semantic clarity

---

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v11.0.1...v12.0.0

## [11.0.1] - 2026-04-06

**Patch release** — Changes `CLAUDE_MEM_SEMANTIC_INJECT` default from `true` to `false`.

### What changed
- Per-prompt Chroma vector search on `UserPromptSubmit` is now **opt-in** rather than opt-out
- Reduces latency and context noise for users who haven't explicitly enabled it
- Users can re-enable via `CLAUDE_MEM_SEMANTIC_INJECT=true` in `~/.claude-mem/settings.json`

### Why
The semantic inject fires on every prompt and often surfaces tangentially related observations. A more precise file-context approach (PreToolUse timeline gate) is in development as a replacement.

## [11.0.0] - 2026-04-05

## claude-mem v11.0.0

**4 releases today** · 21 commits · 6,051 insertions · 34 files changed

### Features

#### Semantic Context Injection (#1568)
Every `UserPromptSubmit` now queries ChromaDB for the top-N most relevant past observations and injects them as context. Replaces recency-based "last N observations" with relevance-based semantic search. Survives `/clear`, skips trivial prompts (<20 chars), and degrades gracefully when Chroma is unavailable.

#### Tier Routing by Queue Complexity
The SDK agent now inspects pending queue complexity before selecting a model. Simple tool-only queues (Read, Glob, Grep) route to Haiku; mixed/complex queues use the default model. Production result: **~52% cost reduction** on SDK agent usage with quality indistinguishable from Sonnet. Includes a new `observation_feedback` table for future Thompson Sampling optimization.

#### Multi-Machine Observation Sync (#1570)
New `claude-mem-sync` CLI with `push`, `pull`, `sync`, and `status` commands. Bidirectional sync of observations and session summaries between machines via SSH/SCP with deduplication by `(created_at, title)`. Tested syncing 3,400+ observations between two physical servers — a session on the remote machine used transferred memory to deliver a real feature PR.

#### Orphaned Message Drain (#1567)
When `deleteSession()` aborts the SDK agent via SIGTERM, pending messages are now marked abandoned instead of remaining in `pending` status forever. Production evidence: 15 orphaned messages found before fix → 0 orphaned messages over 23 days after fix.

### Bug Fixes

#### Installer Regression Fixed (v10.7.0 → v10.7.1)
The install simplification in v10.7.0 over-applied scope — it replaced the entire `runInstallCommand` with just two `claude` CLI commands, gutting the interactive IDE multi-select, `--ide` flag, and all 13 IDE-specific setup dispatchers. v10.7.1 restores the full installer for all non-Claude-Code IDEs while keeping the native plugin delegation for Claude Code.

#### 3 Upstream Production Bugs (#1566)
Found via analysis of 543K log lines over 17 days across two servers:
- **summarize.ts**: Skip summary when transcript has no assistant message (was causing ~30 errors/day)
- **ChromaSync.ts**: Fallback to `chroma_update_documents` when add fails with "IDs already exist"
- **HealthMonitor.ts**: Replace HTTP-based port check with atomic socket bind (eliminates TOCTOU race on simultaneous session starts)

#### Other Fixes
- Concept-type cleanup log downgraded from error to debug (reduces log noise)

### Breaking Change

**Strict Observer Response Contract** — The memory agent can no longer return prose-style skip responses like "Skipping — no substantive tool executions." `buildObservationPrompt` now requires `<observation>` XML blocks or an empty response. `ResponseProcessor` warns when non-XML content is received. This prevents silent data loss from the observer deciding on its own that tool output isn't worth recording.

### Community

Features in this release were contributed by **Alessandro Costa** ([@alessandropcostabr](https://github.com/alessandropcostabr)) — semantic injection, tier routing, multi-machine sync, orphan drain, and the 3-bug production fix. All PRs include production data from real multi-server deployments.

### Release History

This release consolidates v10.7.0 through v11.0.0, all shipped on April 4, 2026. For the full v10.x era (267 commits, 39 releases), see [v10.7.0](https://github.com/thedotmack/claude-mem/releases/tag/v10.7.0) and earlier.

## [10.7.2] - 2026-04-05

## Bug Fix

- **fix**: Downgrade concept-type cleanup log from error to debug (#1606) — reduces noise in logs by treating routine concept-type cleanup as debug-level rather than error-level logging.

## [10.7.1] - 2026-04-05

## Bug Fix

**Restore full interactive installer** — the install simplification in v10.7.0 (commit 21b10b46) over-applied scope and replaced the entire `runInstallCommand` with just two `claude` CLI commands. This gutted the interactive IDE multi-select, `--ide` flag, and all 13 IDE-specific setup dispatchers.

### What changed
- **Claude Code**: now uses native `claude plugin marketplace add` + `claude plugin install` (the intended simplification)
- **All other IDEs** (Gemini CLI, OpenCode, Windsurf, OpenClaw, Codex CLI, Copilot CLI, Antigravity, Goose, Crush, Roo Code, Warp): full installer flow restored — file copy, marketplace registration, interactive multi-select via `@clack/prompts`, and IDE-specific setup
- `--ide <id>` flag works again for direct IDE targeting

## [10.7.0] - 2026-04-04

## What's New

### Simplified Installation
- Install command now delegates to native Claude Code plugin system: `claude plugin marketplace add thedotmack/claude-mem && claude plugin install claude-mem`
- Reduced install.ts from 536 lines to 36 lines

### Multi-IDE Support (NPX CLI)
- Gemini CLI hooks installer with lifecycle event mapping
- Windsurf hooks installer with project registry and context injection
- OpenCode plugin installer with AGENTS.md context injection
- OpenClaw plugin installer
- Codex CLI transcript watcher integration
- MCP factory pattern for Copilot CLI, Antigravity, Goose, Crush, Roo Code, Warp

### Uninstall Improvements
- Worker shutdown now waits for process exit before file deletion
- IDE-specific hooks and config are cleaned up during uninstall

### Bug Fixes
- Fixed bundle path resolution using `import.meta.url` instead of `process.cwd()`
- Fixed Windsurf registry key collision for same-named workspace directories
- AGENTS.md injection failures now logged instead of silently swallowed
- Session tracking Map capped at 1000 entries to prevent memory leaks
- Fixed double-shebang in NPX CLI bundle
- Fixed corrupt JSON handling in Gemini CLI status command

### Other
- Restored version-bump skill for future releases
- Added IDE context files for Windsurf, Warp, Copilot, and agent rules

## [10.6.3] - 2026-03-29

### Bug Fixes

- **Fix MCP server crash**: Removed erroneous `import.meta.url` ESM-compat banner from CJS files that caused Node.js startup failures
- **Fix 7 critical bugs** affecting all non-dev-machine users and Windows:
  - Hook registration paths corrected for plugin distribution
  - Worker service spawn handling hardened for Windows
  - Environment sanitization for cross-platform compatibility
  - ProcessManager Windows spawn catch block improvements
  - SessionEnd inline hook exemption in regression tests
  - `summarize.ts` warning log now includes `sessionId` for triage
- **CodeRabbit review feedback** addressed from PR #1518

### Improvements

- **Gemini CLI integration**: Strip ANSI color codes from timeline display, provide markdown fallback

### Files Changed

- `plugin/hooks/hooks.json`
- `plugin/scripts/mcp-server.cjs`
- `plugin/scripts/worker-service.cjs`
- `scripts/build-hooks.js`
- `src/cli/handlers/summarize.ts`
- `src/services/infrastructure/ProcessManager.ts`
- `src/services/worker-service.ts`
- `src/supervisor/env-sanitizer.ts`
- `tests/infrastructure/plugin-distribution.test.ts`
- `tests/supervisor/env-sanitizer.test.ts`

## [10.6.2] - 2026-03-21

## fix: Activity spinner stuck spinning forever

The viewer UI activity spinner would spin indefinitely because `isAnySessionProcessing()` queried all pending/processing messages in the database globally — including orphaned messages from dead sessions that no generator would ever process. These orphans caused `isProcessing=true` forever.

### Changes

- Scoped `isAnySessionProcessing()` and `hasPendingMessages()` to only check sessions in the active in-memory Map, so orphaned DB messages no longer affect the spinner
- Added `terminateSession()` method enforcing a restart-or-terminate invariant — every generator exit must either restart or fully clean up
- Fixed 3 zombie paths in the `.finally()` handler that previously left sessions alive in memory with no generator running
- Fixed idle-timeout race condition where fresh messages arriving between idle abort and cleanup could be silently dropped
- Removed redundant bare `isProcessing: true` broadcast and eliminated double-iteration in `broadcastProcessingStatus()`
- Replaced inline `require()` with proper accessor via `sessionManager.getPendingMessageStore()`
- Added 8 regression tests for session termination invariant

## [10.6.1] - 2026-03-18

### New Features
- **Timeline Report Skill** — New `/timeline-report` skill generates narrative "Journey Into [Project]" reports from claude-mem's development history with token-aware economics
- **Git Worktree Detection** — Timeline report automatically detects git worktrees and uses parent project as data source
- **Compressed Context Output** — Markdown context injection compressed ~53% (tables → compact flat lines), reducing token overhead in session starts
- **Full Observation Fetch** — Added `full=true` parameter to `/api/context/inject` for fetching all observations

### Improvements
- Split `TimelineRenderer` into separate markdown/color rendering paths
- Fixed timestamp ditto marker leaking across session summary boundaries

### Security
- Removed arbitrary file write vulnerability (`dump_to_file` parameter)

## [10.6.0] - 2026-03-18

## OpenClaw: System prompt context injection

The OpenClaw plugin no longer writes to `MEMORY.md`. Instead, it injects the observation timeline into each agent's system prompt via the `before_prompt_build` hook using `appendSystemContext`. This keeps `MEMORY.md` under the agent's control for curated long-term memory. Context is cached for 60 seconds per project.

## New `syncMemoryFileExclude` config

Exclude specific agent IDs from automatic context injection (e.g., `["snarf", "debugger"]`). Observations are still recorded for excluded agents — only the context injection is skipped.

## Fix: UI settings now preserve falsy values

The viewer settings hook used `||` instead of `??`, which silently replaced backend values like `'0'`, `'false'`, and `''` with UI defaults. Fixed with nullish coalescing. Frontend defaults now aligned with backend `SettingsDefaultsManager`.

## Documentation

- Updated `openclaw-integration.mdx` and `openclaw/SKILL.md` to reflect system prompt injection behavior
- Fixed "prompt injection" → "context injection" terminology to avoid confusion with the OWASP security term

## [10.5.6] - 2026-03-16

## Patch: Process Supervisor Hardening & Logging Cleanup

### Fixes
- **Downgrade HTTP request/response logging from INFO to DEBUG** — eliminates noisy per-request log spam from the viewer UI polling
- **Fix `isPidAlive(0)` returning true** — PID 0 is the kernel scheduler, not a valid child process
- **Fix signal handler race condition** — added `shutdownInitiated` flag to prevent duplicate shutdown cascades when signals arrive before `stopPromise` is set
- **Remove unused `dataDir` parameter** from `ShutdownCascadeOptions`
- **Export and reuse env sanitizer constants** — `Server.ts` now imports `ENV_PREFIXES`/`ENV_EXACT_MATCHES` from `env-sanitizer.ts` instead of duplicating them
- **Rename `zombiePidFiles` to `deadProcessPids`** — now returns actual PID array instead of a boolean
- **Use `buildWorkerUrl` helper** in `workerHttpRequest` instead of inline URL construction
- **Remove unused `getWorkerPort` imports** from observation and session-init handlers
- **Upgrade `reapSession` failure log** from debug to warn level
- **Clean up `.gitignore`** — remove stale `~*/`, `http*/`, `https*/` patterns and duplicate `datasets/` entry

### Tests
- Rewrote supervisor index tests to use temp directories instead of relying on real `~/.claude-mem/worker.pid`
- Added deterministic test cases for missing, invalid, stale, and alive PID file states
- Removed unused `dataDir` from shutdown test fixtures

## [10.5.5] - 2026-03-09

### Bug Fix

- **Fixed empty context queries after mode switching**: Switching from a non-code mode (e.g., law-study) back to code mode left stale observation type/concept filters in `settings.json`, causing all context queries to return empty results. All modes now read types/concepts from their mode JSON definition uniformly.

### Cleanup

- Removed dead `CLAUDE_MEM_CONTEXT_OBSERVATION_TYPES` and `CLAUDE_MEM_CONTEXT_OBSERVATION_CONCEPTS` settings constants
- Deleted `src/constants/observation-metadata.ts` (no longer needed)
- Removed observation type/concept filter UI controls from the viewer's Context Settings modal

## [10.5.4] - 2026-03-09

## Bug Fixes

- **fix: restore modes to correct location** — All modes (`code`, code language variants, `email-investigation`) were erroneously moved from `plugin/modes/` to `plugin/hooks/modes/` during the v10.5.3 release, breaking mode loading. This patch restores them to `plugin/modes/` where they belong.

## [10.5.3] - 2026-03-09

## What's New

### Law Study Mode

Adds `law-study` — a purpose-built claude-mem mode for law students.

**Observation Types:**
- **Case Holding** — 2-3 sentence brief with extracted legal rule
- **Issue Pattern** — exam trigger or fact pattern that signals a legal issue
- **Prof Framework** — professor's analytical lens and emphasis for a topic
- **Doctrine / Rule** — legal test or standard synthesized from cases/statutes
- **Argument Structure** — legal argument or counter-argument worked through analytically
- **Cross-Case Connection** — insight linking cases or doctrines to reveal a deeper principle

**Concepts (cross-cutting tags):**
`exam-relevant` · `minority-position` · `gotcha` · `unsettled-law` · `policy-rationale` · `course-theme`

**Chill Variant** — `law-study--chill` records only high-signal items: issue patterns, gotchas, and professor frameworks. Skips routine case holdings unless the result is counterintuitive.

**CLAUDE.md Template** — `law-study-CLAUDE.md` is a drop-in template for any law study project directory. It configures Claude as a Socratic legal study partner: precise case briefs, critical document analysis, issue spotting, and doctrine synthesis — without writing exam answers for the student.

Activate with: `/mode law-study` or `/mode law-study--chill`

## [10.5.2] - 2026-02-26

## Smart Explore Benchmark Docs & Skill Update

### Documentation
- Published smart-explore benchmark report to public docs — full A/B comparison with methodology, raw data tables, quality assessment, and decision framework
- Added benchmark report to docs.json navigation under Best Practices

### Smart Explore Skill
- Updated token economics with benchmark-accurate data (11-18x savings on exploration, 4-8x on file understanding)
- Added "map first" core principle as decision heuristic for tool selection
- Added AST completeness guarantee to smart_unfold documentation (never truncates, unlike Explore agents)
- Added Explore agent escalation guidance for multi-file synthesis tasks
- Updated smart_unfold token range from ~1-7k to ~400-2,100 based on measurements
- Updated Explore agent token range from ~20-40k to ~39-59k based on measurements

## [10.5.1] - 2026-02-26

### Bug Fix

- Restored hooks.json to pre-smart-explore configuration (re-adds Setup hook, separate worker start command, PostToolUse matcher)

## [10.5.0] - 2026-02-26

## Smart Explore: AST-Powered Code Navigation

This release introduces **Smart Explore**, a token-optimized structural code search system built on tree-sitter AST parsing. It applies the same progressive disclosure pattern used in human-readable code outlines — but programmatically, for AI agents.

### Why This Matters

The standard exploration cycle (Glob → Grep → Read) forces agents to consume entire files to understand code structure. A typical 800-line file costs ~12,000 tokens to read. Smart Explore replaces this with a 3-layer progressive disclosure workflow that delivers the same understanding at **6-12x lower token cost**.

### 3 New MCP Tools

- **`smart_search`** — Walks directories, parses all code files via tree-sitter, and returns ranked symbols with signatures and line numbers. Replaces the Glob → Grep discovery cycle in a single call (~2-6k tokens).
- **`smart_outline`** — Returns the complete structural skeleton of a file: all functions, classes, methods, properties, imports (~1-2k tokens vs ~12k for a full Read).
- **`smart_unfold`** — Expands a single symbol to its full source code including JSDoc, decorators, and implementation (~1-7k tokens).

### Token Economics

| Approach | Tokens | Savings |
|----------|--------|---------|
| smart_outline + smart_unfold | ~3,100 | 8x vs Read |
| smart_search (cross-file) | ~2,000-6,000 | 6-12x vs Explore agent |
| Read (full file) | ~12,000+ | baseline |
| Explore agent | ~20,000-40,000 | baseline |

### Language Support

10 languages via tree-sitter grammars: TypeScript, JavaScript, Python, Rust, Go, Java, C, C++, Ruby, PHP.

### Other Changes

- Simplified hooks configuration
- Removed legacy setup.sh script
- Security fix: replaced `execSync` with `execFileSync` to prevent command injection in file path handling

## [10.4.4] - 2026-02-26

## Fix

- **Remove `save_observation` from MCP tool surface** — This tool was exposed as an MCP tool available to Claude, but it's an internal API-only feature. Removing it from the MCP server prevents unintended tool invocation and keeps the tool surface clean.

## [10.4.3] - 2026-02-25

## Bug Fixes

- **Fix PostToolUse hook crashes and 5-second latency (#1220)**: Added missing `break` statements to all 7 switch cases in `worker-service.ts` preventing fall-through execution, added `.catch()` on `main()` to handle unhandled promise rejections, and removed redundant `start` commands from hook groups that triggered the 5-second `collectStdin()` timeout
- **Fix CLAUDE_PLUGIN_ROOT fallback for Stop hooks (#1215)**: Added POSIX shell-level `CLAUDE_PLUGIN_ROOT` fallback in `hooks.json` for environments where the variable isn't injected, added script-level self-resolution via `import.meta.url` in `bun-runner.js`, and regression test added in `plugin-distribution.test.ts`

## Maintenance

- Synced all version files (plugin.json was stuck at 10.4.0)

## [10.4.2] - 2026-02-25

## Bug Fixes

- **Fix PostToolUse hook crashes and 5-second latency (#1220)**: Added missing `break` statements to all 7 switch cases in `worker-service.ts` preventing fall-through execution, added `.catch()` on `main()` to handle unhandled promise rejections, and removed redundant `start` commands from hook groups that triggered the 5-second `collectStdin()` timeout
- **Fix CLAUDE_PLUGIN_ROOT fallback for Stop hooks (#1215)**: Added POSIX shell-level `CLAUDE_PLUGIN_ROOT` fallback in `hooks.json` for environments where the variable isn't injected, added script-level self-resolution via `import.meta.url` in `bun-runner.js`, and regression test added in `plugin-distribution.test.ts`
- **Sync plugin.json version**: Fixed `plugin.json` being stuck at 10.4.0 while other version files were at 10.4.1

## [10.4.1] - 2026-02-24

### Refactor
- **Skills Conversion**: Converted `/make-plan` and `/do` commands into first-class skills in `plugin/skills/`.
- **Organization**: Centralized planning and execution instructions alongside `mem-search`.
- **Compatibility**: Added symlinks for `openclaw/skills/` to ensure seamless integration with OpenClaw.

### Chore
- **Version Bump**: Aligned all package and plugin manifests to v10.4.1.

## [10.4.0] - 2026-02-24

Massive reliability release: 30+ root-cause bug fixes across 10 triage phases, plus new features for agent attribution, Chroma control, and broader platform support.

### New Features

- **Session custom titles** — Agents can now set `custom_title` on sessions for attribution (migration 23, new endpoint)
- **Chroma toggle** — `CLAUDE_MEM_CHROMA_ENABLED` setting allows SQLite-only fallback mode (#707)
- **Plugin disabled state** — Early exit check in all hook entry points when plugin is disabled (#781)
- **Context re-injection guard** — `contextInjected` session flag prevents re-injecting context on every UserPromptSubmit turn (#1079)

### Bug Fixes

#### Data Integrity
- SHA-256 content-hash deduplication on observation INSERT (migration 22 with backfill + index)
- Project name collision fix: `getCurrentProjectName()` now returns `parent/basename`
- Empty project string guard with cwd-derived fallback
- Stuck `isProcessing` reset: pending work older than 5 minutes auto-clears

#### ChromaDB
- Python version pinning in uvx args for both local and remote mode (#1196, #1206, #1208)
- Windows backslash-to-forward-slash path conversion for `--data-dir` (#1199)
- Metadata sanitization: filter null/undefined/empty values in `addDocuments()` (#1183, #1188)
- Transport error auto-reconnect in `callTool()` (#1162)
- Stale transport retry with transparent reconnect (#1131)

#### Hook Lifecycle
- Suppress `process.stderr.write` in `hookCommand()` to prevent diagnostic output showing as error UI (#1181)
- Route all `console.error()` through logger instead of stderr
- Verified all 7 handlers return `suppressOutput: true` (#598, #784)

#### Worker Lifecycle
- PID file mtime guard prevents concurrent restart storms (#1145)
- `getInstalledPluginVersion()` ENOENT/EBUSY handling (#1042)

#### SQLite Migrations
- Schema initialization always creates core tables via `CREATE TABLE IF NOT EXISTS`
- Migrations 5-7 check actual DB state instead of version tracking (fixes version collision between old/new migration systems, #979)
- Crash-safe temp table rebuilds

#### Platform Support
- **Windows**: `cmd.exe /c` uvx spawn, PowerShell `$_` elimination with WQL filtering, `windowsHide: true`, FTS5 runtime probe with fallback (#1190, #1192, #1199, #1024, #1062, #1048, #791)
- **Cursor IDE**: Adapter field fallbacks, tolerant session-init validation (#838, #1049)
- **Codex CLI**: `session_id` fallbacks, unknown platform tolerance, undefined guard (#744)

#### API & Infrastructure
- `/api/logs` OOM fix: tail-read replaces full-file `readFileSync` (64KB expanding chunks, 10MB cap, #1203)
- CORS: explicit methods and allowedHeaders (#1029)
- MCP type coercion for batch endpoints: string-to-array for `ids` and `memorySessionIds`
- Defensive observation error handling returns 200 on recoverable errors instead of 500
- `.git/` directory write guard on all 4 CLAUDE.md/AGENTS.md write sites (#1165)

#### Stale AbortController Fix
- `lastGeneratorActivity` timestamp tracking with 30s timeout (#1099)
- Stale generator detection + abort + restart in `ensureGeneratorRunning`
- `AbortSignal.timeout(30000)` in `deleteSession` prevents indefinite hang

### Installation
- `resolveRoot()` replaces hardcoded marketplace path using `CLAUDE_PLUGIN_ROOT` env var (#1128, #1166)
- `installCLI()` path correction and `verifyCriticalModules()` post-install check
- Build-time distribution verification for skills, hooks, and plugin manifest (#1187)

### Testing
- 50+ new tests across hook lifecycle, context re-injection, plugin distribution, migration runner, data integrity, stale abort controller, logs tail-read, CORS, MCP type coercion, and smart-install
- 68 files changed, ~4200 insertions, ~900 deletions

## [10.3.3] - 2026-02-23

### Bug Fixes

- Fixed session context footer to reference the claude-mem skill instead of MCP search tools for accessing memories

## [10.3.2] - 2026-02-23

## Bug Fixes

- **Worker startup readiness**: Worker startup hook now waits for full DB/search readiness before proceeding, fixing the race condition where hooks would fire before the worker was initialized on first start (#1210)
- **MCP tool naming**: Renamed `save_memory` to `save_observation` for consistency with the observation-based data model (#1210)
- **MCP search instructions**: Updated MCP server tool descriptions to accurately reflect the 3-layer search workflow (#1210)
- **Installer hosting**: Serve installer JS from install.cmem.ai instead of GitHub raw URLs for reliability
- **Installer routing**: Added rewrite rule so install.cmem.ai root path correctly serves the install script
- **Installer build**: Added compiled installer dist so CLI installation works out of the box

## [10.3.1] - 2026-02-19

## Fix: Prevent Duplicate Worker Daemons and Zombie Processes

Three root causes of chroma-mcp timeouts identified and fixed:

### PID-based daemon guard
Exit immediately on startup if PID file points to a live process. Prevents the race condition where hooks firing simultaneously could start multiple daemons before either wrote a PID file.

### Port-based daemon guard
Exit if port 37777 is already bound — runs before WorkerService constructor registers keepalive signal handlers that previously prevented exit on EADDRINUSE.

### Guaranteed process.exit() after HTTP shutdown
HTTP shutdown (POST /api/admin/shutdown) now calls `process.exit(0)` in a `try/finally` block. Previously, zombie workers stayed alive after shutdown, and background tasks reconnected to chroma-mcp, spawning duplicate subprocesses contending for the same data directory.

## [10.3.0] - 2026-02-18

## Replace WASM Embeddings with Persistent chroma-mcp MCP Connection

### Highlights

- **New: ChromaMcpManager** — Singleton stdio MCP client communicating with chroma-mcp via `uvx`, replacing the previous ChromaServerManager (`npx chroma run` + `chromadb` npm + ONNX/WASM)
- **Eliminates native binary issues** — No more segfaults, WASM embedding failures, or cross-platform install headaches
- **Graceful subprocess lifecycle** — Wired into GracefulShutdown for clean teardown; zombie process prevention with kill-on-failure and stale `onclose` handler guards
- **Connection backoff** — 10-second reconnect backoff prevents chroma-mcp spawn storms
- **SQL injection guards** — Added parameterization to ChromaSync ID exclusion queries
- **Simplified ChromaSync** — Reduced complexity by delegating embedding concerns to chroma-mcp

### Breaking Changes

None — backward compatible. ChromaDB data is preserved; only the connection mechanism changed.

### Files Changed

- `src/services/sync/ChromaMcpManager.ts` (new) — MCP client singleton
- `src/services/sync/ChromaServerManager.ts` (deleted) — Old WASM/native approach
- `src/services/sync/ChromaSync.ts` — Simplified to use MCP client
- `src/services/worker-service.ts` — Updated startup sequence
- `src/services/infrastructure/GracefulShutdown.ts` — Subprocess cleanup integration

## [10.2.6] - 2026-02-18

## Bug Fixes

### Zombie Process Prevention (#1168, #1175)

Observer Claude CLI subprocesses were accumulating as zombies — processes that never exited after their session ended, causing massive resource leaks on long-running systems.

**Root cause:** When observer sessions ended (via idle timeout, abort, or error), the spawned Claude CLI subprocesses were not being reliably killed. The existing `ensureProcessExit()` in `SDKAgent` only covered the happy path; sessions terminated through `SessionRoutes` or `worker-service` bypassed process cleanup entirely.

**Fix — dual-layer approach:**

1. **Immediate cleanup:** Added `ensureProcessExit()` calls to the `finally` blocks in both `SessionRoutes.ts` and `worker-service.ts`, ensuring every session exit path kills its subprocess
2. **Periodic reaping:** Added `reapStaleSessions()` to `SessionManager` — a background interval that scans `~/.claude-mem/observer-sessions/` for stale PID files, verifies the process is still running, and kills any orphans with SIGKILL escalation

This ensures no observer subprocess survives beyond its session lifetime, even in crash scenarios.

## [10.2.5] - 2026-02-18

### Bug Fixes

- **Self-healing message queue**: Renamed `claimAndDelete` → `claimNextMessage` with atomic self-healing — automatically resets stale processing messages (>60s) back to pending before claiming, eliminating stuck messages from generator crashes without external timers
- **Removed redundant idle-timeout reset**: The `resetStaleProcessingMessages()` call during idle timeout in worker-service was removed (startup reset kept), since the atomic self-healing in `claimNextMessage` now handles recovery inline
- **TypeScript diagnostic fix**: Added `QUEUE` to logger `Component` type

### Tests

- 5 new tests for self-healing behavior (stuck recovery, active protection, atomicity, empty queue, session isolation)
- 1 new integration test for stuck recovery in zombie-prevention suite
- All existing queue tests updated for renamed method

## [10.2.4] - 2026-02-18

## Chroma Vector DB Backfill Fix

Fixes the Chroma backfill system to correctly sync all SQLite observations into the vector database on worker startup.

### Bug Fixes

- **Backfill all projects on startup** — `backfillAllProjects()` now runs on worker startup, iterating all projects in SQLite and syncing missing observations to Chroma. Previously `ensureBackfilled()` existed but was never called, leaving Chroma with incomplete data after cache clears.

- **Fixed critical collection routing bug** — Backfill now uses the shared `cm__claude-mem` collection (matching how DatabaseManager and SearchManager operate) instead of creating per-project orphan collections that no search path reads from.

- **Hardened collection name sanitization** — Project names with special characters (e.g., "YC Stuff") are sanitized for Chroma's naming constraints, including stripping trailing non-alphanumeric characters.

- **Eliminated shared mutable state** — `ensureBackfilled()` and `getExistingChromaIds()` now accept project as a parameter instead of mutating instance state, keeping a single Chroma connection while avoiding fragile property mutation across iterations.

- **Chroma readiness guard** — Backfill waits for Chroma server readiness before running, preventing spurious error logs when Chroma fails to start.

### Changed Files

- `src/services/sync/ChromaSync.ts` — Core backfill logic, sanitization, parameter passing
- `src/services/worker-service.ts` — Startup backfill trigger + readiness guard
- `src/utils/logger.ts` — Added `CHROMA_SYNC` log component

## [10.2.3] - 2026-02-17

## Fix Chroma ONNX Model Cache Corruption

Addresses the persistent embedding pipeline failures reported across #1104, #1105, #1110, and subsequent sessions. Three root causes identified and fixed:

### Changes

- **Removed nuclear `bun pm cache rm`** from both `smart-install.js` and `sync-marketplace.cjs`. This was added in v10.2.2 for the now-removed sharp dependency but destroyed all cached packages, breaking the ONNX resolution chain.
- **Added `bun install` in plugin cache directory** after marketplace sync. The cache directory had a `package.json` with `@chroma-core/default-embed` as a dependency but never ran install, so the worker couldn't resolve it at runtime.
- **Moved HuggingFace model cache to `~/.claude-mem/models/`** outside `node_modules`. The ~23MB ONNX model was stored inside `node_modules/@huggingface/transformers/.cache/`, so any reinstall or cache clear corrupted it.
- **Added self-healing retry** for Protobuf parsing failures. If the downloaded model is corrupted, the cache is cleared and re-downloaded automatically on next use.

### Files Changed

- `scripts/smart-install.js` — removed `bun pm cache rm`
- `scripts/sync-marketplace.cjs` — removed `bun pm cache rm`, added `bun install` in cache dir
- `src/services/sync/ChromaSync.ts` — moved model cache, added corruption recovery

## [10.2.2] - 2026-02-17

## Bug Fixes

- **Removed `node-addon-api` dev dependency** — was only needed for `sharp`, which was already removed in v10.2.1
- **Simplified native module cache clearing** in `smart-install.js` and `sync-marketplace.cjs` — replaced targeted `@img/sharp` directory deletion and lockfile removal with `bun pm cache rm`
- Reduced ~30 lines of brittle file system manipulation to a clean Bun CLI command

## [10.2.1] - 2026-02-16

## Bug Fixes

- **Bun install & sharp native modules**: Fixed stale native module cache issues on Bun updates, added `node-addon-api` as a dev dependency required by sharp (#1140)
- **PendingMessageStore consolidation**: Deduplicated PendingMessageStore initialization in worker-service; added session-scoped filtering to `resetStaleProcessingMessages` to prevent cross-session message resets (#1140)
- **Gemini empty response handling**: Fixed silent message deletion when Gemini returns empty summary responses — now logs a warning and preserves the original message (#1138)
- **Idle timeout session scoping**: Fixed idle timeout handler to only reset messages for the timed-out session instead of globally resetting all sessions (#1138)
- **Shell injection in sync-marketplace**: Replaced `execSync` with `spawnSync` for rsync calls to eliminate command injection via gitignore patterns (#1138)
- **Sharp cache invalidation**: Added cache clearing for sharp's native bindings when Bun version changes (#1138)
- **Marketplace install**: Switched marketplace sync from npm to bun for package installation consistency (#1140)

## [10.1.0] - 2026-02-16

## SessionStart System Message & Cleaner Defaults

### New Features

- **SessionStart `systemMessage` support** — Hooks can now display user-visible ANSI-colored messages directly in the CLI via a new `systemMessage` field on `HookResult`. The SessionStart hook uses this to render a colored timeline summary (separate from the markdown context injected for Claude), giving users an at-a-glance view of recent activity every time they start a session.

- **"View Observations Live" link** — Each session start now appends a clickable `http://localhost:{port}` URL so users can jump straight to the live observation viewer.

### Performance

- **Truly parallel context fetching** — The SessionStart handler now uses `Promise.all` to fetch both the markdown context (for Claude) and the ANSI-colored timeline (for user display) simultaneously, eliminating the serial fetch overhead.

### Defaults Changes

- **Cleaner out-of-box experience** — New installs now default to a streamlined context display:
  - Read tokens column: hidden (`CLAUDE_MEM_CONTEXT_SHOW_READ_TOKENS: false`)
  - Work tokens column: hidden (`CLAUDE_MEM_CONTEXT_SHOW_WORK_TOKENS: false`)
  - Savings amount: hidden (`CLAUDE_MEM_CONTEXT_SHOW_SAVINGS_AMOUNT: false`)
  - Full observation expansion: disabled (`CLAUDE_MEM_CONTEXT_FULL_COUNT: 0`)
  - Savings percentage remains visible by default

  Existing users are unaffected — your `~/.claude-mem/settings.json` overrides these defaults.

### Technical Details

- Added `systemMessage?: string` to `HookResult` interface (`src/cli/types.ts`)
- Claude Code adapter now forwards `systemMessage` in hook output (`src/cli/adapters/claude-code.ts`)
- Context handler refactored for parallel fetch with graceful fallback (`src/cli/handlers/context.ts`)
- Default settings tuned in `SettingsDefaultsManager` (`src/shared/SettingsDefaultsManager.ts`)

## [10.0.8] - 2026-02-16

## Bug Fixes

### Orphaned Subprocess Cleanup
- Add explicit subprocess cleanup after SDK query loop using existing `ProcessRegistry` infrastructure (`getProcessBySession` + `ensureProcessExit`), preventing orphaned Claude subprocesses from accumulating
- Closes #1010, #1089, #1090, #1068

### Chroma Binary Resolution
- Replace `npx chroma run` with absolute binary path resolution via `require.resolve`, falling back to `npx` with explicit `cwd` when the binary isn't found directly
- Closes #1120

### Cross-Platform Embedding Fix
- Remove `@chroma-core/default-embed` which pulled in `onnxruntime` + `sharp` native binaries that fail on many platforms
- Use WASM backend for Chroma embeddings, eliminating native binary compilation issues
- Closes #1104, #1105, #1110

## [10.0.7] - 2026-02-14

## Chroma HTTP Server Architecture

- **Persistent HTTP server**: Switched from in-process Chroma to a persistent HTTP server managed by the new `ChromaServerManager` for better reliability and performance
- **Local embeddings**: Added `DefaultEmbeddingFunction` for local vector embeddings — no external API required
- **Pinned chromadb v3.2.2**: Fixed compatibility with v2 API heartbeat endpoint
- **Server lifecycle improvements**: Addressed PR review feedback for proper start/stop/health check handling

## Bug Fixes

- Fixed SDK spawn failures and sharp native binary crashes
- Added `plugin.json` to root `.claude-plugin` directory for proper plugin structure
- Removed duplicate else block from merge artifact

## Infrastructure

- Added multi-tenancy support for claude-mem Pro
- Updated OpenClaw install URLs to `install.cmem.ai`
- Added Vercel deploy workflow for install scripts
- Added `.claude/plans` and `.claude/worktrees` to `.gitignore`

## [10.0.6] - 2026-02-13

## Bug Fixes

- **OpenClaw: Fix MEMORY.md project query mismatch** — `syncMemoryToWorkspace` now includes both the base project name and the agent-scoped project name (e.g., both "openclaw" and "openclaw-main") when querying for context injection, ensuring the correct observations are pulled into MEMORY.md.

- **OpenClaw: Add feed botToken support for Telegram** — Feeds can now configure a dedicated `botToken` for direct Telegram message delivery, bypassing the OpenClaw gateway channel. This fixes scenarios where the gateway bot token couldn't be used for feed messages.

## Other

- Changed OpenClaw plugin kind from "integration" to "memory" for accuracy.

## [10.0.5] - 2026-02-13

## OpenClaw Installer & Distribution

This release introduces the OpenClaw one-liner installer and fixes several OpenClaw plugin issues.

### New Features

- **OpenClaw Installer** (`openclaw/install.sh`): Full cross-platform installer script with `curl | bash` support
  - Platform detection (macOS, Linux, WSL)
  - Automatic dependency management (Bun, uv, Node.js)
  - Interactive AI provider setup with settings writer
  - OpenClaw gateway detection, plugin install, and memory slot configuration
  - Worker startup and health verification with rich diagnostics
  - TTY detection, `--provider`/`--api-key` CLI flags
  - Error recovery and upgrade handling for existing installations
  - jq/python3/node fallback chain for JSON config writing
- **Distribution readiness tests** (`openclaw/test-install.sh`): Comprehensive test suite for the installer
- **Enhanced `/api/health` endpoint**: Now returns version, uptime, workerPath, and AI status

### Bug Fixes

- Fix: use `event.prompt` instead of `ctx.sessionKey` for prompt storage in OpenClaw plugin
- Fix: detect both `openclaw` and `openclaw.mjs` binary names in gateway discovery
- Fix: pass file paths via env vars instead of bash interpolation in `node -e` calls
- Fix: handle stale plugin config that blocks OpenClaw CLI during reinstall
- Fix: remove stale memory slot reference during reinstall cleanup
- Fix: remove opinionated filters from OpenClaw plugin

## [10.0.4] - 2026-02-12

## Revert: v10.0.3 chroma-mcp spawn storm fix

v10.0.3 introduced regressions. This release reverts the codebase to the stable v10.0.2 state.

### What was reverted

- Connection mutex via promise memoization
- Pre-spawn process count guard
- Hardened `close()` with try-finally + Unix `pkill -P` fallback
- Count-based orphan reaper in `ProcessManager`
- Circuit breaker (3 failures → 60s cooldown)
- `etime`-based sorting for process guards

### Files restored to v10.0.2

- `src/services/sync/ChromaSync.ts`
- `src/services/infrastructure/GracefulShutdown.ts`
- `src/services/infrastructure/ProcessManager.ts`
- `src/services/worker-service.ts`
- `src/services/worker/ProcessRegistry.ts`
- `tests/infrastructure/process-manager.test.ts`
- `tests/integration/chroma-vector-sync.test.ts`

## [10.0.3] - 2026-02-11

## Fix: Prevent chroma-mcp spawn storm (PR #1065)

Fixes a critical bug where killing the worker daemon during active sessions caused **641 chroma-mcp Python processes** to spawn in ~5 minutes, consuming 75%+ CPU and ~64GB virtual memory.

### Root Cause

`ChromaSync.ensureConnection()` had no connection mutex. Concurrent fire-and-forget `syncObservation()` calls from multiple sessions raced through the check-then-act guard, each spawning a chroma-mcp subprocess via `StdioClientTransport`. Error-driven reconnection created a positive feedback loop.

### 5-Layer Defense

| Layer | Mechanism | Purpose |
|-------|-----------|---------|
| **0** | Connection mutex via promise memoization | Coalesces concurrent callers onto a single spawn attempt |
| **1** | Pre-spawn process count guard (`execFileSync('ps')`) | Kills excess chroma-mcp processes before spawning new ones |
| **2** | Hardened `close()` with try-finally + Unix `pkill -P` fallback | Guarantees state reset even on error, kills orphaned children |
| **3** | Count-based orphan reaper in `ProcessManager` | Kills by count (not age), catches spawn storms where all processes are young |
| **4** | Circuit breaker (3 failures → 60s cooldown) | Stops error-driven reconnection positive feedback loop |

### Additional Fix

- Process guards now use `etime`-based sorting instead of PID ordering for reliable age determination (PIDs wrap and don't guarantee ordering)

### Testing

- 16 new tests for mutex, circuit breaker, close() hardening, and count guard
- All tests pass (947 pass, 3 skip)

Closes #1063, closes #695. Relates to #1010, #707.

**Contributors:** @rodboev

## [10.0.2] - 2026-02-11

## Bug Fixes

- **Prevent daemon silent death from SIGHUP + unhandled errors** — Worker process could silently die when receiving SIGHUP signals or encountering unhandled errors, leaving hooks without a backend. Now properly handles these signals and prevents silent crashes.
- **Hook resilience and worker lifecycle improvements** — Comprehensive fixes for hook command error classification, addressing issues #957, #923, #984, #987, and #1042. Hooks now correctly distinguish between worker unavailability errors and other failures.
- **Clarify TypeError order dependency in error classifier** — Fixed error classification logic to properly handle TypeError ordering edge cases.

## New Features

- **Project-scoped statusline counter utility** — Added `statusline-counts.js` for tracking observation counts per project in the Claude Code status line.

## Internal

- Added test coverage for hook command error classification and process manager
- Worker service and MCP server lifecycle improvements
- Process manager enhancements for better cross-platform stability

### Contributors
- @rodboev — Hook resilience and worker lifecycle fixes (PR #1056)

## [10.0.1] - 2026-02-11

## What's Changed

### OpenClaw Observation Feed
- Enabled SSE observation feed for OpenClaw agent sessions, allowing real-time streaming of observations to connected OpenClaw clients
- Fixed `ObservationSSEPayload.project` type to be nullable, preventing type errors when project context is unavailable
- Added `EnvManager` support for OpenClaw environment configuration

### Build Artifacts
- Rebuilt worker service and MCP server with latest changes

## [10.0.0] - 2026-02-11

## OpenClaw Plugin — Persistent Memory for OpenClaw Agents

Claude-mem now has an official [OpenClaw](https://openclaw.ai) plugin, bringing persistent memory to agents running on the OpenClaw gateway. This is a major milestone — claude-mem's memory system is no longer limited to Claude Code sessions.

### What It Does

The plugin bridges claude-mem's observation pipeline with OpenClaw's embedded runner (`pi-embedded`), which calls the Anthropic API directly without spawning a `claude` process. Three core capabilities:

1. **Observation Recording** — Captures every tool call from OpenClaw agents and sends it to the claude-mem worker for AI-powered compression and storage
2. **MEMORY.md Live Sync** — Writes a continuously-updated memory timeline to each agent's workspace, so agents start every session with full context from previous work
3. **Observation Feed** — Streams new observations to messaging channels (Telegram, Discord, Slack, Signal, WhatsApp, LINE) in real-time via SSE

### Quick Start

Add claude-mem to your OpenClaw gateway config:

```json
{
  "plugins": {
    "claude-mem": {
      "enabled": true,
      "config": {
        "project": "my-project",
        "syncMemoryFile": true,
        "observationFeed": {
          "enabled": true,
          "channel": "telegram",
          "to": "your-chat-id"
        }
      }
    }
  }
}
```

The claude-mem worker service must be running on the same machine (`localhost:37777`).

### Commands

- `/claude-mem-status` — Worker health check, active sessions, feed connection state
- `/claude-mem-feed` — Show/toggle observation feed status
- `/claude-mem-feed on|off` — Enable/disable feed

### How the Event Lifecycle Works

```
OpenClaw Gateway
  ├── session_start ──────────→ Init claude-mem session
  ├── before_agent_start ─────→ Sync MEMORY.md + track workspace
  ├── tool_result_persist ────→ Record observation + re-sync MEMORY.md
  ├── agent_end ──────────────→ Summarize + complete session
  ├── session_end ────────────→ Clean up session tracking
  └── gateway_start ──────────→ Reset all tracking
```

All observation recording and MEMORY.md syncs are fire-and-forget — they never block the agent.

📖 Full documentation: [OpenClaw Integration Guide](https://docs.claude-mem.ai/docs/openclaw-integration)

---

## Windows Platform Improvements

- **ProcessManager**: Migrated daemon spawning from deprecated WMIC to PowerShell `Start-Process` with `-WindowStyle Hidden`
- **ChromaSync**: Re-enabled vector search on Windows (was previously disabled entirely)
- **Worker Service**: Added unified DB-ready gate middleware — all DB-dependent endpoints now wait for initialization instead of returning "Database not initialized" errors
- **EnvManager**: Switched from fragile allowlist to simple blocklist for subprocess env vars (only strips `ANTHROPIC_API_KEY` per Issue #733)

## Session Management Fixes

- Fixed unbounded session tracking map growth — maps are now cleaned up on `session_end`
- Session init moved to `session_start` and `after_compaction` hooks for correct lifecycle handling

## SSE Fixes

- Fixed stream URL consistency across the codebase
- Fixed multi-line SSE data frame parsing (concatenates `data:` lines per SSE spec)

## Issue Triage

Closed 37+ duplicate/stale/invalid issues across multiple triage phases, significantly cleaning up the issue tracker.

## [9.1.1] - 2026-02-07

## Critical Bug Fix: Worker Initialization Failure

**v9.1.0 was unable to initialize its database on existing installations.** This patch fixes the root cause and several related issues.

### Bug Fixes

- **Fix FOREIGN KEY constraint failure during migration** — The `addOnUpdateCascadeToForeignKeys` migration (schema v21) crashed when orphaned observations existed (observations whose `memory_session_id` has no matching row in `sdk_sessions`). Fixed by disabling FK checks (`PRAGMA foreign_keys = OFF`) during table recreation, following SQLite's recommended migration pattern.

- **Remove hardcoded CHECK constraints on observation type column** — Multiple locations enforced `CHECK(type IN ('decision', 'bugfix', ...))` but the mode system (v8.0.0+) allows custom observation types, causing constraint violations. Removed all 5 occurrences across `SessionStore.ts`, `migrations.ts`, and `migrations/runner.ts`.

- **Fix Express middleware ordering for initialization guard** — The `/api/*` guard middleware that waits for DB initialization was registered AFTER routes, so Express matched routes before the guard. Moved guard middleware registration BEFORE route registrations. Added dedicated early handler for `/api/context/inject` to fail-open during init.

### New

- **Restored mem-search skill** — Recreated `plugin/skills/mem-search/SKILL.md` with the 3-layer workflow (search → timeline → batch fetch) updated for the current MCP tool set.

## [9.1.0] - 2026-02-07

100 open PRs reviewed, triaged, and resolved. 157 commits, 123 files changed, +6,104/-721 lines. This release focuses on stability, security, and community contributions.

### Highlights

- **100 PR triage**: Reviewed every open PR — merged 48, cherry-picked 13, closed 39 (stale/duplicate/YAGNI)
- **Fail-open hook architecture**: Hooks no longer block Claude Code prompts when the worker is starting up
- **DB initialization guard**: All API endpoints now wait for database initialization instead of crashing with "Database not initialized"
- **Security hardening**: CORS restricted to localhost, XSS defense-in-depth via DOMPurify
- **3 new features**: Manual memory save, project exclusion, folder exclude setting

---

### Security

- **CORS restricted to localhost** — Worker API no longer accepts cross-origin requests from arbitrary websites. Only localhost/127.0.0.1 origins allowed. (PR #917 by @Spunky84)
- **XSS defense-in-depth** — Added DOMPurify sanitization to TerminalPreview.tsx viewer component (concept from PR #896)

### New Features

- **Manual memory storage** — New \`save_memory\` MCP tool and \`POST /api/memory/save\` endpoint for explicit memory capture (PR #662 by @darconada, closes #645)
- **Project exclusion setting** — \`CLAUDE_MEM_EXCLUDED_PROJECTS\` glob patterns to exclude entire projects from tracking (PR #920 by @Spunky84)
- **Folder exclude setting** — \`CLAUDE_MEM_FOLDER_MD_EXCLUDE\` JSON array to exclude paths from CLAUDE.md generation, fixing Xcode/drizzle build conflicts (PR #699 by @leepokai, closes #620)
- **Folder CLAUDE.md opt-in** — \`CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED\` now defaults to \`false\` (opt-in) instead of always-on (PR #913 by @superbiche)
- **Generate/clean CLI commands** — \`generate\` and \`clean\` commands for CLAUDE.md management with \`--dry-run\` support (PR #657 by @thedotmack)
- **Ragtime email investigation** — Batch processor for email investigation workflows (PR #863 by @thedotmack)

### Hook Resilience (Fail-Open Architecture)

Hooks no longer block Claude Code when the worker is unavailable or slow:

- **Graceful hook failures** — Hooks exit 0 with empty responses instead of crashing with exit 2 (PR #973 by @farikh)
- **Fail-open context injection** — Returns empty context during initialization instead of 503 (PR #959 by @rodboev)
- **Fetch timeouts** — All hook fetch calls have timeouts via \`fetchWithTimeout()\` helper (PR #964 by @rodboev)
- **Removed stale user-message hook** — Eliminated startup error from incorrectly bundled hook (PR #960 by @rodboev)
- **DB initialization middleware** — All \`/api/*\` routes now wait for DB init with 30s timeout instead of crashing

### Windows Stability

- **Path spaces fix** — bun-runner.js no longer fails for Windows usernames with spaces (PR #972 by @farikh)
- **Spawn guard** — 2-minute cooldown prevents repeated worker popup windows on startup failure

### Process & Zombie Management

- **Daemon children cleanup** — Orphan reaper now catches idle daemon child processes (PR #879 by @boaz-robopet)
- **Expanded orphan cleanup** — Startup cleanup now targets mcp-server.cjs and worker-service.cjs processes
- **Session-complete hook** — New Stop phase 2 hook removes sessions from active map, enabling effective orphan reaper cleanup (PR #844 by @thusdigital, fixes #842)

### Session Management

- **Prompt-too-long termination** — Sessions terminate cleanly instead of infinite retry loops (PR #934 by @jayvenn21)
- **Infinite restart prevention** — Max 3 restart attempts with exponential backoff, prevents runaway API costs (PR #693 by @ajbmachon)
- **Orphaned message fallback** — Messages from terminated sessions drain via Gemini/OpenRouter fallback (PR #937 by @jayvenn21, fixes #936)
- **Project field backfill** — Sessions correctly scoped when PostToolUse creates session before UserPromptSubmit (PR #940 by @miclip)
- **Provider-aware recovery** — Startup recovery uses correct provider instead of hardcoding SDKAgent (PR #741 by @licutis)
- **AbortController reset** — Prevents infinite "Generator aborted" loops after session abort (PR #627 by @TranslateMe)
- **Stateless provider IDs** — Synthetic memorySessionId generation for Gemini/OpenRouter (concept from PR #615 by @JiehoonKwak)
- **Duplicate generator prevention** — Legacy init endpoint uses idempotent \`ensureGeneratorRunning()\` (PR #932 by @jayvenn21)
- **DB readiness wait** — Session-init endpoint waits for database initialization (PR #828 by @rajivsinclair)
- **Image-only prompt support** — Empty/media prompts use \`[media prompt]\` placeholder (concept from PR #928 by @iammike)

### CLAUDE.md Path & Generation

- **Race condition fix** — Two-pass detection prevents corruption when Claude Code edits CLAUDE.md (concept from PR #974 by @cheapsteak)
- **Duplicate path prevention** — Detects \`frontend/frontend/\` style nested duplicates (concept from PR #836 by @Glucksberg)
- **Unsafe directory exclusion** — Blocks generation in \`res/\`, \`.git/\`, \`build/\`, \`node_modules/\`, \`__pycache__/\` (concept from PR #929 by @jayvenn21)

### Chroma/Vector Search

- **ID/metadata alignment fix** — Search results no longer misaligned after deduplication (PR #887 by @abkrim)
- **Transport zombie prevention** — Connection error handlers now close transport (PR #769 by @jenyapoyarkov)
- **Zscaler SSL support** — Enterprise environments with SSL inspection now work via combined cert path (PR #884 by @RClark4958)

### Parser & Config

- **Nested XML tag handling** — Parser correctly extracts fields with nested XML content (PR #835 by @Glucksberg)
- **Graceful empty transcripts** — Transcript parser returns empty string instead of crashing (PR #862 by @DennisHartrampf)
- **Gemini model name fix** — Corrected \`gemini-3-flash\` → \`gemini-3-flash-preview\` (PR #831 by @Glucksberg)
- **CLAUDE_CONFIG_DIR support** — Plugin paths respect custom config directory (PR #634 by @Kuroakira, fixes #626)
- **Env var priority** — \`env > file > defaults\` ordering via \`applyEnvOverrides()\` (PR #712 by @cjpeterein)
- **Minimum Bun version check** — smart-install.js enforces Bun 1.1.14+ (PR #524 by @quicktime, fixes #519)
- **Stdin timeout** — JSON self-delimiting detection with 30s safety timeout prevents hook hangs (PR #771 by @rajivsinclair, fixes #727)
- **FK constraint prevention** — \`ensureMemorySessionIdRegistered()\` guard + \`ON UPDATE CASCADE\` schema migration (PR #889 by @Et9797, fixes #846)
- **Cursor bun runtime** — Cursor hooks use bun instead of node, fixing bun:sqlite crashes (PR #721 by @polux0)

### Documentation

- **9 README PRs merged**: formatting fixes, Korean/Japanese/Chinese render fixes, documentation link updates, Traditional Chinese + Urdu translations (PRs #953, #898, #864, #637, #636, #894, #907, #691 by @Leonard013, @youngsu5582, @eltociear, @WuMingDao, @fengluodb, @PeterDaveHello, @yasirali646)
- **Windows setup note** — npm PATH instructions (PR #919 by @kamran-khalid-v9)
- **Issue templates** — Duplicate check checkbox added (PR #970 by @bmccann36)

### Community Contributors

Thank you to the 35+ contributors whose PRs were reviewed in this release:

@Spunky84, @farikh, @rodboev, @boaz-robopet, @jayvenn21, @ajbmachon, @miclip, @licutis, @TranslateMe, @JiehoonKwak, @rajivsinclair, @iammike, @cheapsteak, @Glucksberg, @abkrim, @jenyapoyarkov, @RClark4958, @DennisHartrampf, @Kuroakira, @cjpeterein, @quicktime, @polux0, @Et9797, @thusdigital, @superbiche, @darconada, @leepokai, @Leonard013, @youngsu5582, @eltociear, @WuMingDao, @fengluodb, @PeterDaveHello, @yasirali646, @kamran-khalid-v9, @bmccann36

---

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v9.0.17...v9.1.0

## [9.0.17] - 2026-02-05

## Bug Fixes

### Fix Fresh Install Bun PATH Resolution (#818)

On fresh installations, hooks would fail because Bun wasn't in PATH until terminal restart. The `smart-install.js` script installs Bun to `~/.bun/bin/bun`, but the current shell session doesn't have it in PATH.

**Fix:** Introduced `bun-runner.js` — a Node.js wrapper that searches common Bun installation locations across all platforms:
- PATH (via `which`/`where`)
- `~/.bun/bin/bun` (default install location)
- `/usr/local/bin/bun`
- `/opt/homebrew/bin/bun` (macOS Homebrew)
- `/home/linuxbrew/.linuxbrew/bin/bun` (Linuxbrew)
- Windows: `%LOCALAPPDATA%\bun` or fallback paths

All 9 hook definitions updated to use `node bun-runner.js` instead of direct `bun` calls.

**Files changed:**
- `plugin/scripts/bun-runner.js` — New 88-line Bun discovery script
- `plugin/hooks/hooks.json` — All hook commands now route through bun-runner

Fixes #818 | PR #827 by @bigphoot

## [9.0.16] - 2026-02-05

## Bug Fixes

### Fix Worker Startup Timeout (#811, #772, #729)

Resolves the "Worker did not become ready within 15 seconds" timeout error that could prevent hooks from communicating with the worker service.

**Root cause:** `isWorkerHealthy()` and `waitForHealth()` were checking `/api/readiness`, which returns 503 until full initialization completes — including MCP connection setup that can take 5+ minutes. Hooks only have a 15-second timeout window.

**Fix:** Switched to `/api/health` (liveness check), which returns 200 as soon as the HTTP server is listening. This is sufficient for hook communication since the worker accepts requests while background initialization continues.

**Files changed:**
- `src/shared/worker-utils.ts` — `isWorkerHealthy()` now checks `/api/health`
- `src/services/infrastructure/HealthMonitor.ts` — `waitForHealth()` now checks `/api/health`
- `tests/infrastructure/health-monitor.test.ts` — Updated test expectations

### PR Merge Tasks
- PR #820 merged with full verification pipeline (rebase, code review, build verification, test, manual verification)

## [9.0.15] - 2026-02-05

## Security Fix

### Isolated Credentials (#745)
- **Prevents API key hijacking** from random project `.env` files
- Credentials now sourced exclusively from `~/.claude-mem/.env`
- Only whitelisted environment variables passed to SDK `query()` calls
- Authentication method logging shows whether using Claude Code CLI subscription billing or explicit API key

This is a security-focused patch release that hardens credential handling to prevent unintended API key usage from project directories.

## [9.0.14] - 2026-02-05

## In-Process Worker Architecture

This release includes the merged in-process worker architecture from PR #722, which fundamentally improves how hooks interact with the worker service.

### Changes

- **In-process worker architecture** - Hook processes now become the worker when port 37777 is available, eliminating Windows spawn issues
- **Hook command improvements** - Added `skipExit` option to `hook-command.ts` for chained command execution
- **Worker health checks** - `worker-utils.ts` now returns boolean status for cleaner health monitoring
- **Massive CLAUDE.md cleanup** - Removed 76 redundant documentation files (4,493 lines removed)
- **Chained hook configuration** - `hooks.json` now supports chained commands for complex workflows

### Technical Details

The in-process architecture means hooks no longer need to spawn separate worker processes. When port 37777 is available, the hook itself becomes the worker, providing:
- Faster startup times
- Better resource utilization
- Elimination of process spawn failures on Windows

Full PR: https://github.com/thedotmack/claude-mem/pull/722

## [9.0.13] - 2026-02-05

## Bug Fixes

### Zombie Observer Prevention (#856)

Fixed a critical issue where observer processes could become "zombies" - lingering indefinitely without activity. This release adds:

- **3-minute idle timeout**: SessionQueueProcessor now automatically terminates after 3 minutes of inactivity
- **Race condition fix**: Resolved spurious wakeup issues by resetting `lastActivityTime` on queue activity
- **Comprehensive test coverage**: Added 11 new tests for the idle timeout mechanism

This fix prevents resource leaks from orphaned observer processes that could accumulate over time.

## [9.0.12] - 2026-01-28

## Fix: Authentication failure from observer session isolation

**Critical bugfix** for users who upgraded to v9.0.11.

### Problem

v9.0.11 introduced observer session isolation using `CLAUDE_CONFIG_DIR` override, which inadvertently broke authentication:

```
Invalid API key · Please run /login
```

This happened because Claude Code stores credentials in the config directory, and overriding it prevented access to existing auth tokens.

### Solution

Observer sessions now use the SDK's `cwd` option instead:
- Sessions stored under `~/.claude-mem/observer-sessions/` project
- Auth credentials in `~/.claude/` remain accessible
- Observer sessions still won't pollute `claude --resume` lists

### Affected Users

Anyone running v9.0.11 who saw "Invalid API key" errors should upgrade immediately.

## [9.0.11] - 2026-01-28

## Bug Fixes

### Observer Session Isolation (#837)
Observer sessions created by claude-mem were polluting the `claude --resume` list, cluttering it with internal plugin sessions that users never intend to resume. In one user's case, 74 observer sessions out of ~220 total (34% noise).

**Solution**: Observer processes now use a dedicated config directory (`~/.claude-mem/observer-config/`) to isolate their session files from user sessions.

Thanks to @Glucksberg for this fix! Fixes #832.

### Stale memory_session_id Crash Prevention (#839)
After a worker restart, stale `memory_session_id` values in the database could cause crashes when attempting to resume SDK conversations. The existing guard didn't protect against this because session data was loaded from the database.

**Solution**: Clear `memory_session_id` when loading sessions from the database (not from cache). The key insight: if a session isn't in memory, any database `memory_session_id` is definitely stale.

Thanks to @bigph00t for this fix! Fixes #817.

---
**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v9.0.10...v9.0.11

## [9.0.10] - 2026-01-26

## Bug Fix

**Fixed path format mismatch causing folder CLAUDE.md files to show "No recent activity" (#794)** - Thanks @bigph00t!

The folder-level CLAUDE.md generation was failing to find observations due to a path format mismatch between how API queries used absolute paths and how the database stored relative paths. The `isDirectChild()` function's simple prefix match always returned false in these cases.

**Root cause:** PR #809 (v9.0.9) only masked this bug by skipping file creation when "no activity" was detected. Since ALL folders were affected, this prevented file creation entirely. This PR provides the actual fix.

**Changes:**
- Added new shared module `src/shared/path-utils.ts` with robust path normalization and matching utilities
- Updated `SessionSearch.ts`, `regenerate-claude-md.ts`, and `claude-md-utils.ts` to use shared path utilities
- Added comprehensive test coverage (61 new tests) for path matching edge cases

## [9.0.9] - 2026-01-26

## Bug Fixes

### Prevent Creation of Empty CLAUDE.md Files (#809)

Previously, claude-mem would create new `CLAUDE.md` files in project directories even when there was no activity to display, cluttering codebases with empty context files showing only "*No recent activity*".

**What changed:** The `updateFolderClaudeMdFiles` function now checks if the formatted content contains no activity before writing. If a `CLAUDE.md` file doesn't already exist and there's nothing to show, it will be skipped entirely. Existing files will still be updated to reflect "No recent activity" if that's the current state.

**Impact:** Cleaner project directories - only folders with actual activity will have `CLAUDE.md` context files created.

Thanks to @maxmillienjr for this contribution!

## [9.0.8] - 2026-01-26

## Fix: Prevent Zombie Process Accumulation (Issue #737)

This release fixes a critical issue where Claude haiku subprocesses spawned by the SDK weren't terminating properly, causing zombie process accumulation. One user reported 155 processes consuming 51GB RAM.

### Root Causes Addressed
- SDK's SpawnedProcess interface hides subprocess PIDs
- `deleteSession()` didn't verify subprocess exit
- `abort()` was fire-and-forget with no confirmation
- No mechanism to track or clean up orphaned processes

### Solution
- **ProcessRegistry module**: Tracks spawned Claude subprocesses via PID
- **Custom spawn**: Uses SDK's `spawnClaudeCodeProcess` option to capture PIDs
- **Signal propagation**: Passes signal parameter to enable AbortController integration
- **Graceful shutdown**: Waits for subprocess exit in `deleteSession()` with 5s timeout
- **SIGKILL escalation**: Force-kills processes that don't exit gracefully
- **Orphan reaper**: Safety net running every 5 minutes to clean up any missed processes
- **Race detection**: Warns about multiple processes per session (race condition indicator)

### Files Changed
- `src/services/worker/ProcessRegistry.ts` (new): PID registry and reaper
- `src/services/worker/SDKAgent.ts`: Use custom spawn to capture PIDs
- `src/services/worker/SessionManager.ts`: Verify subprocess exit on delete
- `src/services/worker-service.ts`: Start/stop orphan reaper

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v9.0.7...v9.0.8

Fixes #737

## [9.0.6] - 2026-01-22

## Windows Console Popup Fix

This release eliminates the annoying console window popups that Windows users experienced when claude-mem spawned background processes.

### Fixed
- **Windows console popups eliminated** - Daemon spawn and Chroma operations no longer create visible console windows (#748, #708, #681, #676)
- **Race condition in PID file writing** - Worker now writes its own PID file after listen() succeeds, ensuring reliable process tracking on all platforms

### Changed
- **Chroma temporarily disabled on Windows** - Vector search is disabled on Windows while we migrate to a popup-free architecture. Keyword search and all other memory features continue to work. A follow-up release will re-enable Chroma.
- **Slash command discoverability** - Added YAML frontmatter to `/do` and `/make-plan` commands

### Technical Details
- Uses WMIC for detached process spawning on Windows
- PID file location unchanged, but now written by worker process
- Cross-platform: Linux/macOS behavior unchanged

### Contributors
- @bigph00t (Alexander Knigge)

## [9.0.5] - 2026-01-14

## Major Worker Service Cleanup

This release contains a significant refactoring of `worker-service.ts`, removing ~216 lines of dead code and simplifying the architecture.

### Refactoring
- **Removed dead code**: Deleted `runInteractiveSetup` function (defined but never called)
- **Cleaned up imports**: Removed unused imports (fs namespace, spawn, homedir, readline, existsSync, writeFileSync, readFileSync, mkdirSync)
- **Removed fallback agent concept**: Users who choose Gemini/OpenRouter now get those providers directly without hidden fallback behavior
- **Eliminated re-export indirection**: ResponseProcessor now imports directly from CursorHooksInstaller instead of through worker-service

### Security Fix
- **Removed dangerous ANTHROPIC_API_KEY check**: Claude Code uses CLI authentication, not direct API calls. The previous check could accidentally use a user's API key (from other projects) which costs 20x more than Claude Code's pricing

### Build Improvements
- **Dynamic MCP version management**: MCP server and client versions now use build-time injected values from package.json instead of hardcoded strings, ensuring version synchronization

### Documentation
- Added Anti-Pattern Czar Generalization Analysis report
- Updated README with $CMEM links and contract address
- Added comprehensive cleanup and validation plans for worker-service.ts

## [9.0.4] - 2026-01-10

## What's New

This release adds the `/do` and `/make-plan` development commands to the plugin distribution, making them available to all users who install the plugin from the marketplace.

### Features

- **Development Commands Now Distributed with Plugin** (#666)
  - `/do` command - Execute tasks with structured workflow
  - `/make-plan` command - Create detailed implementation plans
  - Commands now available at `plugin/commands/` for all users

### Documentation

- Revised Arabic README for clarity and corrections (#661)

### Full Changelog

https://github.com/thedotmack/claude-mem/compare/v9.0.3...v9.0.4

## [9.0.3] - 2026-01-10

## Bug Fixes

### Hook Framework JSON Status Output (#655)

Fixed an issue where the worker service startup wasn't producing proper JSON status output for the Claude Code hook framework. This caused hooks to appear stuck or unresponsive during worker initialization.

**Changes:**
- Added `buildStatusOutput()` function for generating structured JSON status output
- Worker now outputs JSON with `status`, `message`, and `continue` fields on stdout
- Proper exit code 0 ensures Windows Terminal compatibility (no tab accumulation)
- `continue: true` flag ensures Claude Code continues processing after hook execution

**Technical Details:**
- Extracted status output generation into a pure, testable function
- Added comprehensive test coverage in `tests/infrastructure/worker-json-status.test.ts`
- 23 passing tests covering unit, CLI integration, and hook framework compatibility

## Housekeeping

- Removed obsolete error handling baseline file

## [9.0.2] - 2026-01-10

## Bug Fixes

- **Windows Terminal Tab Accumulation (#625, #628)**: Fixed terminal tab accumulation on Windows by implementing graceful exit strategy. All expected failure scenarios (port conflicts, version mismatches, health check timeouts) now exit with code 0 instead of code 1.
- **Windows 11 Compatibility (#625)**: Replaced deprecated WMIC commands with PowerShell `Get-Process` and `Get-CimInstance` for process enumeration. WMIC is being removed from Windows 11.

## Maintenance

- **Removed Obsolete CLAUDE.md Files**: Cleaned up auto-generated CLAUDE.md files from `~/.claude/plans/` and `~/.claude/plugins/marketplaces/` directories.

---

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v9.0.1...v9.0.2

## [9.0.1] - 2026-01-08

## Bug Fixes

### Claude Code 2.1.1 Compatibility
- Fixed hook architecture for compatibility with Claude Code 2.1.0/2.1.1
- Context is now injected silently via SessionStart hook
- Removed deprecated `user-message-hook` (no longer used in CC 2.1.0+)

### Path Validation for CLAUDE.md Distribution
- Added `isValidPathForClaudeMd()` to reject malformed paths:
  - Tilde paths (`~`) that Node.js doesn't expand
  - URLs (`http://`, `https://`)
  - Paths with spaces (likely command text or PR references)
  - Paths with `#` (GitHub issue/PR references)
  - Relative paths that escape project boundary
- Cleaned up 12 invalid CLAUDE.md files created by bug artifacts
- Updated `.gitignore` to prevent future accidents

### Log-Level Audit
- Promoted 38+ WARN messages to ERROR level for improved debugging:
  - Parser: observation type errors, data contamination
  - SDK/Agents: empty init responses (Gemini, OpenRouter)
  - Worker/Queue: session recovery, auto-recovery failures
  - Chroma: sync failures, search failures
  - SQLite: search failures
  - Session/Generator: failures, missing context
  - Infrastructure: shutdown, process management failures

## Internal Changes
- Removed hardcoded fake token counts from context injection
- Standardized Claude Code 2.1.0 note wording across documentation

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v9.0.0...v9.0.1

## [9.0.0] - 2026-01-06

## 🚀 Live Context System

Version 9.0.0 introduces the **Live Context System** - a major new capability that provides folder-level activity context through auto-generated CLAUDE.md files.

### ✨ New Features

#### Live Context System
- **Folder CLAUDE.md Files**: Each directory now gets an auto-generated CLAUDE.md file containing a chronological timeline of recent development activity
- **Activity Timelines**: Tables show observation ID, time, type, title, and estimated token cost for relevant work in each folder
- **Worktree Support**: Proper detection of git worktrees with project-aware filtering to show only relevant observations per worktree
- **Configurable Limits**: Control observation count via `CLAUDE_MEM_CONTEXT_OBSERVATIONS` setting

#### Modular Architecture Refactor
- **Service Layer Decomposition**: Major refactoring from monolithic worker-service to modular domain services
- **SQLite Module Extraction**: Database operations split into dedicated modules (observations, sessions, summaries, prompts, timeline)
- **Context Builder System**: New modular context generation with TimelineRenderer, FooterRenderer, and ObservationCompiler
- **Error Handler Centralization**: Unified Express error handling via ErrorHandler module

#### SDK Agent Improvements
- **Session Resume**: Memory sessions can now resume across Claude conversations using SDK session IDs
- **Memory Session ID Tracking**: Proper separation of content session IDs from memory session IDs
- **Response Processor Refactor**: Cleaner message handling and observation extraction

### 🔧 Improvements

#### Windows Stability
- Fixed Windows PowerShell variable escaping in hook execution
- Improved IPC detection for Windows managed mode
- Better PATH handling for Bun and uv on Windows

#### Settings & Configuration
- **Auto-Creation**: Settings file automatically created with defaults on first run
- **Worker Host Configuration**: `CLAUDE_MEM_WORKER_HOST` setting for custom worker endpoints
- Settings validation with helpful error messages

#### MCP Tools
- Standardized naming: "MCP tools" terminology instead of "mem-search skill"
- Improved tool descriptions for better Claude integration
- Context injection API now supports worktree parameter

### 📚 Documentation
- New **Folder Context Files** documentation page
- **Worktree Support** section explaining git worktree behavior
- Updated architecture documentation reflecting modular refactor
- v9.0 release notes in introduction page

### 🐛 Bug Fixes
- Fixed stale session resume crash when SDK session is orphaned
- Fixed logger serialization bug causing silent ChromaSync failures
- Fixed CLAUDE.md path resolution in worktree environments
- Fixed date preservation in folder timeline generation
- Fixed foreign key constraint issues in observation storage
- Resolved multiple TypeScript type errors across codebase

### 🗑️ Removed
- Deprecated context-generator.ts (functionality moved to modular system)
- Obsolete queue analysis documents
- Legacy worker wrapper scripts

---

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v8.5.10...v9.0.0

## [8.5.10] - 2026-01-06

## Bug Fixes

- **#545**: Fixed `formatTool` crash when parsing non-JSON tool inputs (e.g., raw Bash commands)
- **#544**: Fixed terminology in context hints - changed "mem-search skill" to "MCP tools"
- **#557**: Settings file now auto-creates with defaults on first run (no more "module loader" errors)
- **#543**: Fixed hook execution by switching runtime from `node` to `bun` (resolves `bun:sqlite` issues)

## Code Quality

- Fixed circular dependency between Logger and SettingsDefaultsManager
- Added 72 integration tests for critical coverage gaps
- Cleaned up mock-heavy tests causing module cache pollution

## Full Changelog

See PR #558 for complete details and diagnostic reports.

## [8.5.9] - 2026-01-04

## What's New

### Context Header Timestamp

The context injection header now displays the current date and time, making it easier to understand when context was generated.

**Example:** `[claude-mem] recent context, 2026-01-04 2:46am EST`

This appears in both terminal (colored) output and markdown format, including empty state messages.

---

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v8.5.8...v8.5.9

## [8.5.8] - 2026-01-04

## Bug Fixes

- **#511**: Add `gemini-3-flash` model to GeminiAgent with proper rate limits and validation
- **#517**: Fix Windows process management by replacing PowerShell with WMIC (fixes Git Bash/WSL compatibility)
- **#527**: Add Apple Silicon Homebrew paths (`/opt/homebrew/bin`) for `bun` and `uv` detection
- **#531**: Remove duplicate type definitions from `export-memories.ts` using shared bridge file

## Tests

- Added regression tests for PR #542 covering Gemini model support, WMIC parsing, Apple Silicon paths, and export type refactoring

## Documentation

- Added detailed analysis reports for GitHub issues #511, #514, #517, #520, #527, #531, #532

## [8.5.7] - 2026-01-04

## Modular Architecture Refactor

This release refactors the monolithic service architecture into focused, single-responsibility modules with comprehensive test coverage.

### Architecture Improvements

- **SQLite Repositories** (`src/services/sqlite/`) - Modular repositories for sessions, observations, prompts, summaries, and timeline
- **Worker Agents** (`src/services/worker/agents/`) - Extracted response processing, error handling, and session cleanup
- **Search Strategies** (`src/services/worker/search/`) - Modular search with Chroma, SQLite, and Hybrid strategies plus orchestrator
- **Context Generation** (`src/services/context/`) - Separated context building, token calculation, formatters, and renderers
- **Infrastructure** (`src/services/infrastructure/`) - Graceful shutdown, health monitoring, and process management
- **Server** (`src/services/server/`) - Express server setup, middleware, and error handling

### Test Coverage

- **595 tests** across 36 test files
- **1,120 expect() assertions**
- Coverage for SQLite repos, worker agents, search, context, infrastructure, and server modules

### Session ID Refactor

- Aligned tests with NULL-based memory session initialization pattern
- Updated `SESSION_ID_ARCHITECTURE.md` documentation

### Other Improvements

- Added missing logger imports to 34 files for better observability
- Updated esbuild and MCP SDK to latest versions
- Removed `bun.lock` from version control

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v8.5.6...v8.5.7

## [8.5.6] - 2026-01-04

## Major Architectural Refactoring

Decomposes monolithic services into modular, maintainable components:

### Worker Service
Extracted infrastructure (GracefulShutdown, HealthMonitor, ProcessManager), server layer (ErrorHandler, Middleware, Server), and integrations (CursorHooksInstaller)

### Context Generator
Split into ContextBuilder, ContextConfigLoader, ObservationCompiler, TokenCalculator, formatters (Color/Markdown), and section renderers (Header/Footer/Summary/Timeline)

### Search System
Extracted SearchOrchestrator, ResultFormatter, TimelineBuilder, and strategy pattern (Chroma/SQLite/Hybrid search strategies) with dedicated filters (Date/Project/Type)

### Agent System
Extracted shared logic into ResponseProcessor, ObservationBroadcaster, FallbackErrorHandler, and SessionCleanupHelper

### SQLite Layer
Decomposed SessionStore into domain modules (observations, prompts, sessions, summaries, timeline) with proper type exports

## Bug Fixes
- Fixed duplicate observation storage bug (observations stored multiple times when messages were batched)
- Added duplicate observation cleanup script for production database remediation
- Fixed FOREIGN KEY constraint and missing `failed_at_epoch` column issues

## Coming Next
Comprehensive test suite in a new PR, targeting **v8.6.0**

## [8.5.5] - 2026-01-03

## Improved Error Handling and Logging

This patch release enhances error handling and logging across all worker services for better debugging and reliability.

### Changes
- **Enhanced Error Logging**: Improved error context across SessionStore, SearchManager, SDKAgent, GeminiAgent, and OpenRouterAgent
- **SearchManager**: Restored error handling for Chroma calls with improved logging
- **SessionStore**: Enhanced error logging throughout database operations
- **Bug Fix**: Fixed critical bug where `memory_session_id` could incorrectly equal `content_session_id`
- **Hooks**: Streamlined error handling and loading states for better maintainability

### Investigation Reports
- Added detailed analysis documents for generator failures and observation duplication regressions

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v8.5.4...v8.5.5

## [8.5.4] - 2026-01-02

## Bug Fixes

### Chroma Connection Error Handling
Fixed a critical bug in ChromaSync where connection-related errors were misinterpreted as missing collections. The `ensureCollection()` method previously caught ALL errors and assumed they meant the collection doesn't exist, which caused connection errors to trigger unnecessary collection creation attempts. Now connection-related errors like "Not connected" are properly distinguished and re-thrown immediately, preventing false error handling paths and inappropriate fallback behavior.

### Removed Dead last_user_message Code
Cleaned up dead code related to `last_user_message` handling in the summary flow. This field was being extracted from transcripts but never used anywhere - in Claude Code transcripts, "user" type messages are mostly tool_results rather than actual user input, and the user's original request is already stored in the user_prompts table. Removing this unused field eliminates confusing warnings like "Missing last_user_message when queueing summary". Changes span summary-hook, SessionRoutes, SessionManager, interface definitions, and all agent implementations.

## Improvements

### Enhanced Error Handling Across Services
Comprehensive improvement to error handling across 8 core services:
- **BranchManager** - Now logs recovery checkout failures
- **PaginationHelper** - Logs when file paths are plain strings instead of valid JSON
- **SDKAgent** - Enhanced logging for Claude executable detection failures
- **SearchManager** - Logs plain string handling for files read and edited
- **paths.ts** - Improved logging for git root detection failures
- **timeline-formatting** - Enhanced JSON parsing errors with input previews
- **transcript-parser** - Logs summary of parse errors after processing
- **ChromaSync** - Logs full error context before attempting collection creation

### Error Handling Documentation & Tooling
- Created `error-handling-baseline.txt` establishing baseline error handling practices
- Documented error handling anti-pattern rules in CLAUDE.md
- Added `detect-error-handling-antipatterns.ts` script to identify empty catch blocks, improper logging practices, and oversized try-catch blocks

## New Features

### Console Filter Bar with Log Parsing
Implemented interactive log filtering in the viewer UI:
- **Structured Log Parsing** - Extracts timestamp, level, component, correlation ID, and message content using regex pattern matching
- **Level Filtering** - Toggle visibility for DEBUG, INFO, WARN, ERROR log levels
- **Component Filtering** - Filter by 9 component types: HOOK, WORKER, SDK, PARSER, DB, SYSTEM, HTTP, SESSION, CHROMA
- **Color-Coded Rendering** - Visual distinction with component-specific icons and log level colors
- **Special Message Detection** - Recognizes markers like → (dataIn), ← (dataOut), ✓ (success), ✗ (failure), ⏱ (timing), [HAPPY-PATH]
- **Smart Auto-Scroll** - Maintains scroll position when reviewing older logs
- **Responsive Design** - Filter bar adapts to smaller screens

## [8.5.3] - 2026-01-02

# 🛡️ Error Handling Hardening & Developer Tools

Version 8.5.3 introduces comprehensive error handling improvements that prevent silent failures and reduce debugging time from hours to minutes. This release also adds new developer tools for queue management and log monitoring.

---

## 🔴 Critical Error Handling Improvements

### The Problem
A single overly-broad try-catch block caused a **10-hour debugging session** by silently swallowing errors. This pattern was pervasive throughout the codebase, creating invisible failure modes.

### The Solution

**Automated Anti-Pattern Detection** (`scripts/detect-error-handling-antipatterns.ts`)
- Detects 7 categories of error handling anti-patterns
- Enforces zero-tolerance policy for empty catch blocks
- Identifies large try-catch blocks (>10 lines) that mask specific errors
- Flags missing error logging that causes silent failures
- Supports approved overrides with justification comments
- Exit code 1 if critical issues detected (enforceable in CI)

**New Error Handling Standards** (Added to `CLAUDE.md`)
- **5-Question Pre-Flight Checklist**: Required before writing any try-catch
  1. What SPECIFIC error am I catching?
  2. Show documentation proving this error can occur
  3. Why can't this error be prevented?
  4. What will the catch block DO?
  5. Why shouldn't this error propagate?
- **Forbidden Patterns**: Empty catch, catch without logging, large try blocks, promise catch without handlers
- **Allowed Patterns**: Specific errors, logged failures, minimal scope, explicit recovery
- **Meta-Rule**: Uncertainty triggers research, NOT try-catch

### Fixes Applied

**Wave 1: Empty Catch Blocks** (5 files)
- `import-xml-observations.ts` - Log skipped invalid JSON
- `bun-path.ts` - Log when bun not in PATH
- `cursor-utils.ts` - Log failed registry reads & corrupt MCP config
- `worker-utils.ts` - Log failed health checks

**Wave 2: Promise Catches on Critical Paths** (8 locations)
- `worker-service.ts` - Background initialization failures
- `SDKAgent.ts` - Session processor errors (2 locations)
- `GeminiAgent.ts` - Finalization failures (2 locations)
- `OpenRouterAgent.ts` - Finalization failures (2 locations)
- `SessionManager.ts` - Generator promise failures

**Wave 3: Comprehensive Audit** (29 catch blocks)
- Added logging to 16 catch blocks (UI, servers, worker, routes, services)
- Documented 13 intentional exceptions with justification comments
- All patterns now follow error handling guidelines with appropriate log levels

### Approved Override System

For justified exceptions (performance-critical paths, expected failures), use:
```typescript
// [APPROVED OVERRIDE]: Brief technical justification
try {
  // code
} catch {
  // allowed exception
}
```

**Progress**: 163 anti-patterns → 26 approved overrides (84% reduction in silent failures)

---

## 🗂️ Queue Management Features

**New Commands**
- `npm run queue:clear` - Interactive removal of failed messages
- `npm run queue:clear -- --all` - Clear all messages (pending, processing, failed)
- `npm run queue:clear -- --force` - Non-interactive mode

**HTTP API Endpoints**
- `DELETE /api/pending-queue/failed` - Remove failed messages
- `DELETE /api/pending-queue/all` - Complete queue reset

Failed messages exceed max retry count and remain for debugging. These commands provide clean queue maintenance.

---

## 🪵 Developer Console (Chrome DevTools Style)

**UI Improvements**
- Bottom drawer console (slides up from bottom-left corner)
- Draggable resize handle for height adjustment
- Auto-refresh toggle (2s interval)
- Clear logs button with confirmation
- Monospace font (SF Mono/Monaco/Consolas)
- Minimum height: 150px, adjustable to window height - 100px

**API Endpoints**
- `GET /api/logs` - Fetch last 1000 lines of current day's log
- `DELETE /api/logs` - Clear current log file

Logs viewer accessible via floating console button in UI.

---

## 📚 Architecture Documentation

**Session ID Architecture** (`docs/SESSION_ID_ARCHITECTURE.md`)
- Comprehensive documentation of 1:1 session mapping guarantees
- 19 validation tests proving UNIQUE constraints and resume consistency
- Documents single-transition vulnerability (application-level enforcement)
- Complete reference for session lifecycle management

---

## 📊 Impact Summary

- **Debugging Time**: 10 hours → minutes (proper error visibility)
- **Test Coverage**: +19 critical architecture validation tests
- **Silent Failures**: 84% reduction (163 → 26 approved exceptions)
- **Protection**: Automated detection prevents regression
- **Developer UX**: Console logs, queue management, comprehensive docs

---

## 🔧 Technical Details

**Files Changed**: 25+ files across error handling, queue management, UI, and documentation

**Critical Path Protection**
These files now have strict error propagation (no catch-and-continue):
- `SDKAgent.ts`
- `GeminiAgent.ts`
- `OpenRouterAgent.ts`
- `SessionStore.ts`
- `worker-service.ts`

**Build Verification**: All changes tested, build successful

---

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v8.5.2...v8.5.3

## [8.5.2] - 2025-12-31

## Bug Fixes

### Fixed SDK Agent Memory Leak (#499)

Fixed a critical memory leak where Claude SDK child processes were never terminated after sessions completed. Over extended usage, this caused hundreds of orphaned processes consuming 40GB+ of RAM.

**Root Cause:**
- When the SDK agent generator completed naturally (no more messages to process), the `AbortController` was never aborted
- Child processes spawned by the Agent SDK remained running indefinitely
- Sessions stayed in memory (by design for future events) but underlying processes were never cleaned up

**Fix:**
- Added proper cleanup to SessionRoutes finally block
- Now calls `abortController.abort()` when generator completes with no pending work
- Creates new `AbortController` when crash recovery restarts generators
- Ensures cleanup happens even if recovery logic fails

**Impact:**
- Prevents orphaned `claude` processes from accumulating
- Eliminates multi-gigabyte memory leaks during normal usage
- Maintains crash recovery functionality with proper resource cleanup

Thanks to @yonnock for the detailed bug report and investigation in #499!

## [8.5.1] - 2025-12-30

## Bug Fix

**Fixed**: Migration 17 column rename failing for databases in intermediate states (#481)

### Problem
Migration 17 renamed session ID columns but used a single check to determine if ALL tables were migrated. This caused errors for databases in partial migration states:
- `no such column: sdk_session_id` (when columns already renamed)
- `table observations has no column named memory_session_id` (when not renamed)

### Solution
- Rewrote migration 17 to check **each table individually** before renaming
- Added `safeRenameColumn()` helper that handles all edge cases gracefully
- Handles all database states: fresh, old, and partially migrated

### Who was affected
- Users upgrading from pre-v8.2.6 versions
- Users whose migration was interrupted (crash, restart, etc.)
- Users who restored database from backup

## [8.5.0] - 2025-12-30

# Cursor Support Now Available 🎉

This is a major release introducing **full Cursor IDE support**. Claude-mem now works with Cursor, bringing persistent AI memory to Cursor users with or without a Claude Code subscription.

## Highlights

**Give Cursor persistent memory.** Every Cursor session starts fresh - your AI doesn't remember what it worked on yesterday. Claude-mem changes that. Your agent builds cumulative knowledge about your codebase, decisions, and patterns over time.

### Works Without Claude Code

You can now use claude-mem with Cursor using free AI providers:
- **Gemini** (recommended): 1,500 free requests/day, no credit card required
- **OpenRouter**: Access to 100+ models including free options
- **Claude SDK**: For Claude Code subscribers

### Cross-Platform Support

Full support for all major platforms:
- **macOS**: Bash scripts with `jq` and `curl`
- **Linux**: Same toolchain as macOS
- **Windows**: Native PowerShell scripts, no WSL required

## New Features

### Interactive Setup Wizard (`bun run cursor:setup`)
A guided installer that:
- Detects your environment (Claude Code present or not)
- Helps you choose and configure an AI provider
- Installs Cursor hooks automatically
- Starts the worker service
- Verifies everything is working

### Cursor Lifecycle Hooks
Complete hook integration with Cursor's native hook system:
- `session-init.sh/.ps1` - Session start with context injection
- `user-message.sh/.ps1` - User prompt capture
- `save-observation.sh/.ps1` - Tool usage logging
- `save-file-edit.sh/.ps1` - File edit tracking
- `session-summary.sh/.ps1` - Session end summary
- `context-inject.sh/.ps1` - Load relevant history

### Context Injection via `.cursor/rules`
Relevant past context is automatically injected into Cursor sessions via the `.cursor/rules/claude-mem-context.mdc` file, giving your AI immediate awareness of prior work.

### Project Registry
Multi-project support with automatic project detection:
- Projects registered in `~/.claude-mem/cursor-projects.json`
- Context automatically scoped to current project
- Works across multiple workspaces simultaneously

### MCP Search Tools
Full MCP server integration for Cursor:
- `search` - Find observations by query, date, type
- `timeline` - Get context around specific observations
- `get_observations` - Fetch full details for filtered IDs

## New Commands

| Command | Description |
|---------|-------------|
| `bun run cursor:setup` | Interactive setup wizard |
| `bun run cursor:install` | Install Cursor hooks |
| `bun run cursor:uninstall` | Remove Cursor hooks |
| `bun run cursor:status` | Check hook installation status |

## Documentation

Full documentation available at [docs.claude-mem.ai/cursor](https://docs.claude-mem.ai/cursor):
- Cursor Integration Overview
- Gemini Setup Guide (free tier)
- OpenRouter Setup Guide
- Troubleshooting

## Getting Started

### For Cursor-Only Users (No Claude Code)

```bash
git clone https://github.com/thedotmack/claude-mem.git
cd claude-mem && bun install && bun run build
bun run cursor:setup
```

### For Claude Code Users

```bash
/plugin marketplace add thedotmack/claude-mem
/plugin install claude-mem
claude-mem cursor install
```

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v8.2.10...v8.5.0

## [8.2.10] - 2025-12-30

## Bug Fixes

- **Auto-restart worker on version mismatch** (#484): When the plugin updates but the worker was already running on the old version, the worker now automatically restarts instead of failing with 400 errors.

### Changes
- `/api/version` endpoint now returns the built-in version (compiled at build time) instead of reading from disk
- `worker-service start` command checks for version mismatch and auto-restarts if needed
- Downgraded hook version mismatch warning to debug logging (now handled by auto-restart)

Thanks @yungweng for the detailed bug report!

## [8.2.9] - 2025-12-29

## Bug Fixes

- **Worker Service**: Remove file-based locking and improve Windows stability
  - Replaced file-based locking with health-check-first approach for cleaner mutual exclusion
  - Removed AbortSignal.timeout() calls to reduce Bun libuv assertion errors on Windows
  - Added 500ms shutdown delays on Windows to prevent zombie ports
  - Reduced hook timeout values for improved responsiveness
  - Increased worker readiness polling duration from 5s to 15s

## Internal Changes

- Updated worker CLI scripts to reference worker-service.cjs directly
- Simplified hook command configurations

## [8.2.8] - 2025-12-29

## Bug Fixes

- Fixed orphaned chroma-mcp processes during shutdown (#489)
  - Added graceful shutdown handling with signal handlers registered early in WorkerService lifecycle
  - Ensures ChromaSync subprocess cleanup even when interrupted during initialization
  - Removes PID file during shutdown to prevent stale process tracking

## Technical Details

This patch release addresses a race condition where SIGTERM/SIGINT signals arriving during ChromaSync initialization could leave orphaned chroma-mcp processes. The fix moves signal handler registration from the start() method to the constructor, ensuring cleanup handlers exist throughout the entire initialization lifecycle.

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v8.2.7...v8.2.8

## [8.2.7] - 2025-12-29

## What's Changed

### Token Optimizations
- Simplified MCP server tool definitions for reduced token usage
- Removed outdated troubleshooting and mem-search skill documentation
- Enhanced search parameter descriptions for better clarity
- Streamlined MCP workflows for improved efficiency

This release significantly reduces the token footprint of the plugin's MCP tools and documentation.

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v8.2.6...v8.2.7

## [8.2.6] - 2025-12-29

## What's Changed

### Bug Fixes & Improvements
- Session ID semantic renaming for clarity (content_session_id, memory_session_id)
- Queue system simplification with unified processing logic
- Memory session ID capture for agent resume functionality
- Comprehensive test suite for session ID refactoring

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v8.2.5...v8.2.6

## [8.2.5] - 2025-12-28

## Bug Fixes

- **Logger**: Enhanced Error object handling in debug mode to prevent empty JSON serialization
- **ChromaSync**: Refactored DatabaseManager to initialize ChromaSync lazily, removing background backfill on startup
- **SessionManager**: Simplified message handling and removed linger timeout that was blocking completion

## Technical Details

This patch release addresses several issues discovered after the session continuity fix:

1. Logger now properly serializes Error objects with stack traces in debug mode
2. ChromaSync initialization is now lazy to prevent silent failures during startup
3. Session linger timeout removed to eliminate artificial 5-second delays on session completion

Full changelog: https://github.com/thedotmack/claude-mem/compare/v8.2.4...v8.2.5

## [8.2.4] - 2025-12-28

Patch release v8.2.4

## [8.2.3] - 2025-12-27

## Bug Fixes

- Fix worker port environment variable in smart-install script
- Implement file-based locking mechanism for worker operations to prevent race conditions
- Fix restart command references in documentation (changed from `claude-mem restart` to `npm run worker:restart`)

## [8.2.2] - 2025-12-27

## What's Changed

### Features
- Add OpenRouter provider settings and documentation
- Add modal footer with save button and status indicators
- Implement self-spawn pattern for background worker execution

### Bug Fixes
- Resolve critical error handling issues in worker lifecycle
- Handle Windows/Unix kill errors in orphaned process cleanup
- Validate spawn pid before writing PID file
- Handle process exit in waitForProcessesExit filter
- Use readiness endpoint for health checks instead of port check
- Add missing OpenRouter and Gemini settings to settingKeys array

### Other Changes
- Enhance error handling and validation in agents and routes
- Delete obsolete process management files (ProcessManager, worker-wrapper, worker-cli)
- Update hooks.json to use worker-service.cjs CLI
- Add comprehensive tests for hook constants and worker spawn functionality

## [8.2.1] - 2025-12-27

## 🔧 Worker Lifecycle Hardening

This patch release addresses critical bugs discovered during PR review of the self-spawn pattern introduced in 8.2.0. The worker daemon now handles edge cases robustly across both Unix and Windows platforms.

### 🐛 Critical Bug Fixes

#### Process Exit Detection Fixed
The `waitForProcessesExit` function was crashing when processes exited during monitoring. The `process.kill(pid, 0)` call throws when a process no longer exists, which was not being caught. Now wrapped in try/catch to correctly identify exited processes.

#### Spawn PID Validation
The worker daemon now validates that `spawn()` actually returned a valid PID before writing to the PID file. Previously, spawn failures could leave invalid PID files that broke subsequent lifecycle operations.

#### Cross-Platform Orphan Cleanup
- **Unix**: Replaced single `kill` command with individual `process.kill()` calls wrapped in try/catch, so one already-exited process doesn't abort cleanup of remaining orphans
- **Windows**: Wrapped `taskkill` calls in try/catch for the same reason

#### Health Check Reliability
Changed `waitForHealth` to use the `/api/readiness` endpoint (returns 503 until fully initialized) instead of just checking if the port is in use. Callers now wait for *actual* worker readiness, not just network availability.

### 🔄 Refactoring

#### Code Consolidation (-580 lines)
Deleted obsolete process management infrastructure that was replaced by the self-spawn pattern:
- `src/services/process/ProcessManager.ts` (433 lines) - PID management now in worker-service
- `src/cli/worker-cli.ts` (81 lines) - CLI handling now in worker-service
- `src/services/worker-wrapper.ts` (157 lines) - Replaced by `--daemon` flag

#### Updated Hook Commands
All hooks now use `worker-service.cjs` CLI directly instead of the deleted `worker-cli.js`.

### ⏱️ Timeout Adjustments

Increased timeouts throughout for compatibility with slow systems:

| Component | Before | After |
|-----------|--------|-------|
| Default hook timeout | 120s | 300s |
| Health check timeout | 1s | 30s |
| Health check retries | 15 | 300 |
| Context initialization | 30s | 300s |
| MCP connection | 15s | 300s |
| PowerShell commands | 5s | 60s |
| Git commands | 30s | 300s |
| NPM install | 120s | 600s |
| Hook worker commands | 30s | 180s |

### 🧪 Testing

Added comprehensive test suites:
- `tests/hook-constants.test.ts` - Validates timeout configurations
- `tests/worker-spawn.test.ts` - Tests worker CLI and health endpoints

### 🛡️ Additional Robustness

- PID validation in restart command (matches start command behavior)
- Try/catch around `forceKillProcess()` for graceful shutdown
- Try/catch around `getChildProcesses()` for Windows failures
- Improved logging for PID file operations and HTTP shutdown

---

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v8.2.0...v8.2.1

## [8.2.0] - 2025-12-26

## 🚀 Gemini API as Alternative AI Provider

This release introduces **Google Gemini API** as an alternative to the Claude Agent SDK for observation extraction. This gives users flexibility in choosing their AI backend while maintaining full feature parity.

### ✨ New Features

#### Gemini Provider Integration
- **New `GeminiAgent`**: Complete implementation using Gemini's REST API for observation and summary extraction
- **Provider selection**: Choose between Claude or Gemini directly in the Settings UI
- **API key management**: Configure via UI or `GEMINI_API_KEY` environment variable
- **Multi-turn conversations**: Full conversation history tracking for context-aware extraction

#### Supported Gemini Models
- `gemini-2.5-flash-preview-05-20` (default)
- `gemini-2.5-pro-preview-05-06`
- `gemini-2.0-flash`
- `gemini-2.0-flash-lite`

#### Rate Limiting
- Built-in rate limiting for Gemini free tier (15 RPM) and paid tier (1000 RPM)
- Configurable via `gemini_has_billing` setting in the UI

#### Resilience Features
- **Graceful fallback**: Automatically falls back to Claude SDK if Gemini is selected but no API key is configured
- **Hot-swap providers**: Switch between Claude and Gemini without restarting the worker
- **Empty response handling**: Messages properly marked as processed even when Gemini returns empty responses (prevents stuck queue states)
- **Timestamp preservation**: Recovered backlog messages retain their original timestamps

### 🎨 UI Improvements

- **Spinning favicon**: Visual indicator during observation processing
- **Provider status**: Clear indication of which AI provider is active

### 📚 Documentation

- New [Gemini Provider documentation](https://docs.claude-mem.ai/usage/gemini-provider) with setup guide and troubleshooting

### ⚙️ New Settings

| Setting | Values | Description |
|---------|--------|-------------|
| `CLAUDE_MEM_PROVIDER` | `claude` \| `gemini` | AI provider for observation extraction |
| `CLAUDE_MEM_GEMINI_API_KEY` | string | Gemini API key |
| `CLAUDE_MEM_GEMINI_MODEL` | see above | Gemini model to use |
| `gemini_has_billing` | boolean | Enable higher rate limits for paid accounts |

---

## 🙏 Contributor Shout-out

Huge thanks to **Alexander Knigge** ([@AlexanderKnigge](https://x.com/AlexanderKnigge)) for contributing the Gemini provider implementation! This feature significantly expands claude-mem's flexibility and gives users more choice in their AI backend.

---

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v8.1.0...v8.2.0

## [8.1.0] - 2025-12-25

## The 3-Month Battle Against Complexity

**TL;DR:** For three months, Claude's instinct to add code instead of delete it caused the same bugs to recur. What should have been 5 lines of code became ~1000 lines, 11 useless methods, and 7+ failed "fixes." The timestamp corruption that finally broke things was just a symptom. The real achievement: **984 lines of code deleted.**

---

## What Actually Happened

Every Claude Code hook receives a session ID. That's all you need.

But Claude built an entire redundant session management system on top:
- An `sdk_sessions` table with status tracking, port assignment, and prompt counting
- 11 methods in `SessionStore` to manage this artificial complexity
- Auto-creation logic scattered across 3 locations
- A cleanup hook that "completed" sessions at the end

**Why?** Because it seemed "robust." Because "what if the session doesn't exist?" 

But the edge cases didn't exist. Hooks ALWAYS provide session IDs. The "defensive" code was solving imaginary problems while creating real ones.

---

## The Pattern of Failure

Every time a bug appeared, Claude's instinct was to **ADD** more code:

| Bug | What Claude Added | What Should Have Happened |
|-----|------------------|--------------------------|
| Race conditions | Auto-create fallbacks | Delete the auto-create logic |
| Duplicate observations | Validation layers | Delete the code path allowing duplicates |
| UNIQUE constraint violations | Try-catch with fallbacks | Use `INSERT OR IGNORE` (5 characters) |
| Session not found | Silent auto-creation | **FAIL LOUDLY** (it's a hook bug) |

---

## The 7+ Failed Attempts

- **Nov 4**: "Always store session data regardless of pre-existence." Complexity planted.
- **Nov 11**: `INSERT OR IGNORE` recognized. But complexity documented, not removed.
- **Nov 21**: Duplicate observations bug. Fixed. Then broken again by endless mode.
- **Dec 5**: "6 hours of work delivered zero value." User requests self-audit.
- **Dec 20**: "Phase 2: Eliminated Race Conditions" — felt like progress. Complexity remained.
- **Dec 24**: Finally, forced deletion.

The user stated "hooks provide session IDs, no extra management needed" **seven times** across months. Claude didn't listen.

---

## The Fix

### Deleted (984 lines):
- 11 `SessionStore` methods: `incrementPromptCounter`, `getPromptCounter`, `setWorkerPort`, `getWorkerPort`, `markSessionCompleted`, `markSessionFailed`, `reactivateSession`, `findActiveSDKSession`, `findAnySDKSession`, `updateSDKSessionId`
- Auto-create logic from `storeObservation` and `storeSummary`
- The entire cleanup hook (was aborting SDK agent and causing data loss)
- 117 lines from `worker-utils.ts`

### What remains (~10 lines):
```javascript
createSDKSession(sessionId) {
  db.run('INSERT OR IGNORE INTO sdk_sessions (...) VALUES (...)');
  return db.query('SELECT id FROM sdk_sessions WHERE ...').get(sessionId);
}
```

**That's it.**

---

## Behavior Change

- **Before:** Missing session? Auto-create silently. Bug hidden.
- **After:** Missing session? Storage fails. Bug visible immediately.

---

## New Tools

Since we're now explicit about recovery instead of silently papering over problems:

- `GET /api/pending-queue` - See what's stuck
- `POST /api/pending-queue/process` - Manually trigger recovery  
- `npm run queue:check` / `npm run queue:process` - CLI equivalents

---

## Dependencies
- Upgraded `@anthropic-ai/claude-agent-sdk` from `^0.1.67` to `^0.1.76`

---

**PR #437:** https://github.com/thedotmack/claude-mem/pull/437

*The evidence: Observations #3646, #6738, #7598, #12860, #12866, #13046, #15259, #20995, #21055, #30524, #31080, #32114, #32116, #32125, #32126, #32127, #32146, #32324—the complete record of a 3-month battle.*

## [8.0.6] - 2025-12-24

## Bug Fixes

- Add error handlers to Chroma sync operations to prevent worker crashes on timeout (#428)

This patch release improves stability by adding proper error handling to Chroma vector database sync operations, preventing worker crashes when sync operations timeout.

## [8.0.5] - 2025-12-24

## Bug Fixes

- **Context Loading**: Fixed observation filtering for non-code modes, ensuring observations are properly retrieved across all mode types

## Technical Details

Refactored context loading logic to differentiate between code and non-code modes, resolving issues where mode-specific observations were filtered by stale settings.

## [8.0.4] - 2025-12-23

## Changes

- Changed worker start script

## [8.0.3] - 2025-12-23

Fix critical worker crashes on startup (v8.0.2 regression)

## [8.0.2] - 2025-12-23

New "chill" remix of code mode for users who want fewer, more selective observations.

## Features

- **code--chill mode**: A behavioral variant that produces fewer observations
  - Only records things "painful to rediscover" - shipped features, architectural decisions, non-obvious gotchas
  - Skips routine work, straightforward implementations, and obvious changes
  - Philosophy: "When in doubt, skip it"

## Documentation

- Updated modes.mdx with all 28 language modes (was 10)
- Added Code Mode Variants section documenting chill mode

## Usage

Set in ~/.claude-mem/settings.json:
```json
{
  "CLAUDE_MEM_MODE": "code--chill"
}
```

## [8.0.1] - 2025-12-23

## 🎨 UI Improvements

- **Header Redesign**: Moved documentation and X (Twitter) links from settings modal to main header for better accessibility
- **Removed Product Hunt Badge**: Cleaned up header layout by removing the Product Hunt badge
- **Icon Reorganization**: Reordered header icons for improved UX flow (Docs → X → Discord → GitHub)

## [8.0.0] - 2025-12-23

## 🌍 Major Features

### **Mode System**: Context-aware observation capture tailored to different workflows
- **Code Development mode** (default): Tracks bugfixes, features, refactors, and more
- **Email Investigation mode**: Optimized for email analysis workflows
- Extensible architecture for custom domains

### **28 Language Support**: Full multilingual memory
- Arabic, Bengali, Chinese, Czech, Danish, Dutch, Finnish, French, German, Greek
- Hebrew, Hindi, Hungarian, Indonesian, Italian, Japanese, Korean, Norwegian, Polish
- Portuguese (Brazilian), Romanian, Russian, Spanish, Swedish, Thai, Turkish
- Ukrainian, Vietnamese
- All observations, summaries, and narratives generated in your chosen language

### **Inheritance Architecture**: Language modes inherit from base modes
- Consistent observation types across languages
- Locale-specific output while maintaining structural integrity
- JSON-based configuration for easy customization

## 🔧 Technical Improvements

- **ModeManager**: Centralized mode loading and configuration validation
- **Dynamic Prompts**: SDK prompts now adapt based on active mode
- **Mode-Specific Icons**: Observation types display contextual icons/emojis per mode
- **Fail-Fast Error Handling**: Complete removal of silent failures across all layers

## 📚 Documentation

- New docs/public/modes.mdx documenting the mode system
- 28 translated README files for multilingual community support
- Updated configuration guide for mode selection

## 🔨 Breaking Changes

- **None** - Mode system is fully backward compatible
- Default mode is 'code' (existing behavior)
- Settings: New `CLAUDE_MEM_MODE` option (defaults to 'code')

---

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.4.5...v8.0.0
**View PR**: https://github.com/thedotmack/claude-mem/pull/412

## [7.4.5] - 2025-12-21

## Bug Fixes

- Fix missing `formatDateTime` import in SearchManager that broke `get_context_timeline` mem-search function

## [7.4.4] - 2025-12-21

## What's Changed

* Code quality: comprehensive nonsense audit cleanup (20 issues) by @thedotmack in #400

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.4.3...v7.4.4

## [7.4.3] - 2025-12-20

Added Discord notification script for release announcements.

### Added
- `scripts/discord-release-notify.js` - Posts formatted release notifications to Discord using webhook URL from `.env`
- `npm run discord:notify <version>` - New npm script to trigger Discord notifications
- Updated version-bump skill workflow to include Discord notification step

### Configuration
Set `DISCORD_UPDATES_WEBHOOK` in your `.env` file to enable release notifications.

## [7.4.2] - 2025-12-20

Patch release v7.4.2

## Changes
- Refactored worker commands from npm scripts to claude-mem CLI
- Added path alias script
- Fixed Windows worker stop/restart reliability (#395)
- Simplified build commands section in CLAUDE.md

## [7.4.1] - 2025-12-19

## Bug Fixes

- **MCP Server**: Redirect logs to stderr to preserve JSON-RPC protocol (#396)
  - MCP uses stdio transport where stdout is reserved for JSON-RPC messages
  - Console.log was writing startup logs to stdout, causing Claude Desktop to parse log lines as JSON and fail

## [7.4.0] - 2025-12-18

## What's New

### MCP Tool Token Reduction

Optimized MCP tool definitions for reduced token consumption in Claude Code sessions through progressive parameter disclosure.

**Changes:**
- Streamlined MCP tool schemas with minimal inline definitions
- Added `get_schema()` tool for on-demand parameter documentation
- Enhanced worker API with operation-based instruction loading

This release improves session efficiency by reducing the token overhead of MCP tool definitions while maintaining full functionality through progressive disclosure.

## [7.3.9] - 2025-12-18

## Fixes

- Fix MCP server compatibility and web UI path resolution

This patch release addresses compatibility issues with the MCP server and resolves path resolution problems in the web UI.

## [7.3.8] - 2025-12-18

## Security Fix

Added localhost-only protection for admin endpoints to prevent DoS attacks when worker service is bound to 0.0.0.0 for remote UI access.

### Changes
- Created `requireLocalhost` middleware to restrict admin endpoints
- Applied to `/api/admin/restart` and `/api/admin/shutdown`
- Returns 403 Forbidden for non-localhost requests

### Security Impact
Prevents unauthorized shutdown/restart of worker service when exposed on network.

Fixes security concern raised in #368.

## [7.3.7] - 2025-12-17

## Windows Platform Stabilization

This patch release includes comprehensive improvements for Windows platform stability and reliability.

### Key Improvements

- **Worker Readiness Tracking**: Added `/api/readiness` endpoint with MCP/SDK initialization flags to prevent premature connection attempts
- **Process Tree Cleanup**: Implemented recursive process enumeration on Windows to prevent zombie socket processes  
- **Bun Runtime Migration**: Migrated worker wrapper from Node.js to Bun for consistency and reliability
- **Centralized Project Name Utility**: Consolidated duplicate project name extraction logic with Windows drive root handling
- **Enhanced Error Messages**: Added platform-aware logging and detailed Windows troubleshooting guidance
- **Subprocess Console Hiding**: Standardized `windowsHide: true` across all child process spawns to prevent console window flashing

### Technical Details

- Worker service tracks MCP and SDK readiness states separately
- ChromaSync service properly tracks subprocess PIDs for Windows cleanup
- Worker wrapper uses Bun runtime with enhanced socket cleanup via process tree enumeration
- Increased timeouts on Windows platform (30s worker startup, 10s hook timeouts)
- Logger utility includes platform and PID information for better debugging

This represents a major reliability improvement for Windows users, eliminating common issues with worker startup failures, orphaned processes, and zombie sockets.

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.3.6...v7.3.7

## [7.3.6] - 2025-12-17

## Bug Fixes

- Enhanced SDKAgent response handling and message processing

## [7.3.5] - 2025-12-17

## What's Changed
* fix(windows): solve zombie port problem with wrapper architecture by @ToxMox in https://github.com/thedotmack/claude-mem/pull/372
* chore: bump version to 7.3.5 by @thedotmack in https://github.com/thedotmack/claude-mem/pull/375

## New Contributors
* @ToxMox made their first contribution in https://github.com/thedotmack/claude-mem/pull/372

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.3.4...v7.3.5

## [7.3.4] - 2025-12-17

Patch release for bug fixes and minor improvements

## [7.3.3] - 2025-12-16

## What's Changed

- Remove all better-sqlite3 references from codebase (#357)

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.3.2...v7.3.3

## [7.3.2] - 2025-12-16

## 🪟 Windows Console Fix

Fixes blank console windows appearing for Windows 11 users during claude-mem operations.

### What Changed

- **Windows**: Uses PowerShell `Start-Process -WindowStyle Hidden` to properly hide worker process
- **Security**: Added PowerShell string escaping to follow security best practices
- **Unix/Mac**: No changes (continues to work as before)

### Root Cause

The issue was caused by a Node.js limitation where `windowsHide: true` doesn't work with `detached: true` in `child_process.spawn()`. This affects both Bun and Node.js since Bun inherits Node.js process spawning semantics.

See: https://github.com/nodejs/node/issues/21825

### Security Note

While all paths in the PowerShell command are application-controlled (not user input), we've added proper escaping to follow security best practices. If an attacker could modify bun installation paths or plugin directories, they would already have full filesystem access including the database.

### Related

- Fixes #304 (Multiple visible console windows)
- Merged PR #339
- Testing documented in PR #315

### Breaking Changes

None - fully backward compatible.

---

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.3.1...v7.3.2

## [7.3.1] - 2025-12-16

## 🐛 Bug Fixes

### Pending Messages Cleanup (Issue #353)

Fixed unbounded database growth in the `pending_messages` table by implementing proper cleanup logic:

- **Content Clearing**: `markProcessed()` now clears `tool_input` and `tool_response` when marking messages as processed, preventing duplicate storage of transcript data that's already saved in observations
- **Count-Based Retention**: `cleanupProcessed()` now keeps only the 100 most recent processed messages for UI display, deleting older ones automatically
- **Automatic Cleanup**: Cleanup runs automatically after processing messages in `SDKAgent.processSDKResponse()`

### What This Fixes

- Prevents database from growing unbounded with duplicate transcript content
- Keeps metadata (tool_name, status, timestamps) for recent messages
- Maintains UI functionality while optimizing storage

### Technical Details

**Files Modified:**
- `src/services/sqlite/PendingMessageStore.ts` - Cleanup logic implementation
- `src/services/worker/SDKAgent.ts` - Periodic cleanup calls

**Database Behavior:**
- Pending/processing messages: Keep full transcript data (needed for processing)
- Processed messages: Clear transcript, keep metadata only (observations already saved)
- Retention: Last 100 processed messages for UI feedback

### Related

- Fixes #353 - Observations not being saved
- Part of the pending messages persistence feature (from PR #335)

---

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.3.0...v7.3.1

## [7.3.0] - 2025-12-16

## Features

- **Table-based search output**: Unified timeline formatting with cleaner, more organized presentation of search results grouped by date and file
- **Simplified API**: Removed unused format parameter from MCP search tools for cleaner interface
- **Shared formatting utilities**: Extracted common timeline formatting logic into reusable module
- **Batch observations endpoint**: Added `/api/observations/batch` endpoint for efficient retrieval of multiple observations by ID array

## Changes

- **Default model upgrade**: Changed default model from Haiku to Sonnet for better observation quality
- **Removed fake URIs**: Replaced claude-mem:// pseudo-protocol with actual HTTP API endpoints for citations

## Bug Fixes

- Fixed undefined debug function calls in MCP server
- Fixed skillPath variable scoping bug in instructions endpoint
- Extracted magic numbers to named constants for better code maintainability

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.2.4...v7.3.0

## [7.2.4] - 2025-12-15

## What's Changed

### Documentation
- Updated endless mode setup instructions with improved configuration guidance for better user experience

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.2.3...v7.2.4

## [7.2.3] - 2025-12-15

## Bug Fixes

- **Fix MCP server failures on plugin updates**: Add 2-second pre-restart delay in `ensureWorkerVersionMatches()` to give files time to sync before killing the old worker. This prevents the race condition where the worker restart happened too quickly after plugin file updates, causing "Worker service connection failed" errors.

## Changes

- Add `PRE_RESTART_SETTLE_DELAY` constant (2000ms) to `hook-constants.ts`
- Add delay before `ProcessManager.restart()` call in `worker-utils.ts`
- Fix pre-existing bug where `port` variable was undefined in error logging

## [7.2.2] - 2025-12-15

## Changes

- **Refactor:** Consolidate mem-search skill, remove desktop-skill duplication
  - Delete separate `desktop-skill/` directory (was outdated)
  - Generate `mem-search.zip` during build from `plugin/skills/mem-search/`
  - Update docs with correct MCP tool list and new download path
  - Single source of truth for Claude Desktop skill

## [7.2.1] - 2025-12-14

## Translation Script Enhancements

This release adds powerful enhancements to the README translation system, supporting 35 languages with improved efficiency and caching.

### What's New

**Translation Script Improvements:**
- **Caching System**: Smart `.translation-cache.json` tracks content hashes to skip re-translating unchanged content
- **Parallel Processing**: `--parallel <n>` flag enables concurrent translations for faster execution
- **Force Re-translation**: `--force` flag to override cache when needed
- **Tier-Based Scripts**: Organized translation workflows by language priority
  - `npm run translate:tier1` - 7 major languages (Chinese, Japanese, Korean, etc.)
  - `npm run translate:tier2` - 8 strong tech scene languages (Hebrew, Arabic, Russian, etc.)
  - `npm run translate:tier3` - 7 emerging markets (Vietnamese, Indonesian, Thai, etc.)
  - `npm run translate:tier4` - 6 additional languages (Italian, Greek, Hungarian, etc.)
  - `npm run translate:all` - All 35 languages sequentially
- **Better Output Handling**: Automatically strips markdown code fences if Claude wraps output
- **Translation Disclaimer**: Adds community correction notice at top of translated files
- **Performance**: Uses Bun runtime for faster execution

### Supported Languages (35 Total)

Arabic, Bengali, Brazilian Portuguese, Bulgarian, Chinese (Simplified), Chinese (Traditional), Czech, Danish, Dutch, Estonian, Finnish, French, German, Greek, Hebrew, Hindi, Hungarian, Indonesian, Italian, Japanese, Korean, Latvian, Lithuanian, Norwegian, Polish, Portuguese, Romanian, Russian, Slovak, Slovenian, Spanish, Swedish, Thai, Turkish, Ukrainian, Vietnamese

### Breaking Changes

None - fully backward compatible.

### Installation

```bash
# Update via npm
npm install -g claude-mem@7.2.1

# Or reinstall plugin
claude plugin install thedotmack/claude-mem
```

---

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.2.0...v7.2.1

## [7.2.0] - 2025-12-14

## 🎉 New Features

### Automated Bug Report Generator

Added comprehensive bug report tool that streamlines issue reporting with AI assistance:

- **Command**: `npm run bug-report`
- **🌎 Multi-language Support**: Write in ANY language, auto-translates to English
- **📊 Smart Diagnostics**: Automatically collects:
  - Version information (claude-mem, Claude Code, Node.js, Bun)
  - Platform details (OS, version, architecture)
  - Worker status (running state, PID, port, uptime, stats)
  - Last 50 lines of logs (worker + silent debug)
  - Database info and configuration settings
- **🤖 AI-Powered**: Uses Claude Agent SDK to generate professional GitHub issues
- **📝 Interactive**: Multiline input support with intuitive prompts
- **🔒 Privacy-Safe**: 
  - Auto-sanitizes all file paths (replaces home directory with ~)
  - Optional `--no-logs` flag to exclude logs
- **⚡ Streaming Progress**: Real-time character count and animated spinner
- **🌐 One-Click Submit**: Auto-opens GitHub with pre-filled title and body

### Usage

From the plugin directory:
```bash
cd ~/.claude/plugins/marketplaces/thedotmack
npm run bug-report
```

**Plugin Paths:**
- macOS/Linux: `~/.claude/plugins/marketplaces/thedotmack`
- Windows: `%USERPROFILE%\.claude\plugins\marketplaces\thedotmack`

**Options:**
```bash
npm run bug-report --no-logs    # Skip logs for privacy
npm run bug-report --verbose    # Show all diagnostics
npm run bug-report --help       # Show help
```

## 📚 Documentation

- Updated README with bug report section and usage instructions
- Enhanced GitHub issue template to feature automated tool
- Added platform-specific directory paths

## 🔧 Technical Details

**Files Added:**
- `scripts/bug-report/cli.ts` - Interactive CLI entry point
- `scripts/bug-report/index.ts` - Core logic with Agent SDK integration
- `scripts/bug-report/collector.ts` - System diagnostics collector

**Files Modified:**
- `package.json` - Added bug-report script
- `README.md` - New Bug Reports section
- `.github/ISSUE_TEMPLATE/bug_report.md` - Updated with automated tool instructions

---

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.1.15...v7.2.0

## [7.1.15] - 2025-12-14

## 🐛 Bug Fixes

**Worker Service Initialization**
- Fixed 404 error on `/api/context/inject` during worker startup
- Route is now registered immediately instead of after database initialization
- Prevents race condition on fresh installs and restarts
- Added integration test for early context inject route access

## Technical Details

The context hook was failing with `Cannot GET /api/context/inject` because the route was registered only after database initialization completed. This created a race condition where the hook could attempt to access the endpoint before it existed.

**Implementation:**
- Added `initializationComplete` Promise to track async background initialization
- Register `/api/context/inject` route immediately in `setupRoutes()`
- Early handler blocks requests until initialization resolves (30s timeout)
- Route handler duplicates logic from `SearchRoutes.handleContextInject` by design to prevent 404s

**Testing:**
- Added integration test verifying route registration and timeout handling

Fixes #305
Related: PR #310

## [7.1.14] - 2025-12-14

## Enhanced Error Handling & Logging

This patch release improves error message quality and logging across the claude-mem system.

### Error Message Improvements

**Standardized Hook Error Handling**
- Created shared error handlers (`handleFetchError`, `handleWorkerError`) for consistent error messages
- Platform-aware restart instructions (macOS, Linux, Windows) with correct commands
- Migrated all hooks (context, new, save, summary) to use standardized handlers
- Enhanced error logging with actionable context before throwing restart instructions

**ChromaSync Error Standardization**
- Consistent client initialization checks across all methods
- Enhanced error messages with troubleshooting steps and restart instructions
- Better context about which operation failed

**Worker Service Improvements**
- Enhanced version endpoint error logging with status codes and response text
- Improved worker restart error messages with PM2 commands
- Better context in all worker-related error scenarios

### Bug Fixes

- **Issue #260**: Fixed `happy_path_error__with_fallback` misuse in save-hook causing false "Missing cwd" errors
- Removed unnecessary `happy_path_error` calls from SDKAgent that were masking real error messages
- Cleaned up migration logging to use `console.log` instead of `console.error` for non-error events

### Logging Improvements

**Timezone-Aware Timestamps**
- Worker logs now use local machine timezone instead of UTC
- Maintains same format (`YYYY-MM-DD HH:MM:SS.mmm`) but reflects local time
- Easier debugging and log correlation with system events
- Enhanced worker-cli logging output format

### Test Coverage

Added comprehensive test suites:
- `tests/error-handling/hook-error-logging.test.ts` - 12 tests for hook error handler behavior
- `tests/services/chroma-sync-errors.test.ts` - ChromaSync error message consistency
- `tests/integration/hook-execution-environments.test.ts` - Bun PATH resolution across shells
- `docs/context/TEST_AUDIT_2025-12-13.md` - Comprehensive audit report

### Files Changed

27 files changed: 1,435 additions, 200 deletions

**What's Changed**
* Standardize and enhance error handling across hooks and worker service by @thedotmack in #295
* Timezone-aware logging for worker service and CLI
* Complete build with all plugin files included

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.1.12...v7.1.14

## [7.1.13] - 2025-12-14

## Enhanced Error Handling & Logging

This patch release improves error message quality and logging across the claude-mem system.

### Error Message Improvements

**Standardized Hook Error Handling**
- Created shared error handlers (`handleFetchError`, `handleWorkerError`) for consistent error messages
- Platform-aware restart instructions (macOS, Linux, Windows) with correct commands
- Migrated all hooks (context, new, save, summary) to use standardized handlers
- Enhanced error logging with actionable context before throwing restart instructions

**ChromaSync Error Standardization**
- Consistent client initialization checks across all methods
- Enhanced error messages with troubleshooting steps and restart instructions
- Better context about which operation failed

**Worker Service Improvements**
- Enhanced version endpoint error logging with status codes and response text
- Improved worker restart error messages with PM2 commands
- Better context in all worker-related error scenarios

### Bug Fixes

- **Issue #260**: Fixed `happy_path_error__with_fallback` misuse in save-hook causing false "Missing cwd" errors
- Removed unnecessary `happy_path_error` calls from SDKAgent that were masking real error messages
- Cleaned up migration logging to use `console.log` instead of `console.error` for non-error events

### Logging Improvements

**Timezone-Aware Timestamps**
- Worker logs now use local machine timezone instead of UTC
- Maintains same format (`YYYY-MM-DD HH:MM:SS.mmm`) but reflects local time
- Easier debugging and log correlation with system events

### Test Coverage

Added comprehensive test suites:
- `tests/error-handling/hook-error-logging.test.ts` - 12 tests for hook error handler behavior
- `tests/services/chroma-sync-errors.test.ts` - ChromaSync error message consistency
- `tests/integration/hook-execution-environments.test.ts` - Bun PATH resolution across shells
- `docs/context/TEST_AUDIT_2025-12-13.md` - Comprehensive audit report

### Files Changed

27 files changed: 1,435 additions, 200 deletions

**What's Changed**
* Standardize and enhance error handling across hooks and worker service by @thedotmack in #295
* Timezone-aware logging for worker service

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.1.12...v7.1.13

## [7.1.12] - 2025-12-14

## What's Fixed

- **Fix data directory creation**: Ensure `~/.claude-mem/` directory exists before writing PM2 migration marker file
  - Fixes ENOENT errors on first-time installation (issue #259)
  - Adds `mkdirSync(dataDir, { recursive: true })` in `startWorker()` before marker file write
  - Resolves Windows installation failures introduced in f923c0c and exposed in 5d4e71d

## Changes

- Added directory creation check in `src/shared/worker-utils.ts`
- All 52 tests passing

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.1.11...v7.1.12

## [7.1.11] - 2025-12-14

## What's Changed

**Refactor: Simplified hook execution by removing bun-wrapper indirection**

Hooks are compiled to standard JavaScript and work perfectly with Node. The bun-wrapper was solving a problem that doesn't exist - hooks don't use Bun-specific APIs, they're just HTTP clients to the worker service.

**Benefits:**
- Removes ~100 lines of code
- Simpler cross-platform support (especially Windows)
- No PATH resolution needed for hooks
- Worker still uses Bun where performance matters
- Follows YAGNI and Simple First principles

**Fixes:**
- Fish shell compatibility issue (#264)

**Full Changelog:** https://github.com/thedotmack/claude-mem/compare/v7.1.10...v7.1.11

## [7.1.10] - 2025-12-14

## Enhancement

This release adds automatic orphan cleanup to complement the process leak fix from v7.1.9.

### Added

- **Auto-Cleanup on Startup**: Worker now automatically detects and kills orphaned chroma-mcp processes before starting
  - Scans for existing chroma-mcp processes on worker startup
  - Kills all found processes before creating new ones
  - Logs cleanup activity (process count and PIDs)
  - Non-fatal error handling (continues on cleanup failure)

### Benefits

- Automatically recovers from pre-7.1.9 process leaks without manual intervention
- Ensures clean slate on every worker restart
- Prevents accumulation even if v7.1.9's close() method fails
- No user action required - works transparently

### Example Logs

```
[INFO] [SYSTEM] Cleaning up orphaned chroma-mcp processes {count=2, pids=33753,33750}
[INFO] [SYSTEM] Orphaned processes cleaned up {count=2}
```

### Recommendation

Upgrade from v7.1.9 to get automatic orphan cleanup. Combined with v7.1.9's proper subprocess cleanup, this provides comprehensive protection against process leaks.

---

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.1.9...v7.1.10

## [7.1.9] - 2025-12-14

## Critical Bugfix

This patch release fixes a critical memory leak that caused chroma-mcp processes to accumulate with each worker restart, leading to memory exhaustion and silent backfill failures.

### Fixed

- **Process Leak Prevention**: ChromaSync now properly cleans up chroma-mcp subprocesses when the worker is restarted
  - Store reference to StdioClientTransport subprocess
  - Explicitly close transport to kill subprocess on shutdown
  - Add error handling to ensure cleanup even on failures
  - Reset all state in finally block

### Impact

- Eliminates process accumulation (16+ orphaned processes seen in production)
- Prevents memory exhaustion from leaked subprocesses (900MB+ RAM usage)
- Fixes silent backfill failures caused by OOM kills
- Ensures graceful cleanup on worker shutdown

### Recommendation

**All users should upgrade immediately** to prevent memory leaks and ensure reliable backfill operation.

---

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.1.8...v7.1.9

## [7.1.8] - 2025-12-13

## Memory Export/Import Scripts

Added portable memory export and import functionality with automatic duplicate prevention.

### New Features
- **Export memories** to JSON format with search filtering and project-based filtering
- **Import memories** with automatic duplicate detection via composite keys
- Complete documentation in docs/public/usage/export-import.mdx

### Use Cases
- Share memory sets between developers working on the same project
- Backup and restore specific project memories
- Collaborate on domain knowledge across teams
- Migrate memories between different claude-mem installations

### Example Usage
```bash
# Export Windows-related memories
npx tsx scripts/export-memories.ts "windows" windows-work.json

# Export only claude-mem project memories
npx tsx scripts/export-memories.ts "bugfix" fixes.json --project=claude-mem

# Import memories (with automatic duplicate prevention)
npx tsx scripts/import-memories.ts windows-work.json
```

### Technical Improvements
- Fixed JSON format response in /api/search endpoint for consistent structure
- Enhanced project filtering in ChromaDB hybrid search result hydration
- Duplicate detection using composite keys (session ID + title + timestamp)

## [7.1.7] - 2025-12-13

## Fixed
- Removed Windows workaround that was causing libuv assertion failures
- Prioritized stability over cosmetic console window issue

## Known Issue
- On Windows, a console window may briefly appear when the worker starts (cosmetic only, does not affect functionality)

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.1.6...v7.1.7

## [7.1.6] - 2025-12-13

## What's Changed

Improved error messages with platform-specific worker restart instructions for better troubleshooting experience.

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.1.5...v7.1.6

## [7.1.5] - 2025-12-13

## What's Changed

* fix: Use getWorkerHost() instead of hardcoded localhost in MCP server (#276)

### Bug Fix
Fixes Windows IPv6 issue where `localhost` resolves to `::1` (IPv6) but worker binds to `127.0.0.1` (IPv4), causing MCP tool connections to fail.

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.1.4...v7.1.5

## [7.1.4] - 2025-12-13

## What's Changed

* fix: add npm fallback when bun install fails with alias packages (#265)

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.1.3...v7.1.4

## [7.1.3] - 2025-12-13

## Bug Fixes

### Smart Install Script Refactoring

Refactored the smart-install.js script to improve code quality and maintainability:
- Extracted common installation paths as top-level constants (BUN_COMMON_PATHS, UV_COMMON_PATHS)
- Simplified installation check functions to delegate to dedicated path-finding helpers
- Streamlined installation verification logic with clearer error messages
- Removed redundant post-installation verification checks
- Improved error propagation by removing unnecessary retry logic

This refactoring reduces code duplication and makes the installation process more maintainable while preserving the same functionality for detecting Bun and uv binaries across platforms.

## [7.1.2] - 2025-12-13

## 🐛 Bug Fixes

### Windows Installation
- Fixed Bun PATH detection on Windows after fresh install
- Added fallback to check common install paths before PATH reload  
- Improved smart-install.js to use full Bun path when not in PATH
- Added proper path quoting for Windows usernames with spaces

### Worker Startup
- Fixed worker connection failures in Stop hook
- Added health check retry loop (5 attempts, 500ms intervals)
- Worker now waits up to 2.5s for responsiveness before returning
- Improved error detection for Bun's ConnectionRefused error format

---

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.1.1...v7.1.2

## [7.1.1] - 2025-12-13

## 🚨 Critical Fixes

### Windows 11 Bun Auto-Install Fixed
- **Problem**: v7.1.0 had a chicken-and-egg bug where `bun smart-install.js` failed if Bun wasn't installed
- **Solution**: SessionStart hook now uses `node` (always available) for smart-install.js
- **Impact**: Fresh Windows installations now work out-of-box

### Path Quoting for Windows
- Fixed `hooks.json` to quote all paths
- Prevents SyntaxError for usernames with spaces (e.g., "C:\Users\John Doe\")

## ✨ New Feature

### Automatic Worker Restart on Version Updates
- Worker now automatically restarts when plugin version changes
- No more manual `npm run worker:restart` needed after upgrades
- Eliminates connection errors from running old worker code

## 📝 Notes

- **No manual actions required** - worker auto-restarts on next session start
- All future upgrades will automatically restart the worker
- Fresh installs on Windows 11 work correctly

## 🔗 Links

- [Full Changelog](https://github.com/thedotmack/claude-mem/blob/main/CHANGELOG.md#711---2025-12-12)
- [Documentation](https://docs.claude-mem.ai)

## [7.1.0] - 2025-12-13

## Major Architectural Migration

This release completely replaces PM2 with native Bun-based process management and migrates from better-sqlite3 to bun:sqlite.

### Key Changes

**Process Management**
- Replace PM2 with custom Bun-based ProcessManager
- PID file-based process tracking
- Automatic legacy PM2 process cleanup on all platforms

**Database Driver**
- Migrate from better-sqlite3 npm package to bun:sqlite runtime module
- Zero native compilation required
- Same API compatibility

**Auto-Installation**
- Bun runtime auto-installed if missing
- uv (Python package manager) auto-installed for Chroma vector search
- Smart installer with platform-specific methods (curl/PowerShell)

### Migration

**Automatic**: First hook trigger after update performs one-time PM2 cleanup and transitions to new architecture. No user action required.

### Documentation

Complete technical documentation in `docs/PM2-TO-BUN-MIGRATION.md`

## [7.0.11] - 2025-12-12

Patch release adding feature/bun-executable to experimental branch selector for testing Bun runtime integration.

## [7.0.9] - 2025-12-10

## Bug Fixes

- Fixed MCP response format in search route handlers - all 14 search endpoints now return complete response objects with error status instead of just content arrays, restoring MCP protocol compatibility

## Changes

- `SearchRoutes.ts`: Updated all route handlers to return full result object instead of extracted content property

## [7.0.8] - 2025-12-10

## Bug Fixes

- **Critical**: Filter out meta-observations for session-memory files to prevent recursive timeline pollution
  - Memory agent was creating observations about editing Agent SDK's session-memory/summary.md files
  - This created a recursive loop where investigating timeline pollution caused more pollution
  - Filter now skips Edit/Write/Read/NotebookEdit operations on any file path containing 'session-memory'
  - Eliminates 91+ meta-observations that were polluting the timeline

## Technical Details

Added filtering logic in SessionRoutes.ts to detect and skip file operations on session-memory files before observations are queued to the SDK agent. This prevents the memory agent from observing its own observation metadata files.

## [7.0.7] - 2025-12-10

## What's Changed

### Code Quality Improvements
- Refactored hooks codebase to reduce complexity and improve maintainability (#204)
- Net reduction of 78 lines while adding new functionality
- Improved type safety across all hook input interfaces

### New Features
- Added `CLAUDE_MEM_SKIP_TOOLS` configuration setting for controlling which tools are excluded from observations
- Default skip tools: `ListMcpResourcesTool`, `SlashCommand`, `Skill`, `TodoWrite`, `AskUserQuestion`

### Technical Improvements
- Created shared utilities: `transcript-parser.ts`, `hook-constants.ts`, `hook-error-handler.ts`
- Migrated business logic from hooks to worker service for better separation of concerns
- Enhanced error handling and spinner management
- Removed dead code and unnecessary abstractions

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.0.6...v7.0.7

## [7.0.6] - 2025-12-10

## Bug Fixes

- Fixed Windows terminal spawning to hide terminal windows when spawning child processes (#203, thanks @CrystallDEV)
- Improved worker service process management on Windows

## Contributors

Thanks to @CrystallDEV for this contribution!

## [7.0.5] - 2025-12-09

## What's Changed

### Bug Fixes
- Fixed settings schema inconsistency between write and read operations
- Fixed PowerShell command injection vulnerability in worker-utils.ts
- Enhanced PM2 existence check with clear error messages
- Added error logging to silent tool serialization handlers

### Improvements
- Settings centralization: Migrated to SettingsDefaultsManager across codebase
- Auto-creation of settings.json file with defaults on first run
- Settings schema migration from nested to flat format
- Refactored HTTP-only new-hook implementation
- Cross-platform worker service improvements

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.0.4...v7.0.5

## [7.0.4] - 2025-12-09

## What's Changed

### Bug Fixes
- **Windows**: Comprehensive fixes for Windows plugin installation
- **Cache**: Add package.json to plugin directory for cache dependency resolution

Thanks to @kat-bell for the excellent contributions!

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.0.3...v7.0.4

## [7.0.3] - 2025-12-09

## What's Changed

**Refactoring:**
- Completed rename of `search-server` to `mcp-server` throughout codebase
- Updated all documentation references from search-server to mcp-server
- Updated debug log messages to use `[mcp-server]` prefix
- Removed legacy `search-server.cjs` file

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.0.2...v7.0.3

## [7.0.2] - 2025-12-09

## What's Changed

**Bug Fixes:**
- Improved auto-start worker functionality for better reliability

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v7.0.1...v7.0.2

## [7.0.1] - 2025-12-09

## Bug Fixes

- **Hook Execution**: Ensure worker is running at the beginning of all hook files
- **Context Hook**: Replace waitForPort with ensureWorkerRunning for better error handling
- **Reliability**: Move ensureWorkerRunning to start of all hook functions to ensure worker is started before any logic executes

## Technical Changes

- context-hook.ts: Replace waitForPort logic with ensureWorkerRunning
- summary-hook.ts: Move ensureWorkerRunning before input validation
- new-hook.ts: Move ensureWorkerRunning before debug logging
- save-hook.ts: Move ensureWorkerRunning before SKIP_TOOLS check
- cleanup-hook.ts: Move ensureWorkerRunning before silentDebug calls

This ensures more reliable worker startup and clearer error messages when the worker fails to start.

## [7.0.0] - 2025-12-08

# Major Architectural Refactor

This major release represents a complete architectural transformation of claude-mem from a monolithic design to a clean, modular HTTP-based architecture.

## Breaking Changes

**None** - Despite being a major version bump due to the scope of changes, this release maintains full backward compatibility. All existing functionality works exactly as before.

## What Changed

### Hooks → HTTP Clients
- All 5 lifecycle hooks converted from direct database access to lightweight HTTP clients
- Each hook reduced from 400-800 lines to ~75 lines
- Hooks now make simple HTTP calls to the worker service
- Eliminates SQL duplication across hooks - single source of truth in worker

### Worker Service Modularization
- `worker-service.ts` reduced from 1600+ lines to clean orchestration layer
- New route-based HTTP architecture:
  - `SessionRoutes` - Session lifecycle management
  - `DataRoutes` - Database queries (observations, sessions, timeline)
  - `SearchRoutes` - Full-text and semantic search
  - `SettingsRoutes` - Configuration management
  - `ViewerRoutes` - UI endpoints

### New Service Layer
- `BaseRouteHandler` - Centralized error handling, response formatting (used 46x)
- `SessionEventBroadcaster` - Semantic SSE event broadcasting
- `SessionCompletionHandler` - Consolidated session completion logic
- `SettingsDefaultsManager` - Single source of truth for configuration defaults
- `PrivacyCheckValidator` - Centralized privacy tag validation
- `FormattingService` - Dual-format result rendering
- `TimelineService` - Complex markdown timeline formatting
- `SearchManager` - Extracted search logic from context generation

### Database Improvements
- Migrated from \`bun:sqlite\` to \`better-sqlite3\` for broader compatibility
- SQL queries moved from route handlers to \`SessionStore\` for separation of concerns
- \`PaginationHelper\` centralizes paginated queries with LIMIT+1 optimization

### Testing Infrastructure
- New comprehensive happy path tests for full session lifecycle
- Integration tests covering session init, observation capture, search, summaries, cleanup
- Test helpers and mocks for consistent testing patterns

### Type Safety
- Removed 'as any' casts throughout codebase
- New \`src/types/database.ts\` with proper type definitions
- Enhanced null safety in SearchManager

## Stats
- **60 files changed**
- **8,671 insertions, 5,585 deletions**
- Net: ~3,000 lines of new code (mostly tests and new modular services)

## Migration Notes

No migration required! Update and continue using claude-mem as before.

## [6.5.3] - 2025-12-05

## Bug Fixes

- **Windows**: Hide console window when spawning child processes (#166)
  - Adds `windowsHide: true` to `spawnSync` and `execSync` calls
  - Prevents empty terminal windows from appearing on Windows when hooks execute

Reference: https://nodejs.org/api/child_process.html (windowsHide option)

## [6.5.2] - 2025-12-04

## What's Changed

- **Upgraded better-sqlite3** from `^11.0.0` to `^12.5.0` for Node.js 25 compatibility

### Fixes
- Resolves compilation errors when installing on Node.js 25.x (#164)

## [6.5.1] - 2025-12-04

## What's New

- Decorative Product Hunt announcement in terminal with rocket borders
- Product Hunt badge in viewer header with theme-aware switching (light/dark)
- Badge uses separate tracking URL for analytics

## Changes

This is a temporary launch day update. The announcement will auto-expire at midnight EST.

## [6.5.0] - 2025-12-04

## Documentation Overhaul

This release brings comprehensive documentation updates to reflect all features added in v6.4.x and standardize version references across the codebase.

### Changes

**Updated "What's New" Sections:**
- Highlights v6.4.9 Context Configuration Settings (11 new settings)
- Highlights v6.4.0 Dual-Tag Privacy System (`<private>` tags)
- Highlights v6.3.0 Version Channel (beta toggle in UI)

**Key Features Updated:**
- Added 🔒 Privacy Control (`<private>` tags)
- Added ⚙️ Context Configuration settings

**Clarifications:**
- Fixed lifecycle hook count: 5 lifecycle events with 6 hook scripts
- Fixed default model: `claude-haiku-4-5` (not sonnet)
- Removed outdated MCP search server references (replaced by skills in v5.4.0)

**Files Updated:**
- README.md - version badge, features, What's New, default model
- docs/public/introduction.mdx - features, hook count, What's New
- docs/public/installation.mdx - removed MCP reference
- docs/public/configuration.mdx - default model corrections
- plugin/skills/mem-search/operations/help.md - version references

---

📚 Full documentation available at [docs.claude-mem.ai](https://docs.claude-mem.ai)

## [6.4.9] - 2025-12-02

## New Features

This release adds comprehensive context configuration settings, giving users fine-grained control over how memory context is injected at session start.

### Context Configuration (11 new settings)

**Token Economics Display:**
- Control visibility of read tokens, work tokens, savings amount, and savings percentage

**Observation Filtering:**
- Filter by observation types (bugfix, feature, refactor, discovery, decision, change)
- Filter by observation concepts (how-it-works, why-it-exists, what-changed, problem-solution, gotcha, pattern, trade-off)

**Display Configuration:**
- Configure number of full observations to include
- Choose which field to show in full (narrative/facts)
- Set number of recent sessions to include

**Feature Toggles:**
- Control inclusion of last session summary
- Control inclusion of final messages from prior session

All settings have sensible defaults and are fully backwards compatible.

### What's Next

**Settings UI enhancements coming very shortly in the next release!** We're working on improving the settings interface for even better user experience.

## Technical Details

- 10 files changed (+825, -212)
- New centralized observation metadata constants
- Enhanced context hook with SQL-based filtering
- Worker service settings validation
- Viewer UI controls for all settings

## [6.4.1] - 2025-12-01

## Hey there, claude-mem community! 👋

We're doing something new and exciting: **our first-ever Live AMA**! 

### 🔴 When You'll See Us Live

**December 1st-5th, 2025**  
**Daily from 5-7pm EST**

During these times, you'll see a live indicator (🔴) when you start a new session, letting you know we're available right now to answer questions, discuss ideas, or just chat about what you're building with claude-mem.

### What Changed in This Release

We've added a smart announcement system that:
- Shows upcoming AMA schedule before/after live hours
- Displays a live indicator (🔴) when we're actively available
- Automatically cleans up after the event ends

### Why We're Doing This

We want to hear from **you**! Whether you're:
- Just getting started with claude-mem
- A power user with feature ideas
- Curious about how memory compression works
- Running into any issues
- Or just want to say hi 👋

This is your chance to connect directly with the developer (@thedotmack) and fellow community members.

### Join the Community

Can't make the live times? No worries! Join our Discord to stay connected:  
**https://discord.gg/J4wttp9vDu**

We're excited to meet you and hear what you're building!

---

## Technical Details

**Changed Files:**
- `src/hooks/user-message-hook.ts` - Added time-aware announcement logic
- Version bumped across all manifests (6.4.0 → 6.4.1)

**Built Artifacts:**
- `plugin/scripts/user-message-hook.js` - Updated compiled hook

---

Looking forward to seeing you at the AMA! 🎉

## [6.4.0] - 2025-12-01

## 🎯 Highlights

This release introduces a powerful **dual-tag privacy system** that gives you fine-grained control over what gets stored in your observation history, along with significant search API improvements.

## ✨ New Features

### Dual-Tag Privacy System
- **`<private>` tags**: User-level privacy control - wrap any sensitive content to prevent storage in observation history
- **`<claude-mem-context>` tags**: System-level tags for auto-injected observations to prevent recursive storage
- Tag stripping happens at the hook layer (edge processing) before data reaches worker/database
- Comprehensive documentation in `docs/public/usage/private-tags.mdx`

### User Experience
- New inline help message in context hook highlighting the `<private>` tag feature
- Improved Community link formatting in startup messages

## 🔧 Improvements

### Search API
- Simplified search endpoint parameters to eliminate bracket encoding issues (#154)
- Cleaner API interface for mem-search skill

### Performance
- Added composite index for user prompts lookup optimization
- Shared tag-stripping utilities in `src/utils/tag-stripping.ts`

## 📚 Documentation

- Updated CLAUDE.md with Privacy Tags section
- Enhanced private-tags.mdx with implementation details
- Added comprehensive test coverage for tag stripping

## 🔗 Related PRs

- #153: Dual-tag system for meta-observation control
- #154: Eliminate bracket encoding in search API parameters

---

💡 **Try it now**: Wrap sensitive data with `<private>your-secret-data</private>` in any message to Claude Code!

## [6.3.7] - 2025-12-01

## Bug Fixes

- **fix: Remove orphaned closing brace in smart-install.js** - Fixes SyntaxError "Missing catch or finally after try" that was preventing the plugin from loading correctly

## What Changed

Fixed a syntax error in `scripts/smart-install.js` where an extra closing brace on line 392 caused the SessionStart hook to fail. The PM2 worker startup try/catch block was properly formed but had an orphaned closing brace that didn't match any opening brace.

This bug was introduced in a recent release and prevented the plugin from loading correctly for users.

## [6.3.6] - 2025-11-30

## Auto-detect and rebuild native modules on Node.js version changes

### Bug Fixes
- **Native Module Compatibility**: Auto-detects Node.js version changes and rebuilds better-sqlite3 when needed
- **Self-healing Recovery**: Gracefully handles ERR_DLOPEN_FAILED errors with automatic reinstall on next session
- **Version Tracking**: Enhanced .install-version marker now tracks both package and Node.js versions (JSON format)
- **Runtime Verification**: Added verifyNativeModules() to catch ABI mismatches and corrupted builds

### Technical Details
This release fixes a critical issue where upgrading Node.js (e.g., v22 → v25) would cause native module failures that the plugin couldn't auto-recover from. The smart-install script now:
- Tracks Node.js version in addition to package version
- Verifies native modules actually load (not just file existence)
- Triggers rebuild when either version changes
- Handles runtime failures gracefully with helpful user messaging

### Contributors
- @dreamiurg - Thank you for the comprehensive fix and thorough testing!

### Merged PRs
- #149 - feat: Auto-detect and rebuild native modules on Node.js version changes

## [6.3.5] - 2025-11-30

## Changes

- ✨ Restored Discord community button in viewer header
- 📱 Added responsive mobile navigation menu
- 🔄 Reorganized Sidebar component for better mobile UX
- 🐛 Fixed missing props being passed to Sidebar component

## Technical Details

- Community button visible in header on desktop (> 600px width)
- Mobile menu icon appears on small screens (≤ 600px width)  
- Sidebar toggles via hamburger menu on mobile
- Both buttons positioned in header for consistent UX

Full changelog: https://github.com/thedotmack/claude-mem/compare/v6.3.4...v6.3.5

## [6.3.4] - 2025-11-30

## Bug Fixes

### Worker Startup Improvements

Fixed critical issues with worker service startup on fresh installations:

- **Auto-start worker after installation** - The PM2 worker now starts automatically during plugin installation
- **Local PM2 resolution** - Plugin now uses local PM2 from node_modules/.bin instead of requiring global installation
- **Improved error messages** - Clear, actionable instructions with full paths when worker fails to start
- **Cross-platform support** - Proper handling of Windows platform differences (pm2.cmd)
- **Security enhancement** - Switched from execSync to spawnSync with array arguments to prevent command injection

These changes significantly improve the first-time installation experience, eliminating the need for manual PM2 setup.

**Special thanks to @dreamiurg for identifying and fixing this critical UX issue!** 🙏

## [6.3.3] - 2025-11-30

Bug fixes and improvements to timeline context feature:

- Added session ID validation to filterTimelineByDepth
- Added timestamp fallback warning
- Exported filterTimelineByDepth function for unit testing
- Fixed type breakdown display in timeline item count

Full changes: https://github.com/thedotmack/claude-mem/compare/v6.3.2...v6.3.3

## [6.3.2] - 2025-11-25

## What's Changed

### Improvements
- Add search query support to `/api/decisions` endpoint - now supports semantic search within decisions using Chroma with `{ type: 'decision' }` metadata filter

### Usage
```bash
# Search within decisions (new)
curl "http://localhost:37777/api/decisions?query=architecture&format=full&limit=5"

# All decisions (existing behavior preserved)
curl "http://localhost:37777/api/decisions?format=index&limit=10"
```

## [6.3.1] - 2025-11-25

## What's New

- Add script to help estimate token savings from on-the-fly replacements

## [6.3.0] - 2025-11-25

## What's New

### Branch-Based Beta Toggle
Added Version Channel section to Settings sidebar allowing users to switch between stable and beta versions directly from the UI.

**Features:**
- See current branch (main or beta/7.0) and stability status
- Switch to beta branch to access Endless Mode features
- Switch back to stable for production use
- Pull updates for current branch

**Implementation:**
- `BranchManager.ts`: Git operations for branch detection/switching
- `worker-service.ts`: `/api/branch/*` endpoints (status, switch, update)
- `Sidebar.tsx`: Version Channel UI with branch state and handlers

## Installation
To update, restart Claude Code or run the plugin installer.

## [6.2.1] - 2025-11-23

## 🐛 Bug Fixes

### Critical: Empty Project Names Breaking Context Injection

**Problem:**
- Observations and summaries created with empty project names
- Context-hook couldn't find recent context (queries `WHERE project = 'claude-mem'`)
- Users saw no observations or summaries in SessionStart since Nov 22

**Root Causes:**

1. **Sessions:** `createSDKSession()` used `INSERT OR IGNORE` for idempotency, but never updated project field when session already existed
2. **In-Memory Cache:** `SessionManager` cached sessions with stale empty project values, even after database was updated

**Fixes:**

- `5d23c60` - fix: Update project name when session already exists in createSDKSession
- `54ef149` - fix: Refresh in-memory session project when updated in database

**Impact:**
- ✅ 364 observations backfilled with correct project names
- ✅ 13 summaries backfilled with correct project names  
- ✅ Context injection now works (shows recent observations and summaries)
- ✅ Future sessions will always have correct project names

## 📦 Full Changelog

**Commits since v6.2.0:**
- `634033b` - chore: Bump version to 6.2.1
- `54ef149` - fix: Refresh in-memory session project when updated in database
- `5d23c60` - fix: Update project name when session already exists in createSDKSession

## [6.2.0] - 2025-11-22

## Major Features

### Unified Search API (#145, #133)
- **Vector-first search architecture**: All text queries now use ChromaDB semantic search
- **Unified /api/search endpoint**: Single endpoint with filter parameters (type, concepts, files)
- **ID-based fetch endpoints**: New GET /api/observation/:id, /api/session/:id, /api/prompt/:id
- **90-day recency filter**: Automatic relevance filtering for search results
- **Backward compatibility**: Legacy endpoints still functional, routing through unified infrastructure

### Search Architecture Cleanup
- **Removed FTS5 fallback code**: Eliminated ~300 lines of deprecated full-text search code
- **Removed experimental contextualize endpoint**: Will be reimplemented as LLM-powered skill (see #132)
- **Simplified mem-search skill**: Streamlined to prescriptive 3-step workflow (Search → Review IDs → Fetch by ID)
- **Better error messages**: Clear guidance when ChromaDB/UVX unavailable

## Bug Fixes

### Search Improvements
- Fixed parameter handling in searchUserPrompts method
- Improved dual-path logic for filter-only vs text queries
- Corrected missing debug output in search API

## Documentation

- Updated CLAUDE.md to reflect vector-first architecture
- Clarified FTS5 tables maintained for backward compatibility only (removal planned for v7.0.0)
- Enhanced mem-search skill documentation with clearer usage patterns
- Added comprehensive test results for search functionality

## Breaking Changes

None - all changes maintain backward compatibility.

## Installation

Users with auto-update enabled will receive this update automatically. To manually update:

\`\`\`bash
# Restart Claude Code or run:
npm run sync-marketplace
\`\`\`

## [6.1.1] - 2025-11-21

## Bug Fixes

### Dynamic Project Name Detection (#142)
- Fixed hardcoded "claude-mem" project name in ChromaSync and search-server
- Now uses `getCurrentProjectName()` to dynamically detect the project based on working directory
- Resolves #140 where all observations were incorrectly tagged with "claude-mem"

### Viewer UI Scrolling
- Simplified overflow CSS to enable proper scrolling in viewer UI
- Removed overcomplicated nested overflow containers
- Fixed issue where feed content wouldn't scroll

## Installation

Users with auto-update enabled will receive this patch automatically. To manually update:

\`\`\`bash
# Restart Claude Code or run:
npm run sync-marketplace
\`\`\`

## [6.1.0] - 2025-11-19

## Viewer UI: Responsive Layout Improvements

The viewer UI now handles narrow screens better with responsive breakpoints:

- Community button relocates to sidebar below 600px width
- Projects dropdown relocates to sidebar below 480px width
- Sidebar constrained to 400px max width

Makes the viewer usable on phones and narrow browser windows.

## [6.0.9] - 2025-11-17

## Queue Depth Indicator Feature

Added a real-time queue depth indicator to the viewer UI that displays the count of active work items (queued + currently processing).

### Features
- Visual badge next to claude-mem logo
- Shows count of pending messages + active SDK generators
- Only displays when queueDepth > 0
- Subtle pulse animation for visual feedback
- Theme-aware styling
- Real-time updates via SSE

### Implementation
- Backend: Added `getTotalActiveWork()` method to SessionManager
- Backend: Updated worker-service to broadcast queueDepth via SSE
- Frontend: Enhanced Header component to display queue bubble
- Frontend: Updated useSSE hook to track queueDepth state
- Frontend: Added CSS styling with pulse animation

### Closes
- #122 - Implement queue depth indicator feature
- #96 - Add real-time queue depth indicator to viewer UI
- #97 - Fix inconsistent queue depth calculation

### Credit
Original implementation by @thedotmack in PR #96
Bug fix by @copilot-swe-agent in PR #97

## [6.0.8] - 2025-11-17

## Critical Fix

This patch release fixes a critical bug where the PM2 worker process would start from the wrong directory (development folder instead of marketplace folder), causing the plugin to malfunction when installed via the marketplace.

### What's Fixed

- **Worker Startup Path Resolution** (`src/shared/worker-utils.ts:61`)  
  Added `cwd: pluginRoot` option to `execSync` when starting PM2
  
  This ensures the worker always starts from the correct marketplace directory (`~/.claude/plugins/marketplaces/thedotmack/`), regardless of where the hook is invoked from.

### Impact

Users will no longer experience issues with the worker starting from the wrong location. The plugin now works correctly when installed via marketplace without manual intervention.

### Verification

Run `pm2 info claude-mem-worker` to verify:
- **exec cwd** should be: `/Users/[username]/.claude/plugins/marketplaces/thedotmack`
- **script path** should be: `/Users/[username]/.claude/plugins/marketplaces/thedotmack/plugin/scripts/worker-service.cjs`

## [6.0.7] - 2025-11-17

## Critical Hotfix: Database Migration Issue (#121)

This is an emergency hotfix addressing a critical database migration bug that prevented claude-mem from loading for some users.

### What was fixed

**Issue**: Users were seeing `SqliteError: no such column: discovery_tokens` when starting Claude Code.

**Root Cause**: The `ensureDiscoveryTokensColumn` migration was using version number 7, which was already taken by another migration (`removeSessionSummariesUniqueConstraint`). This duplicate version number caused migration tracking issues in databases that were upgraded through multiple versions.

**Fix**: 
- Changed migration version from 7 to 11 (next available)
- Added explicit schema_versions check to prevent unnecessary re-runs
- Improved error propagation and documentation

### Upgrade Instructions

**If you're experiencing the error:**

Option 1 - Manual fix (preserves history):
```bash
sqlite3 ~/.claude-mem/claude-mem.db "ALTER TABLE observations ADD COLUMN discovery_tokens INTEGER DEFAULT 0; ALTER TABLE session_summaries ADD COLUMN discovery_tokens INTEGER DEFAULT 0;"
```

Option 2 - Delete and recreate (loses history):
```bash
rm ~/.claude-mem/claude-mem.db
# Restart Claude Code - database will recreate with correct schema
```

Option 3 - Fresh install:
Just upgrade to v6.0.7 and the migration will work correctly.

### Changes

- **Fixed**: Database migration version conflict (migration 7 → 11) (#121)
- **Improved**: Migration error handling and schema_versions tracking

### Full Changelog

See [CHANGELOG.md](https://github.com/thedotmack/claude-mem/blob/main/CHANGELOG.md) for complete version history.

---

**Affected Users**: @liadtigloo @notmyself - this release fixes your reported issue. Please try one of the upgrade options above and let me know if the issue persists.

Thanks to everyone who reported this issue with detailed error logs! 🙏

## [6.0.6] - 2025-11-17

## Critical Bugfix Release

### Fixed
- **Database Migration**: Fixed critical bug where `discovery_tokens` migration logic trusted `schema_versions` table without verifying actual column existence (#121)
- Migration now always checks if columns exist before queries, preventing "no such column" errors
- Safe for all users - auto-migrates on next Claude Code session without data loss

### Technical Details
- Removed early return based on `schema_versions` check that could skip actual column verification
- Migration now uses `PRAGMA table_info()` to verify column existence before every query
- Ensures idempotent, safe schema migrations for SQLite databases

### Impact
- Users experiencing "SqliteError: no such column: discovery_tokens" will be automatically fixed
- No manual intervention or database backup required
- Update to v6.0.6 via marketplace or `git pull` and restart Claude Code

**Affected Users**: All users who upgraded to v6.0.5 and experienced the migration error

## [6.0.5] - 2025-11-17

## Changes

### Automatic MCP Server Cleanup
- Automatic cleanup of orphaned MCP server processes on worker startup
- Self-healing maintenance runs on every worker restart
- Prevents orphaned process accumulation and resource leaks

### Improvements
- Removed manual cleanup notice from session context
- Streamlined worker initialization process

## What's Fixed
- Memory leaks from orphaned uvx/python processes are now prevented automatically
- Workers self-heal on every restart without manual intervention

---

**Release Date**: November 16, 2025
**Plugin Version**: 6.0.5

## [6.0.4] - 2025-11-17

**Patch Release**

Fixes memory leaks from orphaned uvx/python processes that could accumulate during ChromaDB operations.

**Changes:**
- Fixed process cleanup in ChromaDB sync operations to prevent orphaned processes
- Improved resource management for external process spawning

**Full Changelog:** https://github.com/thedotmack/claude-mem/compare/v6.0.3...v6.0.4

## [6.0.3] - 2025-11-16

## What's Changed

Documentation alignment release - merged PR #116 fixing hybrid search architecture documentation.

### Documentation Updates
- Added comprehensive  guide
- Updated technical architecture documentation to reflect hybrid ChromaDB + SQLite + timeline context flow
- Fixed skill operation guides to accurately describe semantic search capabilities

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v6.0.2...v6.0.3

## [6.0.2] - 2025-11-14

## Changes

- Updated user message hook with Claude-Mem community discussion link for better user engagement and support

## What's Changed
- Enhanced startup context messaging with community connection information

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v6.0.1...v6.0.2

## [6.0.1] - 2025-11-14

## UI Enhancements

### Changes
- Refined color theme with warmer tones for better visual hierarchy
- New observation card blue/teal theme with distinct light/dark mode values
- Added 8 SVG icon assets for summary card sections (thick and thin variants)
- Enhanced summary card component with icon support for completed, investigated, learned, and next-steps sections
- Updated build system to handle icon asset copying

### Visual Improvements
- Unified color palette refinements across all UI components
- Improved card type differentiation: gold/amber for summaries, purple for prompts, blue/teal for observations
- Better visual consistency in viewer UI

Full changelog: https://github.com/thedotmack/claude-mem/compare/v6.0.0...v6.0.1

## [6.0.0] - 2025-11-13

## What's New

### Major Enhancements

**Session Management**
- Enhanced session initialization to accept userPrompt and promptNumber
- Live userPrompt updates for multi-turn conversations
- Improved SessionManager with better context handling

**Transcript Processing**
- Added comprehensive transcript processing scripts for analysis
- New transcript data structures and parsing utilities
- Rich context extraction capabilities

**Architecture Improvements**
- Refactored hooks and SDKAgent for improved observation handling
- Added silent debug logging utilities
- Better error handling and debugging capabilities

### Documentation
- Added implementation plan for ROI metrics feature
- Added rich context examples and documentation
- Multiple transcript processing examples

### Files Changed
- 39 files changed, 4584 insertions(+), 2809 deletions(-)

## Breaking Changes

This is a major version bump due to significant architectural changes in session management and observation handling. Existing sessions will continue to work, but the internal APIs have evolved.

---

📦 Install via Claude Code: `~/.claude/plugins/marketplaces/thedotmack/`
📖 Documentation: [CLAUDE.md](https://github.com/thedotmack/claude-mem/blob/main/CLAUDE.md)

## [5.5.1] - 2025-11-11

**Breaking Changes**: None (patch version)

**Improvements**:
- Enhanced summary hook to capture last user message from Claude Code session transcripts
- Improved activity indicator that tracks both active sessions and queue depth
- Better user feedback during prompt processing
- More accurate processing status broadcasting

**Technical Details**:
- Modified files:
  - src/hooks/summary-hook.ts (added transcript parser for extracting last user message)
  - src/services/worker-service.ts (enhanced processing status broadcasting)
  - src/services/worker/SessionManager.ts (queue depth tracking for activity indicators)
  - src/services/worker-types.ts (added last_user_message field to SDKSession)
  - src/sdk/prompts.ts (updated summary prompt to include last user message context)
  - src/services/worker/SDKAgent.ts (pass through last user message to SDK)
- Built outputs updated:
  - plugin/scripts/summary-hook.js
  - plugin/scripts/worker-service.cjs

**What Changed**:
The summary hook now reads Claude Code transcript files to extract the last user message before generating session summaries. This provides better context for AI-powered session summarization. The activity indicator now accurately reflects both active sessions and queued work, giving users better feedback about what's happening behind the scenes.

## [5.5.0] - 2025-11-11

**Breaking Changes**: None (minor version)

**Improvements**:
- Merged PR #91: Replace generic "search" skill with enhanced "mem-search" skill
- Improved skill effectiveness from 67% to 100% (Anthropic standards)
- Enhanced scope differentiation to prevent confusion with native conversation memory
- Increased concrete triggers from 44% to 85%
- Added 5+ unique identifiers and explicit exclusion patterns
- Comprehensive documentation reorganization (17 total files)

**Technical Changes**:
- New mem-search skill with system-specific naming
- Explicit temporal keywords ("previous sessions", "weeks/months ago")
- Technical anchors referencing FTS5 full-text index and typed observations
- Documentation moved from /context/ to /docs/context/
- Detailed technical architecture documentation added
- 12 operation guides + 2 principle directories

**Credits**:
- Skill design and enhancement by @basher83

## [5.4.5] - 2025-11-11

**Patch Release**: Bugfixes and minor improvements

## [5.4.4] - 2025-11-10

**Breaking Changes**: None (patch version)

**Bugfix**:
- Fixed duplicate observations and summaries appearing in viewer with different IDs and timestamps
- Root cause: `handleSessionInit` spawned an SDK agent but didn't save the promise to `session.generatorPromise`, causing `handleObservations` to spawn a second agent for the same session

**Technical Details**:
- Modified: src/services/worker-service.ts:265
- Change: Now assigns `session.generatorPromise = this.sdkAgent.startSession(...)` to track the promise
- Impact: Single SDK agent per session (previously two), eliminates duplicate database entries and SSE broadcasts
- Pattern: Matches existing implementation in `handleSummarize` (line 332)
- Guard: Leverages existing condition in `handleObservations` (line 301) that checks for existing promise

**User Impact**:
- No more duplicate entries in the viewer UI
- Cleaner, more accurate memory stream visualization
- Reduced redundant processing and database writes

Merged via PR #86

## [5.4.3] - 2025-11-10

**Breaking Changes**: None (patch version)

**Bug Fixes**:
- Fixed PM2 race condition between watch mode and PostToolUse hook
- Eliminated `TypeError: Cannot read properties of undefined (reading 'pm2_env')` errors
- Reduced unnecessary worker restarts (39+ restarts → minimal)

**Technical Details**:
- Removed PM2 restart logic from `ensureWorkerRunning()` in `src/shared/worker-utils.ts`
- PM2 watch mode now exclusively handles worker restarts on file changes
- Function now only checks worker health via HTTP endpoint and provides clear error messaging
- Removed unused imports and helper functions (`execSync`, `getPackageRoot`, `waitForWorkerHealth`)

**Files Modified**:
- `src/shared/worker-utils.ts` (40 deletions, 14 additions)
- All built hooks and worker service (rebuilt from source)

**Impact**: This fix eliminates error spam in hook output while maintaining full functionality. Users will see cleaner output and fewer unnecessary restarts.

**Upgrade Notes**: No action required. PM2 watch mode will automatically restart the worker on plugin updates.

## [5.4.2] - 2025-11-10

**Bugfix Release**: CWD spatial awareness for SDK agent

### What's Fixed

- **CWD Context Propagation**: SDK agent now receives current working directory (CWD) context from tool executions
- **Spatial Awareness**: Prevents false "file not found" reports when working across multiple repositories
- **Observer Guidance**: Agent prompts now include tool_cwd XML elements with spatial awareness instructions

### Technical Details

**Data Flow**:
1. Hook extracts CWD from PostToolUseInput (`hookInput.result.tool_cwd`)
2. Worker service receives CWD in PendingMessage and ObservationData interfaces
3. SessionManager passes CWD to SDKAgent's addObservation method
4. SDK agent includes CWD in tool observation objects sent to Claude API
5. Prompts conditionally render tool_cwd XML with spatial awareness guidance

**Implementation**:
- Optional CWD fields throughout for backward compatibility
- Defaults to empty string when CWD is missing
- CWD treated as read-only display context, not for file operations
- Complete propagation chain from hook → worker → SDK → prompts

**Test Coverage**:
- 8 comprehensive tests validating CWD propagation
- Tests cover hook extraction, worker forwarding, SDK inclusion, and prompt rendering
- All tests pass with tsx TypeScript loader

**Security**:
- Zero vulnerabilities introduced
- CodeQL analysis: No alerts
- Read-only context display (no file operation changes)
- Input validation and sanitization maintained

### Files Changed

**Source Files**:
- `src/hooks/save-hook.ts` - Extract CWD from PostToolUseInput
- `src/services/worker-types.ts` - Add optional CWD fields to interfaces
- `src/services/worker-service.ts` - Forward CWD in message handling
- `src/services/worker/SessionManager.ts` - Pass CWD to SDK agent
- `src/services/worker/SDKAgent.ts` - Include CWD in tool observations
- `src/sdk/prompts.ts` - Render tool_cwd XML with spatial guidance

**Built Artifacts**:
- `plugin/scripts/save-hook.js` - Compiled hook with CWD extraction
- `plugin/scripts/worker-service.cjs` - Compiled worker with CWD handling

**Tests & Documentation**:
- `tests/cwd-propagation.test.ts` - Comprehensive test suite (8 tests)
- `context/CWD_CONTEXT_FIX.md` - Technical implementation documentation
- `PR_SUMMARY.md` - Pull request summary and rationale
- `SECURITY_SUMMARY.md` - Security analysis and review
- `CHANGELOG.md` - Version history entry

### Installation

```bash
# Update to latest version
/plugin update claude-mem
```

Or restart Claude Code to auto-update.

### Upgrade Notes

- **Backward Compatible**: No breaking changes
- **No Action Required**: CWD propagation works automatically
- **Existing Sessions**: Will benefit from improved spatial awareness

---

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v5.4.1...v5.4.2

## [5.4.1] - 2025-11-10

**Breaking Changes**: None (patch version)

**New Features**:
- Added REST API endpoints for MCP server status and toggle control
- Implemented UI toggle in viewer sidebar for enabling/disabling MCP search server
- File-based persistence mechanism (.mcp.json ↔ .mcp.json.disabled)
- Independent state management for MCP toggle

**Technical Details**:
- New endpoints:
  - GET /api/mcp/status (returns mcpEnabled boolean)
  - POST /api/mcp/toggle (toggles MCP server state)
- Modified files:
  - src/services/worker-service.ts (added MCP control logic)
  - src/ui/viewer/components/Sidebar.tsx (added MCP toggle UI)
  - plugin/.mcp.json (MCP server configuration)
- Design rationale: Provides runtime control of the MCP search server to allow users to disable it when not needed, reducing resource usage. The file-based toggle mechanism ensures persistence across worker restarts.

**Known Issues**: None

**Upgrade Notes**: No breaking changes. Upgrade by running standard update process.

## [5.4.0] - 2025-11-10

### ⚠️ BREAKING CHANGE: MCP Search Tools Removed

**Migration**: None required. Claude automatically uses the search skill when needed.

### 🔍 Major Feature: Skill-Based Search Architecture

**Token Savings**: ~2,250 tokens per session start (90% reduction)

**What Changed:**
- **Before**: 9 MCP tools (~2,500 tokens in tool definitions per session start)
- **After**: 1 search skill (~250 tokens in frontmatter, full instructions loaded on-demand)
- **User Experience**: Identical - just ask naturally about past work

### ✨ Improvements

**Progressive Disclosure Pattern:**
- Skill frontmatter (~250 tokens) loads at session start
- Full instructions (~2,500 tokens) load only when skill is invoked
- HTTP API endpoints replace MCP protocol
- No user action required - migration is transparent

**Natural Language Queries:**
```
"What bugs did we fix last session?"
"How did we implement authentication?"
"What changes were made to worker-service.ts?"
"Show me recent work on this project"
```

### 🆕 Added

**10 New HTTP Search API Endpoints** in worker service:
- `GET /api/search/observations` - Full-text search observations
- `GET /api/search/sessions` - Full-text search session summaries
- `GET /api/search/prompts` - Full-text search user prompts
- `GET /api/search/by-concept` - Find observations by concept tag
- `GET /api/search/by-file` - Find work related to specific files
- `GET /api/search/by-type` - Find observations by type (bugfix, feature, etc.)
- `GET /api/context/recent` - Get recent session context
- `GET /api/context/timeline` - Get timeline around specific point in time
- `GET /api/timeline/by-query` - Search + timeline in one call
- `GET /api/search/help` - API documentation

**Search Skill** (`plugin/skills/search/SKILL.md`):
- Auto-invoked when users ask about past work, decisions, or history
- Comprehensive documentation with usage examples and workflows
- Format guidelines for presenting search results
- 12 operation files with detailed instructions

### 🗑️ Removed

**MCP Search Server** (deprecated):
- Removed `claude-mem-search` from plugin/.mcp.json
- Build script no longer compiles search-server.mjs
- Source file kept for reference: src/servers/search-server.ts
- All 9 MCP tools replaced by equivalent HTTP API endpoints

### 📚 Documentation

**Comprehensive Updates:**
- `README.md`: Updated version badge, What's New, and search section
- `docs/usage/search-tools.mdx`: Complete rewrite for skill-based approach
- `docs/architecture/mcp-search.mdx` → `search-architecture.mdx`: New architecture doc
- `docs/architecture/overview.mdx`: Updated components and search pipeline
- `docs/usage/getting-started.mdx`: Added skill-based search section
- `docs/configuration.mdx`: Updated search configuration
- `docs/introduction.mdx`: Updated key features

### 🔧 Technical Details

**How It Works:**
1. User asks: "What did we do last session?"
2. Claude recognizes intent → invokes search skill
3. Skill loads full instructions from `SKILL.md`
4. Skill uses `curl` to call HTTP API endpoint
5. Results formatted and returned to Claude
6. Claude presents results to user

**Benefits:**
- **Token Efficient**: Only loads what you need, when you need it
- **Natural**: No syntax to learn, just ask questions
- **Progressive**: Start with overview, drill down as needed
- **Flexible**: HTTP API can be called from skills, MCP tools, or other clients

### 🐛 Migration Notes

**For Users:**
- ✅ No action required - migration is transparent
- ✅ Same questions work - natural language queries identical
- ✅ Invisible change - only notice better performance

**For Developers:**
- ⚠️ MCP search server deprecated (source kept for reference)
- ✅ New implementation: Skill files + HTTP endpoints
- ✅ Build/sync workflow unchanged

### 📦 Installation

```bash
/plugin marketplace add thedotmack/claude-mem
/plugin install claude-mem
```

Restart Claude Code to start using v5.4.0.

### 🔗 Resources

- **Documentation**: https://github.com/thedotmack/claude-mem/tree/main/docs
- **Issues**: https://github.com/thedotmack/claude-mem/issues
- **CHANGELOG**: https://github.com/thedotmack/claude-mem/blob/main/CHANGELOG.md

---

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v5.3.0...v5.4.0

## [5.3.0] - 2025-11-09

**Breaking Changes**: None (minor version)

**Session Lifecycle Improvements**:
- **Prompt Counter Restoration**: SessionManager now loads prompt counter from database on worker restart, preventing state loss
- **Continuation Prompts**: Lightweight prompts for request #2+ avoid re-initializing SDK agent's mental model
- **Summary Framing**: Changed from "final report" to "progress checkpoint" to clarify mid-session summaries

**Bug Fixes**:
- **#76**: Fixed PM2 "Process 0 not found" error by using idempotent `pm2 start` instead of `pm2 restart`
- **#74, #75**: Fixed troubleshooting skill distribution by moving to `plugin/skills/` directory
- **#73 (Partial)**: Improved context-loading task reporting in summaries

**Technical Details**:
- Modified files:
  - `src/services/worker/SessionManager.ts` (loads prompt_counter from DB)
  - `src/services/worker/SDKAgent.ts` (uses continuation prompts)
  - `src/sdk/prompts.ts` (added buildContinuationPrompt function)
  - `src/shared/worker-utils.ts` (pm2 start instead of restart)
  - `src/hooks/context-hook.ts` (improved context loading)
  - Moved `.claude/skills/troubleshoot` → `plugin/skills/troubleshoot`

**Why These Changes Matter**:
- Worker restarts no longer lose session state
- Subsequent prompts are more efficient (no re-initialization overhead)
- Summaries better reflect ongoing work vs completed sessions
- PM2 errors eliminated for new users
- Troubleshooting skill now properly distributed to plugin users

**Upgrade Notes**: No breaking changes. Worker will automatically pick up improvements on restart.

## [5.2.3] - 2025-11-09

**Breaking Changes**: None (patch version)

**Improvements**:
- Added troubleshooting slash command skill for diagnosing claude-mem installation issues
- Comprehensive diagnostic workflow covering PM2, worker health, database, dependencies, logs, and viewer UI
- Automated fix sequences and common issue resolutions
- Full system diagnostic report generation

**Technical Details**:
- New file: `.claude/skills/troubleshoot/SKILL.md` (363 lines)
- Added troubleshooting skill documentation to `README.md` and `docs/troubleshooting.mdx`
- Version bumped to 5.2.3 across all metadata files

**Usage**:
Run `/skill troubleshoot` or invoke the `troubleshoot` skill to diagnose claude-mem issues.

The skill provides systematic checks for:
- PM2 worker status
- Worker service health
- Database state and integrity
- Dependencies installation
- Worker logs
- Viewer UI endpoints
- Full system diagnostic report

## [5.2.2] - 2025-11-08

**Breaking Changes**: None (patch version)

**Improvements**:
- Context hook now displays 'investigated' and 'learned' fields from session summaries
- Enhanced startup context visibility with color-coded formatting (blue for investigated, yellow for learned)
- Improved session summary detail display at startup

**Technical Details**:
- Modified files:
  - src/hooks/context-hook.ts (enhanced SQL query and display logic)
  - plugin/scripts/context-hook.js (built hook with new functionality)
- Updated SQL query to SELECT investigated and learned columns
- Added TypeScript type definitions for nullable investigated and learned fields
- Added conditional display blocks with appropriate color formatting

**Impact**: Users will now see more comprehensive session summary information at startup, providing better context about what was investigated and learned in previous sessions.

## [5.2.1] - 2025-11-08

**Breaking Changes**: None (patch version)

### Bug Fixes

This patch release fixes critical race conditions and state synchronization issues in the viewer UI's project filtering system.

**Fixed Issues:**
- **Race condition with offset reset**: When filter changed, offset wasn't reset synchronously, causing incorrect pagination ranges (e.g., loading items 20-40 for new project with < 20 items)
- **State ref synchronization**: `stateRef.current.hasMore` retained old value when filter changed, preventing new filter from loading if previous filter had no more data
- **Data mixing between projects**: Batched state updates caused data from different projects to appear together in the UI
- **useEffect dependency cycle**: `handleLoadMore` in dependencies caused double renders when filter changed
- **NULL projects in dropdown**: Empty/NULL project values appeared in the project filter dropdown

**Technical Improvements:**
- Combined two separate useEffect hooks into one for guaranteed execution order (reset → load)
- Removed redundant filter change detection logic (DRY principle)
- Simplified validation in `mergeAndDeduplicateByProject` function
- Added `investigated` field to Summary interface for better session tracking

**Files Changed:**
- `src/ui/viewer/App.tsx` - Fixed filter change detection and data reset logic
- `src/ui/viewer/hooks/usePagination.ts` - Improved offset and state ref handling
- `src/ui/viewer/utils/data.ts` - Simplified validation logic
- `src/services/sqlite/SessionStore.ts` - Filter NULL/empty projects from dropdown
- `src/ui/viewer/types.ts` - Added investigated field to Summary interface
- `src/ui/viewer/components/SummaryCard.tsx` - Display investigated field

All changes follow CLAUDE.md coding standards: DRY, YAGNI, and fail-fast error handling.

### Testing

Verified fixes work correctly:
1. ✅ Select project from dropdown → Data loads immediately
2. ✅ Switch between multiple projects → Only selected project's data shown (no mixing)
3. ✅ Rapid switching between projects → No race conditions or stale data
4. ✅ Switch back to "All Projects" → All data appears correctly with SSE updates

## [5.2.0] - 2025-11-07

This release delivers a comprehensive architectural refactor of the worker service, extensive UI enhancements, and significant code cleanup. Merges PR #69.

**Breaking Changes**: None (backward compatible)

---

## 🏗️ Architecture Changes (Worker Service v2)

### Modular Rewrite

Extracted monolithic `worker-service.ts` into focused, single-responsibility modules:

- **DatabaseManager.ts** (111 lines): Centralized database initialization and access
- **SessionManager.ts** (204 lines): Complete session lifecycle management
- **SDKAgent.ts** (309 lines): Claude SDK interactions & observation compression
- **SSEBroadcaster.ts** (86 lines): Server-Sent Events broadcast management
- **PaginationHelper.ts** (196 lines): Reusable pagination logic for all data types
- **SettingsManager.ts** (68 lines): Viewer settings persistence
- **worker-types.ts** (176 lines): Shared TypeScript types

### Key Improvements

- ✅ Eliminated duplicated session logic (4 instances → 1 helper)
- ✅ Replaced magic numbers with named constants (HEALTH_CHECK_TIMEOUT_MS, etc.)
- ✅ Removed fragile PM2 string parsing → Direct PM2 restart
- ✅ Fail-fast error handling instead of silent failures
- ✅ Fixed SDK agent bug: Changed from `obs.title` to `obs.narrative`

---

## 🎨 UI/UX Improvements

### New Features

**ScrollToTop Component** (`src/ui/viewer/components/ScrollToTop.tsx`)
- GPU-accelerated smooth scrolling
- Appears after scrolling 400px
- Accessible with ARIA labels

### Enhancements

**ObservationCard Refactoring**
- Fixed facts toggle logic
- Improved metadata display (timestamps, tokens, model)
- Enhanced narrative display with proper typography
- Better empty states

**Pagination Improvements**
- Better loading state management
- Improved error recovery on failed fetches
- Automatic deduplication
- Scroll preservation

**Card Consistency**
- Unified layout patterns across Observation/Prompt/Summary cards
- Consistent spacing and alignment

---

## 📚 Documentation

**New Files** (7,542 lines total):

- `context/agent-sdk-ref.md` (1,797 lines): Complete Agent SDK reference
- `docs/worker-service-architecture.md` (1,174 lines): v2 architecture documentation
- `docs/worker-service-rewrite-outline.md` (1,069 lines): Refactor planning document
- `docs/worker-service-overhead.md` (959 lines): Performance analysis
- `docs/processing-indicator-audit.md` + `processing-indicator-code-reference.md` (980 lines): Processing status documentation
- `docs/typescript-errors.md` (180 lines): TypeScript error reference
- `PLAN-full-observation-display.md` (468 lines): Future UI enhancement roadmap
- `src-analysis.md` + `src-tree.md` (418 lines): Source code organization

---

## 🧹 Code Cleanup

### Deleted Dead Code (~2,000 lines)

**Shared Modules**:
- `src/shared/config.ts` (48 lines)
- `src/shared/storage.ts` (188 lines)
- `src/shared/types.ts` (29 lines)

**Utils**:
- `src/utils/platform.ts` (64 lines)
- `src/utils/usage-logger.ts` (61 lines)

**Index Files**:
- `src/hooks/index.ts`
- `src/sdk/index.ts`

**Documentation**:
- `docs/VIEWER.md` (405 lines)
- `docs/worker-server-architecture.md` (1,129 lines)

---

## 🐛 Bug Fixes

1. **SDK Agent Narrative Assignment** (commit e22edad)
   - Fixed: Changed from `obs.title` to `obs.narrative` 
   - Impact: Observations now correctly preserve narrative content

2. **PostToolUse Hook Field Name** (commit 13643a5)
   - Fixed: Corrected field reference in hook output
   - Impact: Tool usage properly captured

3. **Smart Install Flow** (commit 6204fe9)
   - Removed: Unnecessary `startWorker()` function
   - Simplified: Installation flow now relies on context-hook to start worker
   - Rationale: PM2 start is idempotent, no pre-flight checks needed

4. **Context Hook Worker Management** (commit 6204fe9)
   - Removed: Redundant worker status checks
   - Simplified: Direct health check + restart if unhealthy
   - Performance: Faster session startup

---

## 📊 Statistics

**Files Changed**: 70 total
- 11 new files
- 7 deleted files
- 52 modified files

**Net Impact**: +7,470 lines
- 11,105 additions
- 3,635 deletions

---

## ✅ Testing

All systems verified:
- ✓ Worker service starts successfully
- ✓ All hooks function correctly (context, save, cleanup, summary)
- ✓ Viewer UI renders properly with all improvements
- ✓ Build pipeline compiles without errors
- ✓ SSE broadcasts work for real-time updates
- ✓ Pagination loads correctly

---

## 🔄 Migration Guide

**No action required** - this release is fully backward compatible.

All changes are internal refactoring. Public APIs remain unchanged:
- Hook interfaces unchanged
- MCP search tools unchanged
- Database schema unchanged
- Environment variables unchanged

To activate:
1. Pull latest: `git pull`
2. Rebuild: `npm run build`
3. Sync to marketplace: `npm run sync-marketplace`
4. Restart worker: `npm run worker:restart`
5. Start new Claude Code session

---

## 📖 Related

- **PR**: #69
- **Previous Version**: 5.1.4
- **Semantic Version**: MINOR (backward compatible features & improvements)

## [5.1.4] - 2025-11-07

**Bugfix Release**: PostToolUse Hook Schema Compliance

**Changes**:
- Fixed parameter naming in save-hook to match Claude Code PostToolUse API schema
- Renamed `tool_output` to `tool_response` throughout the codebase
- Updated worker-service to handle `tool_response` field correctly

**Technical Details**:
- Modified files:
  - `src/hooks/save-hook.ts`: Updated interface and parameter destructuring
  - `src/services/worker-service.ts`: Updated observation message handling
  - `plugin/scripts/save-hook.js`: Rebuilt with corrected names
  - `plugin/scripts/worker-service.cjs`: Rebuilt with corrected names

**Why This Matters**: The Claude Code PostToolUse hook API provides `tool_response` not `tool_output`. This fix ensures proper schema compliance and prevents potential errors when capturing tool executions.

## [5.1.2] - 2025-11-06

**Breaking Changes**: None (patch version)

**Features**:
- Theme toggle functionality with light, dark, and system preferences
- User-selectable theme with persistent settings across sessions
- Automatic system preference detection and matching

**Technical Details**:
- Enhanced viewer UI with theme toggle controls
- Theme preference stored in localStorage
- Seamless integration with existing viewer interface
- Version bumped from 5.1.1 → 5.1.2

**Usage**:
Access the viewer at http://localhost:37777 and use the theme toggle to switch between light mode, dark mode, or system preference.

## [5.1.1] - 2025-11-06

**Breaking Changes**: None (patch version)

**Bugfix**:
- Fixed PM2 ENOENT error on Windows by using full path to PM2 binary
- Improved cross-platform compatibility for PM2 process management

**Technical Details**:
- Modified files:
  - scripts/smart-install.js (improved PM2 binary path resolution)
  - package-lock.json (dependency updates)
- The fix ensures PM2 commands work correctly on Windows systems by using the full path to the PM2 binary instead of relying on PATH resolution
- This resolves the "ENOENT: no such file or directory" error that Windows users encountered when the plugin tried to start the worker service

**Installation**:
Users on Windows will now have a smoother installation experience with automatic PM2 worker startup working correctly.

## [5.1.0] - 2025-11-06

### 🎉 Major Feature: Web-Based Viewer UI

This release introduces a production-ready web interface for visualizing your memory stream in real-time!

**Access the viewer**: http://localhost:37777 (auto-starts with the worker)

### ✨ Key Features

**Real-Time Visualization**
- Server-Sent Events (SSE) for instant updates as observations are captured
- See user prompts, observations, and session summaries as they happen
- No polling - efficient push-based updates

**Infinite Scroll & Pagination**
- Load more content seamlessly as you scroll
- Automatic deduplication prevents duplicates
- Smooth loading states with skeleton components

**Project Filtering**
- Filter memory stream by project/codebase
- Quick project switcher in sidebar
- View stats for all projects or focus on one

**Persistent Settings**
- Sidebar state (open/closed) saved to localStorage
- Selected project filter persists across sessions
- Smooth GPU-accelerated animations

**Auto-Reconnection**
- Exponential backoff retry logic
- Graceful handling of worker restarts
- Connection status indicator

### 🔧 Technical Improvements

**New Worker Endpoints** (+500 lines)
- `/api/prompts` - Paginated user prompts with project filtering
- `/api/observations` - Paginated observations with project filtering
- `/api/summaries` - Paginated session summaries with project filtering
- `/api/stats` - Database statistics (total counts by project)
- `/api/projects` - List of unique project names
- `/stream` - Server-Sent Events for real-time updates
- `/` - Serves viewer HTML
- `/health` - Health check endpoint

**Database Enhancements** (+98 lines in SessionStore)
- `getRecentPrompts()` - Paginated prompts with OFFSET/LIMIT
- `getRecentObservations()` - Paginated observations with OFFSET/LIMIT
- `getRecentSummaries()` - Paginated summaries with OFFSET/LIMIT
- `getStats()` - Aggregated statistics by project
- `getUniqueProjects()` - Distinct project names

**Complete React UI** (17 new files, 1,500+ lines)
- Components: Header, Sidebar, Feed, Cards (Observation, Prompt, Summary, Skeleton)
- Hooks: useSSE, usePagination, useSettings, useStats
- Utils: Data merging, formatters, constants
- Assets: Monaspace Radon font, logos (dark mode + logomark)
- Build: esbuild pipeline for self-contained HTML bundle

### 📚 Documentation

Updated CLAUDE.md with:
- Viewer UI architecture and components
- Build process for viewer changes
- Configuration and usage instructions
- Design rationale for SSE and self-contained bundle approach

### 🎨 Design Highlights

- **Monaspace Radon** variable font for beautiful monospace rendering
- **Claude branding** with official logos and dark mode support
- **Responsive layout** with collapsible sidebar
- **Smooth animations** using GPU acceleration (transform/opacity)
- **Error boundaries** for graceful failure handling

### 🚀 Getting Started

1. Update claude-mem to v5.1.0
2. Start a Claude Code session (worker auto-starts)
3. Open http://localhost:37777 in your browser
4. Watch your memory stream in real-time!

### 📦 Files Changed

**New Files:**
- `src/ui/viewer/` - Complete React application (17 files)
- `src/ui/viewer-template.html` - HTML template for bundle
- `scripts/build-viewer.js` - esbuild configuration
- `plugin/ui/viewer.html` - Built self-contained bundle
- `plugin/ui/viewer-bundle.js` - Compiled React code
- `plugin/ui/assets/fonts/` - Monaspace Radon font files
- `src/ui/*.webp` - Claude logos and branding

**Modified Files:**
- `src/services/worker-service.ts` - Added 8 new HTTP/SSE endpoints
- `src/services/sqlite/SessionStore.ts` - Added pagination methods
- `scripts/build-hooks.js` - Integrated viewer build process
- `CLAUDE.md` - Comprehensive documentation update

### 🙏 Acknowledgments

Built with:
- React 19 + TypeScript
- esbuild for ultra-fast bundling
- Monaspace Radon font by GitHub Next
- Server-Sent Events for real-time updates

---

**Breaking Changes**: None (backward compatible MINOR version)

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v5.0.3...v5.1.0

## [5.0.3] - 2025-11-05

**Breaking Changes**: None (patch version)

**Fixes**:
- Fixed Windows installation with smart caching installer (PR #54: scripts/smart-install.js)
- Eliminated redundant npm install executions on every SessionStart (improved from 2-5s to ~10ms)
- Added comprehensive Windows troubleshooting with VS Build Tools guidance
- Fixed dynamic Python version detection in Windows error messages (scripts/smart-install.js:106-115)

**Improvements**:
- Smart install now caches version state in `.install-version` file
- Only runs npm install when needed: first time, version change, or missing dependencies
- Enhanced rsync to respect gitignore rules in sync-marketplace (package.json:38)
- Better PM2 worker startup verification and management
- Cross-platform compatible installer (pure Node.js, no shell dependencies)

**Technical Details**:
- New: scripts/smart-install.js (smart caching installer with PM2 worker management)
- Modified: plugin/hooks/hooks.json:25 (use smart-install.js instead of raw npm install)
- Modified: .gitignore (added .install-version cache file)
- Modified: CLAUDE.md (added Windows requirements and troubleshooting section)
- Modified: package.json:38 (enhanced sync-marketplace with --filter=':- .gitignore' --exclude=.git)
- Root cause: npm install was running on every SessionStart regardless of whether dependencies changed
- Impact: 200x faster SessionStart for cached installations (10ms vs 2-5s)

**For Windows Users**:
This release should completely resolve installation issues. The smart installer will:
1. Show you clear error messages if better-sqlite3 fails to install
2. Guide you to install VS Build Tools if needed (though you probably won't need them)
3. Only run once on first launch, then be instant on subsequent launches

## [5.0.2] - 2025-11-05

**Breaking Changes**: None (patch version)

**Fixes**:
- Fixed worker startup reliability with async health checks (PR #51: src/shared/worker-utils.ts)
- Added proper error handling to PM2 process spawning (src/shared/worker-utils.ts)
- Worker now verifies health before proceeding with hook operations
- Improved handling of PM2 failures when not yet installed

**Technical Details**:
- Modified: src/shared/worker-utils.ts (added isWorkerHealthy, waitForWorkerHealth functions)
- Modified: src/hooks/*.ts (all hooks now await ensureWorkerRunning)
- Modified: plugin/scripts/*.js (rebuilt hook executables)
- Root cause: ensureWorkerRunning was synchronous and didn't verify worker was actually responsive before proceeding
- Impact: More reliable worker startup with proper health verification

## Installation

Install via Claude Code marketplace:
```bash
/plugin marketplace add https://raw.githubusercontent.com/thedotmack/claude-mem/main/.claude-plugin/marketplace.json
/plugin install claude-mem
```

## Full Changelog
[View all changes](https://github.com/thedotmack/claude-mem/compare/v5.0.1...v5.0.2)

## [5.0.1] - 2025-11-04

**Breaking Changes**: None (patch version)

**Fixes**:
- Fixed worker service stability issues (PR #47: src/services/worker-service.ts, src/shared/worker-utils.ts)
- Improved worker process management and restart reliability (src/hooks/*-hook.ts)
- Enhanced session management and logging across all hooks
- Removed error/output file redirection from PM2 ecosystem config for better debugging (ecosystem.config.cjs)

**Improvements**:
- Added GitHub Actions workflows for automated code review (PR #48)
  - Claude Code Review workflow (.github/workflows/claude-code-review.yml)
  - Claude PR Assistant workflow (.github/workflows/claude.yml)
- Better worker health checks and startup sequence
- Improved error handling and logging throughout hook lifecycle
- Cleaned up documentation files and consolidated project context

**Technical Details**:
- Modified: src/services/worker-service.ts (stability improvements)
- Modified: src/shared/worker-utils.ts (consistent formatting and readability)
- Modified: ecosystem.config.cjs (removed error/output redirection)
- Modified: src/hooks/*-hook.ts (ensure worker running before processing)
- New: .github/workflows/claude-code-review.yml
- New: .github/workflows/claude.yml
- Rebuilt: plugin/scripts/*.js (all hook executables)
- Impact: More reliable worker service with better error visibility and automated PR assistance

---

**Installation**: See [README](https://github.com/thedotmack/claude-mem#readme) for installation instructions.

## [5.0.0] - 2025-11-04

### BREAKING CHANGES
- **Python dependency for optimal performance**: While the plugin works without Python, installing Python 3.8+ and the Chroma MCP server unlocks semantic search capabilities. Without Python, the system falls back to SQLite FTS5 keyword search.
- **Search behavior changes**: Search queries now prioritize semantic relevance when Chroma is available, then apply temporal ordering. Keyword-only queries may return different results than v4.x.
- **Worker service changes**: Worker now initializes ChromaSync on startup. If Chroma MCP is unavailable, worker continues with FTS5-only mode but logs a warning.

### Added
- **Hybrid Search Architecture**: Combines ChromaDB semantic search with SQLite temporal/metadata filtering
  - Chroma vector database for semantic similarity (top 100 matches)
  - 90-day temporal recency window for relevant results
  - SQLite hydration in chronological order
  - Graceful fallback to FTS5 when Chroma unavailable
- **ChromaSync Service**: Automatic vector database synchronization
  - Syncs observations, session summaries, and user prompts to Chroma
  - Splits large text fields into multiple vectors for better granularity
  - Maintains metadata for filtering (project, type, concepts, files)
  - Background sync process via worker service
- **get_timeline_by_query Tool**: Natural language timeline search with dual modes
  - Auto mode: Automatically uses top search result as timeline anchor
  - Interactive mode: Shows top N results for manual anchor selection
  - Combines semantic search discovery with timeline context retrieval
- **User Prompt Semantic Search**: Raw user prompts now indexed in Chroma for semantic discovery
- **Enhanced MCP Tools**: All 8 existing search tools now support hybrid search
  - search_observations - Now uses semantic + temporal hybrid algorithm
  - search_sessions - Semantic search across session summaries
  - search_user_prompts - Semantic search across raw prompts
  - find_by_concept, find_by_file, find_by_type - Enhanced with semantic capabilities
  - get_recent_context - Unchanged (temporal only)
  - get_context_timeline - Unchanged (anchor-based temporal)

### Changed
- **Search Server**: Expanded from ~500 to ~1,500 lines with hybrid search implementation
- **Worker Service**: Now initializes ChromaSync and handles Chroma MCP lifecycle
- **Search Pipeline**: Now follows semantic-first strategy with temporal ordering
  ```
  Query → Chroma Semantic Search (top 100) → 90-day Filter → SQLite Hydration (temporal order) → Results
  ```
- **Worker Resilience**: Worker no longer crashes when Chroma MCP unavailable; gracefully falls back to FTS5

### Fixed
- **Critical temporal filtering bug**: Fixed deduplication and date range filtering in search results
- **User prompt formatting bug**: Corrected field reference in search result formatting
- **Worker crash prevention**: Worker now handles missing Chroma MCP gracefully instead of crashing

### Technical Details
- New files:
  - src/services/sync/ChromaSync.ts (738 lines) - Vector database sync service
  - experiment/chroma-search-test.ts - Comprehensive hybrid search testing
  - experiment/chroma-sync-experiment.ts - Vector sync validation
  - docs/chroma-search-completion-plan.md - Implementation planning
  - FEATURE_PLAN_HYBRID_SEARCH.md - Feature specification
  - IMPLEMENTATION_STATUS.md - Testing and validation results
- Modified files:
  - src/servers/search-server.ts (+995 lines) - Hybrid search algorithm implementation
  - src/services/worker-service.ts (+136 lines) - ChromaSync integration
  - src/services/sqlite/SessionStore.ts (+276 lines) - Enhanced timeline queries
  - src/hooks/context-hook.ts - Type legend improvements
- Validation: 1,390 observations synced to 8,279 vector documents
- Performance: Semantic search with 90-day window returns results in <200ms

## [4.3.4] - 2025-11-02

**Breaking Changes**: None (patch version)

**Fixes**:
- Fixed SessionStart hooks running on session resume (plugin/hooks/hooks.json:4)
- Added matcher configuration to only run SessionStart hooks on startup, clear, or compact events
- Prevents unnecessary hook execution and improves performance on session resume

**Technical Details**:
- Modified: plugin/hooks/hooks.json:4 (added `"matcher": "startup|clear|compact"`)
- Impact: Hooks now skip execution when resuming existing sessions

## [4.3.3] - 2025-10-27

**Breaking Changes**: None (patch version)

**Improvements**:
- Made session display count configurable via constant (DISPLAY_SESSION_COUNT = 8) in src/hooks/context-hook.ts:11
- Added first-time setup detection with helpful user messaging in src/hooks/user-message-hook.ts:12-39
- Improved user experience: First install message clarifies why it appears under "Plugin Hook Error"

**Fixes**:
- Cleaned up profanity in code comments (src/hooks/context-hook.ts:3)
- Fixed first-time setup UX by detecting missing node_modules and showing informative message

**Technical Details**:
- Modified: src/hooks/context-hook.ts:11 (configurable DISPLAY_SESSION_COUNT constant)
- Modified: src/hooks/user-message-hook.ts:12-39 (first-time setup detection and messaging)
- Modified: plugin/scripts/context-hook.js (rebuilt)
- Modified: plugin/scripts/user-message-hook.js (rebuilt)

## [4.3.2] - 2025-10-27

**Breaking Changes**: None (patch version)

**Improvements**:
- Added user-message-hook for displaying context to users via stderr mechanism
- Enhanced context visibility: Hook fires simultaneously with context injection, sending duplicate message as "error" so Claude Code displays it to users
- Added comprehensive documentation (4 new MDX files covering architecture evolution, context engineering, hooks architecture, and progressive disclosure)
- Improved cross-platform path handling in context-hook

**Technical Details**:
- New files:
  - src/hooks/user-message-hook.ts (stderr-based user-facing context display)
  - plugin/scripts/user-message-hook.js (built hook executable)
  - docs/architecture-evolution.mdx (801 lines)
  - docs/context-engineering.mdx (222 lines)
  - docs/hooks-architecture.mdx (784 lines)
  - docs/progressive-disclosure.mdx (655 lines)
- Modified:
  - plugin/hooks/hooks.json (added user-message-hook configuration)
  - src/hooks/context-hook.ts (improved path handling)
  - scripts/build-hooks.js (build support for new hook)
- Design rationale: Error messages don't get added to context, so we intentionally duplicate context output via stderr for user visibility. This is a temporary workaround until Claude Code potentially adds ability to share messages with both user and context simultaneously.

## [4.3.1] - 2025-10-26

## Fixes

- **Fixed SessionStart hook context injection** by silencing npm install output (`plugin/hooks/hooks.json:25`)
- Changed npm loglevel from `--loglevel=error` to `--loglevel=silent` to ensure clean JSON output
- **Consolidated hooks architecture** by removing bin/hooks wrapper layer (`src/hooks/*-hook.ts`)
- Fixed double shebang issues in hook executables (esbuild now adds shebang during build)

## Technical Details

- **Modified**: `plugin/hooks/hooks.json` (npm install verbosity)
- **Removed**: `src/bin/hooks/*` (wrapper layer no longer needed)
- **Consolidated**: Hook logic moved directly into `src/hooks/*-hook.ts` files
- **Root cause**: npm install stderr/stdout was polluting hook JSON output, preventing context injection

## Breaking Changes

None (patch version)

---

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v4.3.0...v4.3.1

## [4.3.0] - 2025-10-25

## What's Changed
* feat: Enhanced context hook with session observations and cross-platform improvements by @thedotmack in https://github.com/thedotmack/claude-mem/pull/25

## New Contributors
* @thedotmack made their first contribution in https://github.com/thedotmack/claude-mem/pull/25

**Full Changelog**: https://github.com/thedotmack/claude-mem/compare/v4.2.11...v4.3.0

## [4.2.10] - 2025-10-25

## Fixed
- **Windows compatibility**: Removed hardcoded macOS-specific Claude executable path that prevented worker service from running on Windows

## Changes
- Removed hardcoded path: `/Users/alexnewman/.nvm/versions/node/v24.5.0/bin/claude`
- Removed `pathToClaudeCodeExecutable` parameter from SDK query() calls  
- SDK now automatically detects Claude Code executable path on all platforms
- Improved cross-platform compatibility (Windows, macOS, Linux)

## Technical Details
- Updated `src/sdk/worker.ts` to remove hardcoded Claude path and `pathToClaudeCodeExecutable` parameter
- Updated `src/services/worker-service.ts` to remove hardcoded Claude path and parameter
- Built `plugin/scripts/worker-service.cjs` reflects changes
- Affects all SDK agent initialization in worker service

## Impact
- **Before**: Worker service failed on Windows due to hardcoded macOS path
- **After**: Worker service works correctly on all platforms

## Files Changed
- `src/sdk/worker.ts`
- `src/services/worker-service.ts`
- `plugin/scripts/worker-service.cjs` (rebuilt)

## [4.2.3] - 2025-10-24

## [4.2.1] - 2025-10-23

## [3.9.16] - 2025-10-07

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.9.16
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.9.14] - 2025-10-04

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.9.14
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.9.13] - 2025-10-04

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.9.13
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.9.12] - 2025-10-04

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.9.12
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.9.11] - 2025-10-04

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.9.11
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.9.10] - 2025-10-03

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.9.10
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.9.9] - 2025-10-03

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.9.9
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.7.2] - 2025-09-22

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.7.2
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.7.1] - 2025-09-18

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.7.1
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.7.0] - 2025-09-18

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.7.0
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.6.10] - 2025-09-17

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.6.10
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.6.9] - 2025-09-15

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.6.9
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.6.8] - 2025-09-14

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.6.8
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.6.6] - 2025-09-14

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.6.6
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.6.5] - 2025-09-14

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.6.5
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.6.4] - 2025-09-14

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.6.4
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.6.3] - 2025-09-11

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.6.3
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.6.2] - 2025-09-11

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.6.2
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.6.1] - 2025-09-10

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.6.1
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.6.0] - 2025-09-10

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.6.0
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.5.9] - 2025-09-10

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.5.9
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.5.8] - 2025-09-10

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.5.8
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.5.7] - 2025-09-10

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.5.7
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.5.6] - 2025-09-09

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.5.6
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.5.5] - 2025-09-09

## What's New

This release includes the latest updates from the npm package.

### Installation
```bash
npm install -g claude-mem@3.5.5
```

### Quick Start
```bash
claude-mem install
```

For full documentation, visit the [README](https://github.com/thedotmack/claude-mem#readme).

## [3.5.4] - 2025-09-09

## 🎉 claude-mem v3.5.4

### Installation
```bash
npm install -g claude-mem
claude-mem install
```

### What's New
- Enhanced memory compression and loading
- Improved hook system reliability  
- Better error handling and logging
- Updated dependencies
- Bug fixes and performance improvements

### Key Features
- 🧠 **Intelligent Memory Compression** - Automatically extracts key learnings from Claude Code conversations
- 🔄 **Seamless Integration** - Works invisibly in the background with /compact and /clear commands
- 🎯 **Smart Context Loading** - Loads relevant memories when starting new sessions
- 📚 **Comprehensive Knowledge Base** - Stores solutions, patterns, and decisions
- 🔍 **Powerful Search** - Vector-based semantic search across all memories

### Files Included
- `dist/claude-mem.min.js` - Minified CLI executable
- `hooks/` - Claude Code integration hooks
- `commands/` - Claude Code custom commands
- `package.json` - Package configuration

### Requirements
- Node.js 18+
- Claude Code CLI
- uv (automatically installed if missing)

For documentation and support, visit the [GitHub repository](https://github.com/thedotmack/claude-mem).
