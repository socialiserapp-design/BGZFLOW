# Map-reduce protocol

How a full audit reads a whole codebase without any one model holding it all.

## The records

`bgz audit init` creates the audit folder:

| File | Holds |
|---|---|
| `audit.json` | target, scope, answers, HEAD, run fingerprint and its components |
| `ledger.json` | every owned source file with SHA-256, line count and size |
| `chunks.json` | reading chunks of about 500 to 1,500 lines, each with an assignee and related chunks |
| `capabilities.json` | the self-check: tools found, what runs here, what routes elsewhere, what is blocked |
| `logs/<chunk>.json` | one learning log per chunk |
| `artifacts/` | large results: scan, findings, triage, coverage, excluded files, worker plan |

A file left out of the ledger is listed in `artifacts/excluded.jsonl` with its reason (docs, lockfile, generated or vendored, not source, binary, oversize, secret file). Check that list once: if owned code is in it, re-run init with `--include-docs`, a wider `--scope` or a larger `--max-file-kb`.

## Who does what

| Work | Worker |
|---|---|
| Reading chunks and writing learning logs | cheap, unlimited or local high-context models |
| Cross-boundary tracing from entry point to host | frontier model |
| Synthesis and the report | frontier model |
| Adversarial verification of the leading findings | frontier model from a different family than the synthesiser |

`artifacts/worker-plan.json` holds the split and the chunk assignment. Tiers are capability levels; fill them from whichever authorised models are available. If no bulk worker exists, say so before starting: frontier models reading every chunk is a cost the user should choose.

## Map: one reader per chunk

Give each reader only its chunk. A reader:

1. Gets the template: `bgz audit log-chunk --audit <dir> --chunk <id> --template`.
2. Reads every line of every file segment in the chunk. A segment is a line range; a long file spans several chunks.
3. Opens a related chunk's file only to follow an import it cannot understand otherwise.
4. Fills the log and submits it: `bgz audit log-chunk --audit <dir> --chunk <id> --worker <name> --model <model> --file <log.json>`.

The log:

```json
{
  "summary": "What this chunk does and how it connects to the rest (40+ characters).",
  "files": { "path/to/file.ts": "What this file does and anything surprising in it." },
  "findings": [
    { "class": "silent-fallback", "file": "path/to/file.ts", "line": 42, "claim": "Render failure returns null and the caller reports success.", "bucket": "Observed" }
  ],
  "questions": ["What a later reader or the tracer must answer."]
}
```

The engine rejects a log when a file has no real note, every note is the same, a finding cites a file outside the ledger or a line past the end of the file, or a bucket is not one of the four. It stores the hash of each file as it was read.

Reader rules:

- Report what the code does, not what its name or comment says it does.
- Use the scanner classes where they fit (`hardcoded-disabled-flag`, `hardcoded-branch-gate`, `dropped-parameter`, `silent-fallback`, `unused-env`, `mcp-schema-drops-field`, `duplicate-engine`, `cross-package-import`, `mock-mirage`, `runtime-dependency`) so triage can cluster them.
- A finding you did not trace is `Inference` or `Unverified`, never `Observed`.
- If the chunk cannot be read as given, stop and say why. Do not log a guess.

## Coverage gate

`bgz audit coverage --audit <dir>` re-reads the target and exits non-zero unless every ledger file is verified:

| State | Meaning | Fix |
|---|---|---|
| unread | its chunk has no log | read and log the chunk |
| stale | the file changed after it was read | read and log that chunk again |
| missing | the file is gone or no longer owned source | `bgz audit init --refresh` |
| new file | a file appeared that the ledger does not hold | `bgz audit init --refresh`, then read the new chunk |

A refresh keeps existing chunks and logs, appends chunks for new files and issues a new fingerprint. The report must cite the current one.

## Reduce

1. `bgz audit triage --audit <dir>` clusters every logged finding by class and folds repeats together. It writes `triage.md`, `triage.json` and `triage-input.jsonl`.
2. Optional: have Jev or any classifier label `triage-input.jsonl` and pass `--labels <file>` with one `{"id":"c0003#2","cluster":"name"}` per line. Paid Jev runs only where the user has it switched on.
3. Page the clusters, largest first. Join them with the scanner findings for the same files.
4. Trace: for each entry point in `scan.json` (`sections.trace.entryPoints`), follow the call to the host and record each hop as `file:line`.
5. Hand the leading findings and the raw evidence, not your conclusions, to the adversarial verifier.
6. Write the report to the contract and run the gate.

## Keeping context small

Never paste an artifact into a prompt. Use `bgz audit page` with `--grep`, `--head`, `--tail` or `--lines`, and raise `--max` only when a slice is truly too short. Summaries on screen are counts; the detail stays on disk.
