---
name: codex-memory-setup
description: Verify Claude-Mem in Codex Desktop after installation or when the user asks whether this Codex checkout captures and recalls memory. Run a synthetic capture check and guide a separate fresh-chat recall check.
---

# Verify Claude-Mem in Codex Desktop

Use a local Codex chat in the user's checkout or a disposable checkout they choose. If the chat is hosted or there is no checkout, explain that this check requires a local Codex checkout with the Claude-Mem worker available. Keep this exercise to one disposable file, one capture turn, and one fresh recall turn.

## Capture

1. From the checkout, run `node "<plugin root>/scripts/codex-capture.cjs" --json`. Resolve the plugin root two directories above the directory containing this loaded SKILL.md. This checker ships with the plugin and needs no npm download. If the shell cannot reach the local worker because loopback is restricted, request normal approval to retry that read-only check. An empty receipt can be normal before a test. If the check is unavailable, give the specific error. Some older workers support capture checks through their scoped records, so a missing pending count can be normal. If no hooks run, ask the user to review the Claude-Mem hooks through Codex and start a new chat after approval. Do not change trust settings.
2. Use a uniquely named temporary file in the selected checkout. Use an innocuous test decision with a distinctive project label and an arbitrary exact detail. Create a new file with the native edit tool. Never overwrite an existing file, include unrelated project content, or use the memory save tool. Give the normal observer a chance to process the edit. Use the project-level receipt for evidence.
3. Report separate evidence for the prompt, the native file action, and the observation. Re-run the packaged checker with `--json --session "<capture session ID>" --file "<temporary filename>" --fact "<exact synthetic detail>"`. The `fileObservation` field identifies an observation for that edit that contains the exact detail. A generic tool or observation receipt can describe a different action, so it does not verify the edit. If evidence is pending, report that and recheck after the turn ends in a separate chat. Avoid an unbounded wait.

## Fresh recall

Once a matching observation exists, remove only the temporary file you created. If the receipt is pending until the capture turn ends, leave it for removal after the observation is confirmed and before the recall check.

Finish the capture turn before asking for the recall test. The observer can record an edit before it writes the detailed session summary, so an immediate fresh chat can receive only the title. Tell the user to let the observer finish before opening the recall chat. Give them the packaged checker command with the same arguments and `--startup` if they want to check readiness from a terminal in this checkout. The command prints `startupPreview: "ready"` once the local worker's startup preview contains both exact answers. A preview is not evidence of what Codex actually received.

Ask the user to start a new local Codex chat in the same checkout. Give them a ready-to-paste question that names the test label and asks for the exact detail and file. Keep the actual question free of both answers. Ask them to use only startup context, make no tool calls, and return UNKNOWN for details they did not receive.

Treat a correct no-tool response as automatic recall of the demonstrated detail. A title-level answer is partial recall. If the detail is missing, use the memory tool in a separate explicit-retrieval check and report that result separately. Setup is verified when the user has evidence for both capture and the result of a genuinely fresh recall turn.
