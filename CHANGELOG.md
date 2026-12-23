# Changelog

## [1.0.0] — 2026-12-23

### Added

- Codex CLI plugin with `PreToolUse`, `PostToolUse`, `UserPromptSubmit` and
  `SessionEnd` hooks that watches files read or edited by the agent, prevents
  overwriting externally modified files, and injects line-numbered change
  reminders into the next prompt with size, cache and context budgets.
- File tracking for `apply_patch` patches, file tools exposing `file_path` or
  `path`, simple shell read commands (`cat`, `head`, `tail`, `sed -n`), and
  `@path` mentions in user prompts.

[1.0.0]: https://github.com/zhek/codex-diff-reminder/releases/tag/v1.0.0
