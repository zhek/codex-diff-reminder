# AGENTS.md

`codex-diff-reminder` — a Codex plugin (Node.js ESM, Node's built-in test runner for tests, npm for distribution).

The implementation is committed: `.codex-plugin/plugin.json`, `.agents/plugins/marketplace.json`, `hooks/hooks.json`, `scripts/watcher.mjs`, `test/watcher.test.mjs`, `package.json`, `README.md`, and `CHANGELOG.md`. The runtime uses only Node.js built-in modules and has no runtime dependencies; `node` (Node.js `>=22`) is required on `PATH`. There is no TypeScript or typecheck step — follow `package.json` scripts if this changes.

Identity is fixed: package, repository, and plugin name `codex-diff-reminder`. Do not rename it to variants such as `codex-cli-diff-reminder`. Codex plugin names use lowercase letters, digits, and dashes (at most 64 characters), and the plugin directory name is expected to match the manifest `name`.

## Non-negotiable rules

- **All code must be covered by automated tests.** New functionality and bug fixes always get one — a bug-fix test must reproduce the original defect (fails before the fix, passes after). An implementation task without tests is not done.
- **Definition of done.** `node --test` passes, new behaviour has a test, and a user-visible change updates `README.md` and `CHANGELOG.md` in the same commit. Documentation is part of the task, not a follow-up. A change with nothing for the user to notice — `chore`, `docs`, `refactor`, test work — does not touch `CHANGELOG.md`.
- **Everything is English.** Code, identifiers, file names, `README.md`, `CHANGELOG.md`. There is no `README.ru.md` and no `docs/` tree; `README.md` is the only user-facing document.
- **README links are absolute.** `README.md` may be published on npm and rendered outside this tree, so every Markdown link and image in it MUST be a full `https://…` URL, including the license. A relative `LICENSE` link is broken there.
- **Changelog first, versions later.** An ordinary PR never touches the version. A user-visible change is added to `CHANGELOG.md` under `## Unreleased` at the top of the file, under the same subheadings a released entry uses: `### Added`, `### Changed`, `### Fixed`, `### Removed`. Such a PR creates no `## [X.Y.Z]` heading, adds no release link, and leaves every version field alone. The `## Unreleased` section is created by the first PR with something to put in it.
- **Only a PR from `chore/release-<version>` moves a version**, and it moves every trace of it in one commit: `## Unreleased` becomes `## [X.Y.Z] — date` with that day's date, `[X.Y.Z]: https://github.com/zhek/codex-diff-reminder/releases/tag/vX.Y.Z` is appended, and the version in `package.json` and the plugin manifest (`.codex-plugin/plugin.json`, or root `plugin.json` for an Agent Plugins v1 package) becomes `X.Y.Z`. A feature raises the minor, a fix the patch. The commit is `chore: release <version>`. There is no `release` commit type in this project: squash-merge turns the PR title into the commit on `main`, so a type from the convention beats a prettier word. Anything a release PR leaves behind in `Unreleased` silently ships with the next release, which is the cost of a partial release PR.
- **Write `CHANGELOG.md` and `README.md` from the user's side.** What changed in behaviour, what became configurable, what stopped working. Implementation detail — function and module names, how hooks dispatch, internal protocol fields — does not belong in a document a user reads; put it in code comments or the PR description. The test: if a line cannot be checked without opening the source, it is not a description for the user.
- **README pins every user-visible value.** A change that introduces or alters an option, user-visible text (message, reminder, error text), a default value or a constant must state it verbatim in `README.md`: the exact option name, its default value (say so when there is none), the text itself rather than a summary, and the constant's exact value and unit. "A configurable message" or "an error message" is not enough — a reader must be able to check the value without opening the source.
- **No logging to stdout.** Codex command hooks read one JSON event on stdin and parse JSON from stdout; a stdio MCP server uses stdout as its protocol stream. Never write diagnostics there. Use stderr for temporary debugging during development and remove it before merge.

## Commands

```bash
node --test                         # full suite (same as npm test)
node --test test/watcher.test.mjs   # single file
npm pack                            # inspect the published package contents
```

The runner is **Node's built-in test runner** (`node:test`), not Bun or a third-party framework. Do not "fix" a failing test by switching runners. There are no runtime or dev dependencies to install.

Local Codex testing:

```bash
codex plugin marketplace add .                              # register a repo-local marketplace
codex plugin add codex-diff-reminder@<marketplace>          # install from that marketplace
codex plugin list                                           # inspect installed plugins
codex plugin remove codex-diff-reminder@<marketplace>       # uninstall before reinstalling
```

These commands use the committed `.agents/plugins/marketplace.json` and `.codex-plugin/plugin.json`. Codex installs a marketplace plugin by copying it into its plugin cache, so edits in this checkout are not live: reinstall the plugin after changing code, manifest, options, or hooks, then start Codex again. `/plugins` browses plugins and `/hooks` views and manages lifecycle hooks. Codex fingerprints plugin contents and requires approval for plugin hooks; changing hook files invalidates that approval, so re-approve them in `/hooks` or pass `--dangerously-bypass-hook-trust` only for trusted automation. Hook approval is persisted in `~/.codex/config.toml` under `[hooks.state."<hook-key>"]` as `trusted_hash`.

Before a release, verify the packed tarball, not only the sources: `npm pack`, extract it into a temporary directory, point a local marketplace entry at the extracted plugin directory, add that marketplace with `codex plugin marketplace add <marketplace-dir>`, install with `codex plugin add codex-diff-reminder@<marketplace>`, start `codex`, and confirm the plugin loads and its entrypoint works. `node --test` loads sources from the repo and does not catch runtime files omitted from the npm package by `files` or `.npmignore`.

## Plugin structure that matters

- **This project uses the native Codex plugin manifest** at `.codex-plugin/plugin.json`. Do not add a root `plugin.json` or switch to an Agent Plugins v1 package without an explicit decision: native Codex plugins support skills, commands, agents, hooks, MCP servers, and apps; Agent Plugins v1 keeps skills and MCP, while apps, hooks, and interface metadata are available only through the `com.openai` extension namespace. Do not create two root manifests by accident or assume one format's features exist in another.
- **The native Codex plugin manifest** is `.codex-plugin/plugin.json`; its `name` is expected to match the plugin directory name and its version must stay in sync with `package.json`. Codex discovers hooks from the manifest's `hooks` field, or from `hooks/hooks.json` by default for a native plugin. The plugin package must include the root manifest and every referenced runtime file — npm's `files` field and `.npmignore` can silently drop them.
- **Codex command hooks** exchange JSON on stdout: stdin carries one JSON event, exit 0 with empty stdout means "no opinion", and invalid output, timeouts or nonzero exit codes contribute no decision. Keep the protocol stream clean. Plugin hooks get `PLUGIN_ROOT`, `CLAUDE_PLUGIN_ROOT`, `PLUGIN_DATA` and `CLAUDE_PLUGIN_DATA`; the working directory is in the JSON `cwd` field. Quote paths in shell commands.
- **Codex is not Claude Code, Qwen Code, or Cursor.** Do not copy Claude Code, Qwen Code, Gemini CLI, or OpenCode plugin docs/APIs without checking Codex support. Codex reads Claude- and Cursor-compatible plugin manifests and hook shapes for compatibility, but the Codex-native manifest takes precedence and compatibility is partial.

## Git conventions

Commit messages are **English**, Conventional Commits.

Types: `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `chore`. Dependency bumps, build/config changes, and formatting land under `chore`.

```text
<type>: <description>
```

- **No scope.** The description is enough; a scope repeats the area and filters nothing.
- Keep the body short. The code says *what*; the commit says *why*. Long bodies go stale faster than short ones.

Rules:

- **`main` is always green** — `node --test` passes.
- **One branch per unit of work**, branched from `main`: `feat/<slug>`, `fix/<slug>`, `chore/<slug>`.
- **`feat:` and `fix:` carry their tests in the same commit** — the test ships with the code, not in a follow-up.
- **Rule changes are `docs:` commits.** Editing `AGENTS.md` goes in a `docs:` commit, separate from implementation commits.
- **Documentation follows the change.** When a change is user-visible, `README.md` and `CHANGELOG.md` are updated in the same commit as the behaviour they describe; a docs-only edit may touch either alone.
- **Squash-merge** the PR into `main`; the PR title becomes the commit message.

## Docs

- Official Codex documentation: `https://developers.openai.com/codex/`. The source repository is `https://github.com/openai/codex`, and the curated plugin examples are in `https://github.com/openai/plugins`.
- Relevant pages: `plugins/build#plugin-structure`, `config-advanced#hooks`, `skills`, and `cli/slash-commands` under `https://developers.openai.com/codex/`.
- When filling out `README.md`, start with `# Codex Diff Reminder` exactly — the original heading, no brand and no emoji — followed by one sentence: what the plugin adds and where. It is the only user-facing document.
- `README.md` is published on npm, so every link and image is a full `https://…` URL, including the license.
