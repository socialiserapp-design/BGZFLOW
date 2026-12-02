# Report contract

`bgz audit validate --audit <dir> --report <file>` rejects a report that breaks any rule here. Each rejection has a code and, where possible, a report line.

## Header

```
Audit fingerprint: <64 hex characters from audit.json>
Coverage: 100% (<verified>/<total> files)
```

The gate recomputes coverage itself. A stated 100% over an incomplete ledger is rejected (`coverage-incomplete`), as is a fingerprint from another run (`fingerprint-mismatch`).

## Sections

These nine `##` headings are required. Put Diagnosis and Target Modular Architecture FIRST so the founder sees the real architectural story before the inventories.

1. `## Root Architectural Diagnosis` (must explicitly diagnose every critical god file >=2,000 lines, every build-time rewrite script, and top shared DB table write conflicts found in `artifacts/architecture-xray.md`)
2. `## Target Modular Architecture` (clean target boxes with one job, one front door, one writer per table, PLUS an explicit **What to delete / simplify** verdict)
3. `## Button-to-host execution trace`
4. `## Dead-wire & unused-capability sweep`
5. `## Duplicate-engine & coupling map`
6. `## Real-host runtime capability probe`
7. `## Recommendations`
8. `## Falsification / Counter-Evidence`
9. `## Swarm-ready root-cause batches`

Every fenced code block starting with `// path/to/file.ts:line` is mechanically verified against the real file on disk (`fabricated-code-quote` rejects invented code). Add product, commercial or design sections freely. The claim rules apply to them too.

## Claims

Every bullet, numbered item and table row is a claim and carries one tag:

| Tag | Means | Must include |
|---|---|---|
| `[Observed]` | seen in this run | a `file:line`, an `artifacts/` file, or the command in backticks |
| `[Source-backed]` | an outside source says so | the primary source URL and its date as `YYYY-MM-DD`, on the same line |
| `[Inference]` | reasoned from observations | nothing extra; say what it rests on |
| `[Unverified]` | not checked | nothing extra; say what would check it |

Other tags (`[Verified]`, `[Confirmed]`, `[Fact]`) are rejected. A bullet that only introduces a list and ends with a colon is exempt, as are `Allowed Files` entries. Keep prose paragraphs for connecting text; put anything checkable in a bullet.

Every `file:line` in the report is checked against the ledger: the file must be in it and the line must exist (`bad-citation`).

## 1. Execution trace

At least one chain of three or more real `file:line` hops joined by `->`, ending at the host step:

```
- [Observed] Generate button: app/generate.tsx:42 -> api/routes/generate.ts:18 -> services/render.ts:77 -> workers/render.ts:12 -> host: render service (UNVERIFIED, see runtime section)
```

Trace each entry point in `scan.json`. On each chain flag hardcoded-off flags, parameters dropped between hops and silent fallbacks.

## 2. Dead-wire sweep

One tagged line per item, starting with the item's name: every configured env var, every MCP tool schema, every hardcoded-off flag in the scan. `artifacts/dead-wire-checklist.md` lists them.

```
- [Observed] ANTHROPIC_API_KEY: configured in .env.example:1, read nowhere in product code.
- [Observed] studio_video_start at api/mcp-tools.ts:7 rejects backend fields: lane, initialAuthoring.
```

For a long list, write the rows to your own file under `artifacts/` and link it from the section; the gate reads linked files but not the scanner's own. Include one line on zero-cost user-AI MCP authoring: what a user's own AI could author through the tools at no model cost to the product, or that none was found.

## 3. Coupling map

Name every engine the scan marked duplicated, and give every file with a cross-package relative import its own tagged line starting with the file path. Say which system should own each duplicated job.

## 4. Runtime probe

One line per runtime dependency in the scan, starting with its name:

```
- ffmpeg: [Observed] VERIFIED-ON-HOST | host=<real host name> | evidence=artifacts/probes/ffmpeg.txt
- unshare: [Unverified] UNVERIFIED / BLOCKED | needs=SSH access to the production render host
```

`VERIFIED-ON-HOST` needs a real host (not local, mock, laptop or CI) and a non-empty evidence file inside the audit folder. `UNVERIFIED / BLOCKED` needs `needs=` naming the exact missing tool or access. When the product renders media, add a line for watching and listening to a real output end to end, or declare it blocked.

## 5. Recommendations and 6. Falsification

Label recommendations `R1`, `R2`, … Each one needs two lines in the falsification section:

```
- R1 Disproof attempt: [Observed] what you tried in order to show R1 is wrong, and what happened.
- R1 Would overturn: [Inference] the evidence that would make you withdraw R1.
```

## 7. Swarm batches

```
### Wave 1
#### Batch 1A: <root cause in a few words>
- [Inference] Root cause: ...
Allowed Files:
- path/to/file.ts
- path/to/folder/

#### Batch 1B: ...
Allowed Files:
- other/path.ts

### Wave 2 (depends on: Wave 1)
...

### Final end-to-end verification
- [Unverified] One pass through the real journey on the real host.
```

Batches inside one wave run in parallel, so their `Allowed Files` must not overlap: the same file, a folder and a file inside it, or a glob and a file it matches are all overlaps (`swarm-overlap`). The same file may appear in different waves. Waves are numbered in dependency order and may only depend on earlier waves. Exactly one final end-to-end verification pass closes the plan.

## What passing means

The gate checks structure, tags, citations, coverage, host-proof form and scope overlap. It cannot tell whether a trace is the right one or a recommendation is wise. Say so when you hand the report over, and keep what works, what is unverified and what is blocked apart.
