---
name: build-and-release
description: Fully automate building and releasing a coding task.
---

# Build and Release

Deploy a subagent to fully automate a coding session as if it were typing in it itself.

Use these claude-mem skills in order:

1. `build`
2. Merge the ready PR and continue from updated main.
3. `release`

Pass the task on word for word, with what the user has already said about it:

Task: $ARGUMENTS
