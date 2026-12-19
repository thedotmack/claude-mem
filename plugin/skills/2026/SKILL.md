---
name: "2026"
description: Open my personal Claude-Mem 2026 Year in Review from local memory. Run only on request, including /2026 or $2026.
---

# Claude-Mem 2026: Year in Review

Claude Code and Grok Build accept `/2026` with the full plugin. In Codex use `$2026` with the installer shortcut. If the name is taken or unavailable, use `$claude-mem:2026`. If `/2026` is taken, use `/claude-mem:2026`.

Run only for the person requesting their own recap on their computer. In a shared channel, hosted agent or remote workspace, tell them to run `npx claude-mem@latest 2026` in Terminal on the computer that has their local history. A remote workspace may have different history.

Generate the review only when the person asks for their own 2026 recap. Run this local renderer once. By default it uses aggregate data only.

```sh
node "${CLAUDE_SKILL_DIR}/scripts/open.cjs"
```

Use the absolute directory containing this SKILL.md if the host does not substitute the skill directory. If the person explicitly requests a review with saved titles, append the literal flag `--with-titles` and tell them that titles are embedded in the local HTML. Never interpolate free-form arguments into shell commands. The renderer handles the report, local launch, and empty history. Tool usage is counted by labeled sessions in the report. Keep tool names and counts out of chat.

Relay the short status and clickable local file link from the renderer. Only when the renderer includes “Support on X”, relay that optional link once with the status. Never open the post, like it or repost it automatically. If the terminal can't open a browser, keep the link. If a sandbox prevents writing the private recap, ask for one-time approval to run the same local renderer to save and open the file. Never change folder protections or request persistent access. For other failures, report the specific recovery message and stop. Leave the recap on the device unless the person asks to publish or share it. For public sharing, use the cards or a story based on the film’s aggregate data. Leave out saved titles, prompts, account status and tool breakdowns. Verify the published URL before sharing it. Do not invent stats. The recap plays automatically and stops on three shareable cards. Reduced motion opens directly to the cards. Share My Card opens all three designs in two sizes. Choose one to share, copy or save as a PNG.

After the complete local recap, the person can choose Cloud Sync to start an eligible trial, connect this computer with an existing account or check sync status. The website checks account access. Opening it never proves a trial started or a memory synced. After a person connects, they can rerun `/2026` to check for a past sync receipt on this computer. The recap and cards always work without an account. Leave sign-in, trial confirmation and setup to the person. Never initiate a trial, run the installer, check billing or connect a device on the strength of a recap request. Never ask for credentials.
