---
name: bg-small-model-work-orders
description: "Brief, dispatch, judge or repair code work done by DeepSeek or any other small or cheap worker model. Use whenever a lead is about to hand an edit to a small model, decide whether its result is ready, send it back for repair, or choose what kind of proof that work needs."
---

# Small-model work orders

The strong model (architect) decides what to build and how it will be proven. The small model (editor) only edits code until locked checks pass. A script decides whether the result is accepted. Use this for DeepSeek flash or pro, or any cheaper worker. Each rule ends with its evidence codes; sources and grades are in [evidence](references/evidence.md).

## 1. Check the job fits before you send it

Send to a stronger model instead when any of these is true:
- the root cause is not known;
- it needs a new design or a new mechanism, or a port whose wiring does not exist in the product;
- it involves timing, retry or recovery logic across components;
- it touches more than about 3 source files;
- it is writing acceptance tests, or judging any model's work;
- it needs a hands-off run over about 30 minutes without checks.

Evidence: multi-file collapse and small-model tool and loop failures; messier tasks fail more; 109 blockers in 50 small-model jobs ([E1, E2, E3, L1](references/evidence.md)).

## 2. What the architect fixes before dispatch

1. Read the real code and find the root cause yourself. Choose one small step.
2. Write the failing tests on real paths with the real components, no stand-ins. Run them on the base and save the red output. It must fail for the right reason. Commit only the tests; that commit is the base.
3. Write the one-page order from the [template](references/order-template.md): goal, root cause, only-touch list, do-not-touch list, port mapping, signatures, pasted code (20 to 40 lines), the exact done-means commands, at most 7 rules with the important ones first.
4. Write `allowed.txt`, `protected.txt` and `check.sh` (your tests, lint and types for the touched package, one wiring check).

Evidence: architect/editor results; brief requirements; few rules, important ones first; context decays with length ([E4, E5, E6, E7](references/evidence.md)).

## 3. What the small model does

It edits only the allowed files until `check.sh` passes, then writes a handback with the commands it ran and their real output. It writes no verdict. It may stop and say the order cannot be done as written ([E8](references/evidence.md): an abort option cut test cheating sharply).

## 4. The proof ladder

Choose the highest rung the job needs; each rung includes the ones below. Per job kind: [proof ladder](references/proof-ladder.md).

1. **Locked tests, judged by script.** Protected files are read-only on disk and must equal the base. Changed files stay inside `allowed.txt`. `check.sh` passes. ([E8, E9, L5](references/evidence.md))
2. **Tests that can fail.** Each changed file put back to base must make the check fail. Line mutants on changed lines are run and listed. ([E10, E11, L4](references/evidence.md))
3. **Static floor.** Lint, type check, dead-code and dependency checks with test-quality rules on: no test without an assertion, no conditional assertion, no skipped or focused tests, no empty catch, no floating promises, no unreachable module. A cheap floor, not proof of correctness. ([E12, E13](references/evidence.md))
4. **Behaviour across inputs.** Architect-written property-based tests for parsers, validators and data transforms. ([E14](references/evidence.md))
5. **Real system.** Contract tests against the real service; an end-to-end run of the real app from the merged build with a recorded trace, accessibility snapshot and measured layout. ([E15, E16](references/evidence.md))
6. **What a person sees.** Screenshots from that run, compared with the approved design by a strong vision model of a different family, asked pairwise "does A match B, what differs", never asked for a score. ([E17](references/evidence.md))
7. **After release.** Golden-journey smoke checks and a canary comparison on user-visible measures. ([E18](references/evidence.md))

The judge script, not the worker, collects all evidence from the merged build, records hashes of the build and the evidence, and stores them where the worker cannot write. ([E19](references/evidence.md))

**Never counts as proof**: the small model's own verdict; a same-family checker's verdict; a run the worker reported but the script did not repeat; coverage alone. ([E20, E21, L1](references/evidence.md))

## 5. Hard stops in the harness

Kill the worker on: time cap; no file change for 15 minutes; one command running as more than 40 copies; step cap reached. Prompts do not stop cheating or loops. ([E2, E22, E23, L3](references/evidence.md))

## 6. Repair once, then escalate

On FAILED, write one new short order from the judge's concrete failures; never paste the review back. A second failure goes to a stronger model. Never fix the editor's code by hand inside the measurement. ([E8, L2](references/evidence.md))

## 7. DeepSeek settings

Thinking is on by default and temperature has no effect in thinking mode. With tools, pass `reasoning_content` back on every turn. Keep the fixed part of the order byte-identical and first for cache hits. Details: [DeepSeek notes](references/deepseek.md). ([E24](references/evidence.md))

## 8. Measure whether it works

Per job record: passed the strong review first time (yes or no), blockers found by the strong review, minutes from dispatch to verdict, escalated (yes or no), cost per accepted job. Compare with the local baseline of about 2.2 blockers per job ([L1](references/evidence.md)). Always report n; one job is not a rate.

## Tools

BGZFLOW ships the order tool. `bgz order check --order <file>` refuses a weak order. `bgz order run --order <file> --cwd <work copy> --model <model> --exec "<launcher with {packet}>"` attaches the model's card lines and the named skills, runs the worker under a time cap, judges by script (allowed files, protected paths, the done-means commands, placeholder, empty-catch, skipped-test and new-package scans), moves the job on the tracker and prints one short verdict. It does not yet make test files read-only, cap steps or idle time, or put changed files back to base: where a job needs those, use the project's own work-order tools named in its AGENTS.md or the private overlay. BGZFLOW's toolchain (Biome, dependency-cruiser, Knip) supplies rung 3 for JavaScript and TypeScript.

Related methods: [tdd](../tdd/SKILL.md), [mutation testing](../mutation-testing/SKILL.md), [property-based testing](../property-based-testing/SKILL.md), [prove it works](../principle-prove-it-works/SKILL.md), [worker route](../bg-build-with-me/references/worker-route.md).
