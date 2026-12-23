## Summary

<!-- What the user can do after this change that they could not do before. -->

## Scope

- Branch: `feat/<slug>`
- Issue: #<issue>

## Checklist

### Behaviour and tests

- [ ] New behaviour is covered by automated tests in the same PR.
- [ ] Tests assert observable behaviour (hook JSON input/output, command output, user-visible text, defaults), not internal implementation details.
- [ ] `README.md` states every user-visible option, label, default value and requirement verbatim.

### Verification

- [ ] `bun test` passes.
- [ ] `bunx tsc --noEmit` passes.
- [ ] If entrypoints or the published package changed, the packed tarball is verified: `npm pack`, extract it into a temporary directory, point a local marketplace entry at the extracted plugin directory, add that marketplace with `codex plugin marketplace add <marketplace-dir>`, install it with `codex plugin add codex-diff-reminder@<marketplace>`, start `codex`, and confirm the plugin loads and the new behaviour works; `bun test` only loads repo sources and does not catch files missing from the package.

### Documentation and changelog

- [ ] `README.md` is updated in English; there is no `README.ru.md` and no `docs/` tree.
- [ ] The user-visible change is under `## Unreleased` in `CHANGELOG.md`, under `### Added`, `### Changed`, `### Fixed` or `### Removed`.
- [ ] Version fields in `package.json` and the plugin manifest (`.codex-plugin/plugin.json`, or root `plugin.json` for an Agent Plugins v1 package) are unchanged; only a release PR moves them.

### Commits

- [ ] Feature commits include their tests in the same commit.
- [ ] A change to the project rules in `AGENTS.md` is a separate `docs:` commit.
