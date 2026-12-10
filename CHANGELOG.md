# Changelog

## Unreleased

- Adds a `--since YYYY-MM-DD` flag that keeps only sessions starting on or after that date (undated sessions are excluded when the flag is used). Thanks to @rishav-raj-genx for PR #11, which closes #10.
- Day headings show `unknown cost` instead of `~$0.00 list-price est.` when no session on that day has a known cost (Markdown and HTML). Thanks to @lb1192176991-lab for PR #9, which fixes #8.
- Groups sessions without timestamps under an "Undated" heading (listed last, in Markdown and HTML) instead of an empty date, and the CLI summary counts only dated days. Thanks to @kragent66-glitch, who independently proposed the same fix with a regression test in PR #7.
- Adds npm package metadata and a publish tarball allowlist so future registry evaluation starts from a minimal installable package. The package is not published yet.
- Reads standard Claude Code text spill files (`tool-results/<tool-use-id>.txt`) for outcome evidence, labels missing, truncated or unsupported spill output, and refuses arbitrary paths or symlinked spill locations.
- Adds a local public-fixture smoke command for reproducible parser crash-resistance checks against externally cloned MIT-licensed fixture directories.

## 0.1.0 - 2026-11-03

First public release (experimental).

- Parses Claude Code JSONL session logs into `journal.md` and `journal.html`.
- Per-session outcome labels: log-reported pass or failure, agent-claimed only, unknown.
- Token usage with list-price cost estimates. Estimates are not billed spend.
- Heuristic redaction of common secret patterns. Not a safe-anonymization guarantee.
- Known limits: real logs not yet validated, Bash file changes not detected, separate subagent files are separate entries, no Codex support.
