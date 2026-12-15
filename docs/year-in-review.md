# Your Claude-Mem 2026 Year in Review

Open your recap on the computer where Claude-Mem saved your work. All your supported tools on that computer can contribute to the same recap. You can watch, replay and share for free.

| Where you work | How to open the recap |
| --- | --- |
| Claude Code or Grok Build with the full plugin | Type `/2026`. If that name is taken, use `/claude-mem:2026`. |
| Codex with the local installer | Type `$2026`. The updated Codex plugin also has `$claude-mem:2026`. |
| Devin or OpenCode | Look for the `2026` skill. In Devin you can also type `/2026`. |
| Other clients, or a shortcut is missing | Run `npx claude-mem@latest 2026` in a local terminal. |

You need a version that includes the command, Node.js, Bun and eligible local history. For an existing npm installation, run `npx claude-mem@latest update` after release and start a new client session. If you installed through a plugin marketplace, update that plugin too. A client can cache its own copy.

The terminal command works without a running worker. Use `--no-open` to print the private file link without opening a browser. In a hosted agent, container or shared channel, run the command yourself on the original computer. Keep the HTML private.

## What you’ll see

The recap plays automatically. With reduced motion enabled, you go straight to the cards. Use **Share** for a PNG. Based on your browser, it opens a share sheet, copies the image or saves it. You choose where to post it.

The private recap can show which tools you used most. It counts distinct eligible sessions by their recorded source. A session with ten memories still counts once, regardless of duration. Legacy sessions can carry a default label. Unrecognized sources are left out of the tool breakdown, and a tie has no single winner. Open **What counted** to see details.

The recap uses eligible local records from calendar year 2026. Remote copies, imports and explicit recap commands are excluded. A new installation with no qualifying history explains how to get started. By default the report omits saved titles. Only use `--with-titles` if you want them included in the private file.

## Cloud Sync is optional

Your tools can already share one local history. Cloud Sync brings new memories across computers. After the cards, you can explore a trial, connect an existing account or check sync status. Opening the recap does not start a trial. The website checks your signed-in account after you choose to continue. The cards and the link to Cloud Sync contain no tool breakdown or memory text.

## How the shortcuts get there

The full Claude-Mem plugin contains the renderer. The local worker installer also sets up the skill for selected clients that use their own skills directory, including Codex, T3 Code, Devin, OpenCode, Copilot CLI and VS Code, Kimi, Kiro, Windsurf, Antigravity, Pi, oh-my-pi and Hermes. Clients control how skills appear in their menus. Codex and Devin can share one shortcut. The installer preserves a personal skill with the same name and respects a disabled `2026` skill.

The dedicated Cursor, Grok Bot, Cowork and OpenClaw plugins include instructions for using the terminal command privately. Each plugin needs its own update. A bot or remote workspace cannot read history from your personal computer through this command.
