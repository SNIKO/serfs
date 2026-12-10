---
"serfs-ai": patch
---

Fix Claude turns that hang after the model has replied. A turn now ends at the SDK `result` message and closes the Claude Code process, even when the CLI would stay alive, for example for a background shell task. Claude runs now set `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` by default, so Bash commands are no longer moved to the background. To opt back in, set it to an empty string through `env` or `claudeOptions.env`.
