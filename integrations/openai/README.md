# Codex-Mem for the OpenAI plugin directory

The portable package in `codex-mem/` connects Codex, ChatGPT, and ChatGPT Work to the hosted CMEM memory service over OAuth. The package’s workflow retrieves synced memories after a user asks for them. The local Codex integration provides automatic capture and startup context through trusted hooks. OpenAI’s directory ZIP format excludes lifecycle hooks.

## Build the ZIP

From this directory, run:

```sh
cd codex-mem
zip -r /tmp/codex-mem-openai.zip plugin.json mcp.json skills assets
unzip -t /tmp/codex-mem-openai.zip
```

Upload the ZIP in [OpenAI Platform Plugins](https://platform.openai.com/plugins), select the verified publisher, connect and scan `https://cmem.ai/api/mcp`, and complete the domain challenge generated for that draft. Inspect the actual tool list and OAuth scope requests in the portal. The CMEM server exposes additional tools beyond this package’s lookup workflow, including save tools. Review the capabilities OpenAI discovers before submission.

The OAuth extension in `mcp.json` is required by the submission portal. The tested standalone and Desktop-bundled Codex clients accepted the listing and skill from the unpacked ZIP, but their local marketplace loaders rejected the per-server submission extension. In a disposable copy with only that extension removed, Codex listed the CMEM HTTPS server and prompted for a connection. Verify the portal-generated package separately before treating directory installation as tested.

Prepare an isolated reviewer account with both of these projects.

| Project | Seeded records |
| --- | --- |
| Directory Review Orchard | A rollout-label decision with value `orchard-green-482`, a related observation about completing staging, and a rollout handoff summary whose next step is to run the smoke test. |
| Directory Review Harbor | A maintenance-window decision with value `Tuesday 22:00–22:30 UTC`. |

Keep the reviewer credentials in the portal and provide a reviewer-accessible recording after running the five positive and three negative cases in the package. The listing uses the requested Codex-Mem name and identifies the independent publisher. Confirm that the public name passes OpenAI brand and listing review before submitting.

## Verify each host

1. In a new chat, use a unique project label and a synthetic fact. Ask the host to work with the fact without asking it to save or search memory. For a local Codex run, also ask for a native edit in a disposable checkout. Check the relevant backing store for the exact prompt, action, and observed detail.
2. Remove the test file if one was created. Start another fresh chat in the same project. Ask for the exact fact using startup context only and require `UNKNOWN` when the detail is missing. Verify that the reply did not call a tool.
3. Run an explicit CMEM lookup separately. Check that it returns the captured record through the connected account, or seed an explicitly saved control and label it as such. Repeat the blinded probe in an unrelated project.

Record the host, connection, evidence IDs, and exact replies for Codex, ChatGPT Chat, and ChatGPT Work. Work managed hooks are a separate administrator feature and require their own run.

[Submission requirements](https://developers.openai.com/plugins/deploy/submission) · [Plugin requirements](https://developers.openai.com/plugins/plugin-guidelines) · [Hook availability](https://learn.chatgpt.com/docs/hooks)
