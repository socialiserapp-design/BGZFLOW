# Claude Opus

match: opus
tier: strong
checked: 2026-11-18
recheck: 2026-12-18

## Use for
- Multistep building in a real repository, and code review. Testers report more bugs caught and fewer false alarms in review. [official](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-5)

## Settings
- Default effort is medium and is usually enough: at medium it matched the previous version at high with fewer tokens. Use the highest levels only for a measured gain.
- To make it think less, lower the effort; wording is less reliable. Keep the output limit high for long builds.
- Cap subagents with the host's depth and concurrency settings.

## Order wording
- Add: "Deliver what was asked, at the scope intended."
- Wrap pasted code, diffs and orders in tags so content is not read as instructions.
- Do not add "double-check your work" lines: they cause over-verification.
- To stop bloat, paste the vendor's restraint list: make only requested or clearly necessary changes; no refactors or extra options; no comments on code you did not touch; no error handling for impossible cases; validate only at system boundaries; no helper for a one-time operation. [official](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices)

## Worker lines
- Deliver what was asked, at the scope intended.
- Make only requested or clearly necessary changes. No refactors, no extra options, no comments on code you did not touch, no error handling for cases that cannot happen, no helper for a one-time operation.
- A progress note is not the end of the job. Work until every command under "Done means" passes or you hit a real blocker.

## Failure modes and fixes
- Early stop: a text-only end of turn after a progress update ends the loop. Treat it as a report, not completion. Keep a task checklist and let the harness continue it at most 2 or 3 times.

## As reviewer
- Ask for every finding and filter in a second pass. "Only high severity" or "be conservative" is followed literally and under-reports. [official](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5)
- A fast review pass keeps its accuracy. See `review-opus`.
