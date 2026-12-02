---
name: bg-full-spectrum-audit
description: "10x Principal Engineer & Software Designer audit of a whole product, architecture, feature or change: deterministic Architecture X-Ray first (zero silent oversize exclusions, god files, build-time rewrites, shared DB writers, dead code), vertical-slice deep reading of actual unmodified code, root architectural diagnosis, clean target modular boxes, deletion test, and strangler-fig untangle plan."
---

# Full-spectrum audit (v2 — 10x Principal Engineer & Software Designer)

Deterministic Architecture X-Ray first, deep vertical-slice code reading second, 10x engineering and product judgment third.

`bgz` means `node <plugin-root>/tools/foundation/bgz.mjs`. Any provider or model can run it.

An audit is read-only on product code, customer data and live configuration. Writing the audit folder and report is fine. Repairs, paid runs and live changes need their own authority.

## Non-negotiables (why v1 failed and what v2 forbids)

1. **Zero silent exclusions on source code:** `bgz audit init` never drops owned source files as `oversize` (even a 44,000-line god file enters the ledger and is flagged as a critical god file).
2. **Never truncate code lines:** Readers inspect full unmodified functions. Never slice lines to 140–160 characters or accept 12-word boilerplate notes.
3. **Audit by vertical subsystem slice, not blind fragments:** `bgz audit init` builds `slices.json` (feature/app/god-file vertical slices) alongside `chunks.json`. Strong models read complete flows from UI button -> route -> service -> DB table -> deploy script -> live host.
4. **Diagnosis and clean target architecture FIRST:** Lead with the 3–5 root architectural diseases causing 80% of bugs, the clean target boxes (one job, one front door, one writer per table), what to **delete/simplify**, and the strangler-fig move order. Mechanical env/MCP/probe inventories belong in linked appendices, never burying the diagnosis.
5. **Anti-faking read proof:** Every verbatim code block annotated with `// path/to/file.ts:42` is mechanically verified against the real file on disk by `bgz audit validate`. Hallucinated quotes fail the gate.

## Pick the size

- **Full audit** (whole product, architecture or systemic bugs): run steps 1–5 below. For a single feature, `bgz audit init --target <feature folder>` runs the same engine on that folder.
- **Small change, repair or completion check:** no engine run. Trace the changed path to its real result, apply the [10x principal engineer lens](references/principal-engineer-lens.md), and present the 5-Line Architecture Card.

## 1. Start with three questions

Run `bgz audit init --target <repo> [--out <dir>]` and show the printed prompt as it is:

1. Target and depth: `full`, `feature`, `architecture` or `bugs`.
2. Live host: read-only probe, or an authorised real end-to-end run with a spend cap.
3. Worker split: which strong models read vertical slices and trace, and which different model family adversarially challenges the findings.

Run init again with the answers (`--depth`, `--feature`, `--scope`, `--host-mode`, `--spend-cap`, `--workers`). Carry the capability self-check (`local`, `route`, `blocked`) into the report.

## 2. Deterministic Scan & Architecture X-Ray

Run:
- `bgz audit scan --audit <dir>`
- `bgz audit xray --audit <dir>`

Read `artifacts/architecture-xray.md` FIRST before launching any reader. It gives you the deterministic structural map:
- **Critical god files** (`>= 2,000` lines) and **god files** (`>= 600` lines) with routes, DB tables written, and oversized functions (`>= 120` lines).
- **Build-time / deploy-time source rewrites** (release scripts mutating repo code on deploy so repo ≠ live).
- **Shared database table write conflicts** (multiple modules mutating the same table behind each other's back).
- **Duplicate HTTP routes & duplicate engines** (Chromium, FFmpeg, queues, renderers).
- **Dead / unimported source files**.

Page large scanner artifacts selectively: `bgz audit page --audit <dir> --file findings.jsonl --grep <class>`.

## 3. Deep Read: Vertical Slices + Full Coverage

Follow [the 10x principal engineer lens](references/principal-engineer-lens.md) and [the map-reduce protocol](references/map-reduce-protocol.md):

- **Core subsystems & god files** (`slices.json`, top god files, deploy scripts, billing/auth/core journeys): assign to **strong models** reading whole unmodified files/functions across the vertical slice (UI -> API -> service -> DB -> deploy -> host). Never delegate core architectural diagnosis to tiny models reading truncated lines.
- **Bulk peripheral coverage** (`chunks.json`): every ledger file still gets accounted for via `bgz audit log-chunk` with real, specific, code-grounded notes (>=36 characters, no boilerplate).
- `bgz audit coverage --audit <dir>` must print `COVERAGE COMPLETE`.

## 4. Reduce: 10x Synthesis, Adversarial Challenge & Host Proof

- `bgz audit triage --audit <dir>` folds logged findings into `triage.md` / `triage.json`.
- **Synthesise like a 10x Principal Engineer & Software Designer:**
  1. Name the **3–5 root architectural diseases** (god files, shared table writers, build-time rewrites, shallow pass-through wrappers, wrong abstractions, unasked rules).
  2. Design the **Target Modular Architecture** (deep modules with small interfaces, one authoritative writer per DB table, explicit deletion/simplification list).
  3. Trace every key user journey **button-to-host** (UI -> route -> service -> deploy -> live host) with real `file:line` chains and short verbatim code blocks (`// path/to/file.ts:line`).
  4. Apply [product challenge](references/product-challenge.md): would a flawless build of this design still miss the user's real goal or lag best-in-class peers?
- **Adversarial verification:** a fresh model from a different family challenges the leading findings directly against raw source files and `artifacts/`, never from the draft report.
- **Live host proof:** follow [live-host probes](references/live-host-probes.md). Never certify from local or mocked runs.

## 5. Report and Mechanical Gate

Write the report to [the report contract](references/report-contract.md), then run:
`bgz audit validate --audit <dir> --report <file>`

Fix every rejection until it passes. The gate mechanically enforces:
- `## Root Architectural Diagnosis` (accounting for every critical god file, build-time patch, and top shared-table write conflict)
- `## Target Modular Architecture` (including an explicit **what to delete/simplify** verdict)
- `## Button-to-host execution trace`, `## Dead-wire & unused-capability sweep`, `## Duplicate-engine & coupling map`, `## Real-host runtime capability probe`, `## Recommendations`, `## Falsification / Counter-Evidence`, `## Swarm-ready root-cause batches`
- 100% coverage, exact fingerprint, valid `file:line` citations, **verified verbatim code quotes** (no fabricated blocks), four evidence tags (`[Observed]`, `[Source-backed]`, `[Inference]`, `[Unverified]`), and non-overlapping parallel wave scopes.

Hand the founder the **1-page Diagnosis & Target Blueprint first** (root diseases, clean target boxes, move order, what to delete) and keep detailed inventories in linked appendices.

## Read only when needed

| Reference | When |
|---|---|
| [principal engineer lens](references/principal-engineer-lens.md) | judging architecture, deep modules, deletion test, and strangler moves |
| [map-reduce protocol](references/map-reduce-protocol.md) | running vertical-slice and chunk readers |
| [report contract](references/report-contract.md) | writing or repairing the validated report |
| [live-host probes](references/live-host-probes.md) | proving runtime dependencies and real output |
| [product challenge](references/product-challenge.md) | product, UX, commercial, and better-way judgment |
| [coverage families](references/coverage.md) | checking security, data, concurrency, reliability, AI, and accessibility |
