---
name: codex-memory-setup
description: Verify Claude-Mem in Codex Desktop after installation or when the user asks whether this Codex checkout captures and recalls memory. Run a synthetic capture check and guide a separate fresh-chat recall check.
---

# Verify Claude-Mem in Codex Desktop

Use a local Codex chat in the user's checkout or a disposable checkout they choose. If the chat is hosted or there is no checkout, explain that this check requires a local Codex checkout with the Claude-Mem worker available. Keep this exercise to one disposable file, one capture turn, and one fresh recall turn.

## Capture

1. Check that the worker is reachable with `npx claude-mem connection codex --json`. An empty receipt can be normal before a test. If the check is unavailable, give the specific error. Some older workers support capture checks through their scoped records, so a missing pending count is not evidence of a stalled observer. If no hooks run, ask the user to review the Claude-Mem hooks through Codex and start a new chat after approval. Do not change trust settings.
2. Use a uniquely named temporary file in the selected checkout. Use an innocuous test decision with a distinctive project label and an arbitrary exact detail. Create a new file with the native edit tool. Never overwrite an existing file, include unrelated project content, or use the memory save tool. Give the normal observer a chance to process the edit. Use the project-level receipt for evidence.
3. Report separate evidence for the prompt, the file action, and the observation. A capture receipt can describe only the latest matching session, so use its session ID with `--session` on subsequent checks and verify that the observation actually records your test fact. If the observation is still pending, report that and recheck after the turn ends in a separate chat. Avoid an unbounded wait.

## Fresh recall

Once a matching observation exists, remove only the temporary file you created. If the receipt is pending until the capture turn ends, leave it for removal after the observation is confirmed and before the recall check.

Ask the user to start a new local Codex chat in the same checkout. Give them a ready-to-paste question that names the test label and asks for the exact detail and file. Do not include the answers in the question. Ask them to use only startup context, make no tool calls, and return UNKNOWN for details they did not receive.

Treat a correct no-tool response as automatic recall of the demonstrated detail. A title-level answer is partial recall. If the detail is missing, use the memory tool in a separate explicit-retrieval check and report that result separately. Setup is verified when the user has evidence for both capture and the result of a genuinely fresh recall turn.
