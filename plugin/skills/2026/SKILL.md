---
name: "2026"
description: Generate and open a personal Claude-Mem 2026 Year in Review from locally saved memories when the user requests their 2026 recap or invokes /2026. For personal reviews only.
---

# Claude-Mem 2026: Year in Review

If another Claude Code skill uses the same name, `/claude-mem:2026` opens this one.

Generate the review only when the person asks for their own 2026 recap. Run this local renderer once. By default it uses aggregate data only.

```sh
node "${CLAUDE_SKILL_DIR}/scripts/open.cjs"
```

Use the absolute directory containing this SKILL.md if the host does not substitute the skill directory. If the person explicitly requests a private review with saved titles, append the literal flag `--with-titles` and tell them that titles are embedded in the local HTML. Never interpolate free-form arguments into shell commands. The renderer handles the private report, local launch, and empty history.

Relay the short status and clickable local file link from the renderer. If the terminal can't open a browser, keep the link. On failure, report the specific recovery message and stop. Never open the file yourself, query memories in chat, invent unavailable stats, or upload anything. The recap plays automatically and stops on three shareable cards. Reduced motion opens directly to the cards. One click shares the featured PNG, copies it for pasting, or saves it locally depending on browser support. More cards offers all three designs in two sizes.

After the complete local recap, the person can choose Cloud Sync to start an eligible trial, connect this computer with an existing account or check sync status. The website checks account access. Opening it never proves a trial started or a memory synced. After a person connects, they can rerun `/2026` to check for a past sync receipt on this computer. The recap and cards always work without an account. Leave sign-in, trial confirmation and setup to the person. Never initiate a trial, run the installer, check billing or connect a device on the strength of a recap request. Never ask for credentials.
