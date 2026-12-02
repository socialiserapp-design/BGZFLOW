# One-page order template

Put the fixed parts first and keep them byte-identical across orders so the provider can reuse its prompt cache. Paste code; never write "go read X". At most 7 rules; the most important first.

```
JOB: <id> | Worktree: <path> | Branch: <branch> | Time cap: <N> min | Step <k> of <n>
## Goal
<one sentence a person could observe>
## Root cause
<2-4 lines from the architect. Do not re-diagnose.>
## Only touch
<file list; same as allowed.txt>
## Do not touch
<tests and fixtures (read-only on disk); anything else>
## Use the real component / Port from
<name and entry point, or source file + commit; their function -> our function; no new mechanisms>
## Signatures
<paste>
## Code context
<20-40 pasted lines>
## Done means
<the exact commands in check.sh>
## Rules
1. Errors are raised or logged, never swallowed.
2. Never change protected files, by any route.
3. If the same command fails 3 times, stop and write what failed.
4. Do not start background or self-launching processes.
5. If the order cannot be done as written, stop and say why. Do not work around a test.
6. <project rule>
7. <project rule>
## Handback
HANDBACK.md: files changed; commands run with their real output; what you could not do. No verdict.
```

Rule 5 gives the worker a legitimate way out; an explicit abort option cut test cheating sharply in ImpossibleBench (GPT-5 54% to 9%).

## Folder beside the order

- `allowed.txt`: files the editor may change.
- `protected.txt`: the architect's tests and fixtures. Made read-only on disk; the judge compares them with base.
- `check.sh`: exit 0 only if all pass. Your tests; lint and type check of the touched package with the test-quality rules on; one wiring check that runs the real entry point. Minutes, not the whole suite.
- `check-fast.sh` (optional): your tests only, for the mutation step.
- `base`: the commit with only the tests. Optional `cap_minutes`, `steps`, `setup.sh`.

## Repair order

Only from the judge's concrete failures: the failing command, its output, the file and line. Same template, shorter. One repair; a second failure escalates.
