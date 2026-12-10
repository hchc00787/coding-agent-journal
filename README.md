# coding-agent-journal

Local-first CLI that turns AI coding-agent session logs (Claude Code JSONL transcripts today) into a durable work journal: task, actions, files touched, token usage, and an honest outcome per session.

## Quick start

    npm install -g github:hchc00787/coding-agent-journal
    agent-journal --input ~/.claude/projects --out ./agent-journal-out

Then open `agent-journal-out/journal.html` or read `journal.md`. Everything stays on your machine: no upload, no commit, no network.

## Example output

![Example journal.html](docs/journal-demo.png)

```md
## 2026-11-01 - ~$0.18 list-price est.

### demo-shop · claude-sonnet-4-5 · ~$0.18 (list-price est.)
- Task: Fix the refund flow so it charges the upgraded price [REDACTED] and update tests in <project>/src/billing.test.js
- Tokens: in 25000 / out 5300 / cache read 50000 / cache write 4000
- Files modified (Edit/Write): <project>/src/refund.js
- Outcome: log-reported pass - 41 passing (log-reported)
```

## Example: a run over a real corpus

Aggregate numbers only (no session content), from running the CLI over 84 real Claude Code sessions (101 files, 23 dated days plus 2 undated sessions, public test data of daaain/claude-code-log, MIT, used locally and not redistributed):

| | |
|---|---|
| Sessions parsed / malformed lines | 84 / 0 |
| Models seen | Sonnet 4, Sonnet 4.5, Haiku 4.5, Opus 4, Opus 4.1, Opus 4.5, Opus 4.6, Opus 4.7 |
| Outcome: log-reported pass / failure / unknown | 4 / 6 / 74 |
| Known list-price estimate (sessions with a priced model) | about $39.5 |
| Sessions shown as `unknown cost` | 7 (mixed models, 1h cache writes, or no usage data) |

Most sessions end as `unknown` on purpose: with no test-count or exit-code signal in the log, the tool does not guess. See "Principles" below.

## How it differs from a plain log viewer

- It makes one journal entry per session (task, files, tokens, outcome) instead of replaying the transcript.
- It never upgrades a claim: an outcome is `pass` only when the log itself recorded test output, and the report says it did not rerun anything.
- Costs are list-price estimates with a dated source, and `unknown` rather than a made-up rate when the model or usage is unclear.
- It runs offline and writes only into a directory it owns.

## Status: experimental (v0.1.0)

Automated tests use bundled synthetic fixtures. The parser was also run over 84 real Claude Code sessions from real workspaces (public test data of daaain/claude-code-log, MIT, used locally and not redistributed): all parsed without errors, 0 malformed lines. Outcome detection and redaction are heuristic, cost figures are list-price estimates, not billed spend, and Codex and other agents are not supported. See [CHANGELOG.md](CHANGELOG.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## Principles

- **Local-only by default.** Reads logs, writes `journal.md` / `journal.html` into an output directory whose `.gitignore` excludes everything. No upload, no commit, no network.
- **Honest outcomes.** Each session gets one of:
  - `log-reported pass` / `log-reported failure` - a signal (test counts or nonzero exit codes) appeared in tool-output text recorded in the log. That text is self-reported by whatever ran in the session; this tool did not rerun or verify it. A command exiting 0 is neutral: it is mentioned only as that fact and never makes a pass; a nonzero exit code counts as failure evidence.
  - `agent-claimed only` - the last agent message explicitly states completion ("done", "fixed", "tests pass"...) with no corroborating signal. Questions and plans ("I'll look into it") do not count.
  - `unknown` - no outcome signal. A command exiting 0 is reported only as that fact in the detail text; it never turns a session into a pass.
- **Files** are tracked as `modified` (Edit/Write tool calls) or `read` (Read tool calls), separately. Markdown lists the paths; HTML shows only counts. Bash-driven changes are not detected. Test-pass text found inside a Read result or quoted source can look like a test run; outcome detection is heuristic.
- **Safety of output.** Everything taken from logs is treated as untrusted: values are escaped in HTML, neutralized in Markdown (no live images, links or headings), and token counts must be finite non-negative numbers or the session is marked partial/unknown. The tool writes only into a directory it owns: a new one, an empty one, or one it created earlier (marked by `.agent-journal-output`). Any other non-empty directory is refused without changes, so it cannot touch another project's files or `.gitignore`. The output directory contains its own `.gitignore` with `*`.
- **Costs are never presented as actual spend.** Cost is shown only as an estimate at Anthropic's published API list prices (dated, source URL in the report footer), labeled `list-price est.`; it is not billed spend (subscriptions, batch, long-context, fast mode, regional pricing and 1h cache writes are not modeled). Models missing from the table show `unknown cost`; there is no fallback rate. The tool does not read actual billed cost.
- **Heuristic redaction, not a guarantee.** Secrets and private paths are pattern-redacted and task text is bounded. This is **not comprehensive**. `--full-text` embeds longer verbatim excerpts, prints a warning, and its output must be reviewed line by line before any sharing.

## Install

The npm registry package is not published yet; install from this repository as shown in Quick start above.

## Usage

From a source checkout:

    node bin/agent-journal.js --input ~/.claude/projects --out ./agent-journal-out
    node bin/agent-journal.js --input ~/.claude/projects --out ./agent-journal-out --since 2026-11-20
    node bin/agent-journal.js --input ~/.claude/projects --out ./agent-journal-out --full-text   # longer excerpts; review before sharing

Options: `--input <dir>` (session log directory), `--out <dir>` (output directory), `--since YYYY-MM-DD` (include only sessions starting on or after that date; excludes undated sessions), `--full-text` (longer log excerpts).

When installed globally, replace `node bin/agent-journal.js` with `agent-journal`.

## Log format coverage (best-effort)

Based on third-party documented formats, not an official schema:
- https://claude-dev.tools/docs/jsonl-format
- https://github.com/markmdev/claude-skills/blob/main/transcript-parser/references/transcript-schema.md

Covered: `user` / `assistant` entries, tool_use blocks, tool_result text blocks, per-`message.id` usage dedupe, `uuid` line dedupe, out-of-order timestamps, malformed-line skipping.
Covered with limits: standard sibling-session text spill files (`<session-id>/tool-results/<tool-use-id>.txt`, including the parent session's shared spill directory for subagent transcripts) are read for outcome evidence. Reads are capped at 5 MB and keep head plus tail; missing or truncated spill output is labeled. Structured `.json` spill files are detected and labeled unsupported but not read; arbitrary `persistedOutputPath` values from logs are not followed; symlinked spill files or spill directories are refused. Not covered: `file-history-snapshot` diffs, `progress` / `queue-operation` noise (ignored), Codex or other agent formats. Sidechain events that appear inside a file are included in that file's session; separate subagent files appear as separate entries, not merged. Bundled fixtures are synthetic. As a smoke test (not bundled, not a compatibility claim), the parser was also run on openly licensed public test fixtures from daaain/claude-code-log (MIT) and jakemarsh/ccthread (MIT): it parsed all files without error, and the run exposed two bugs (Windows-style paths, mixed-model sessions) that are fixed. Wider smoke run: 32 MIT-licensed public fixtures from daaain/claude-code-log, whose `version` fields range from 1.0.24 to 2.1.198, parsed without error. Those are fixture files written by other projects, so this smoke run shows the parser does not crash on them. Separately, the parser was run over 101 real Claude Code session transcripts from real workspaces (public test data of daaain/claude-code-log, MIT, used locally and not redistributed): 84 sessions across 23 dated days (plus 2 sessions with no timestamps) parsed without errors and 0 malformed lines, covering model IDs from May-2025 Sonnet/Opus 4.0 to Opus 4.7. That validates the parsing path on one real-world corpus; it still does not show compatibility with every current real-world log. Sessions mixing several models show unknown cost.

## Development

From a source checkout:

    npm test

Run the parser smoke check against externally cloned public fixture directories (no network access from the smoke script itself):

    npm run smoke:fixtures -- /path/to/claude-code-log/test/test_data /path/to/ccthread/tests/fixtures

The command prints counts as JSON and exits nonzero if any `.jsonl` file throws during parsing or if the supplied roots contain no `.jsonl` files. `no_session` means the parser returned no supported session, not necessarily that the file was empty; `empty_files` counts files with no non-whitespace content. Version counts cover top-level `version` fields found anywhere in each file. Symlinked files and directories are skipped and counted as `skipped_symlinks`. Error paths are relative to the supplied roots, but review output before sharing it. Public fixture smoke is crash-resistance evidence only; it is not a real-world Claude Code compatibility claim.

## Credits and license

MIT, see LICENSE. The log format notes come from third-party documentation (links above); no third-party code or fixture content is included in this repository. Public fixtures mentioned in the coverage section were used only for local smoke testing and are not redistributed.
