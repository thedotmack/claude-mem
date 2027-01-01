---
name: remember
description: Explicitly save a durable preference, architectural decision, or verified fix into CMEM memory.
---

When the user asks to remember something durable for future sessions:

1. Distill the conclusion into a concise, self-contained note with a clear `title` and concrete `text` (include file paths, invariants, or commands that future sessions need).
2. Confirm the note contains **zero secrets, tokens, passwords, or `<private>` blocks**.
3. Call `save_memory({ title, text, project })` scoped to the current workspace project (or omit `project` for a cross-project preference).
4. Report briefly what was saved so the user can correct or redact it if needed.
