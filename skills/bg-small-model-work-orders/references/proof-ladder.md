# Proof ladder by job kind

Rungs 1 to 3 apply to every small-model job. Add the rungs the job kind needs. The judge script collects all evidence from the merged build and writes a manifest (build hash, evidence file hashes, commands, exit codes, time) into a folder the worker cannot write.

| Job kind | Minimum proof | Why |
|---|---|---|
| Pure logic in one module | Rungs 1–3: locked tests, file revert to base fails the check, line mutants listed, lint and types | Mutants track real faults far better than coverage; file revert finds tests that never touch the real code |
| Parser, validator, data transform | Add rung 4: architect-written property-based tests | Property tests find far more mutations than example tests |
| Port of a named open-source file | Rungs 1–3 plus a function-by-function mapping in the handback, checked by the judge for every mapped function name | The target is fixed; the risk is a silently skipped function |
| Code that calls a real service or another component | Add rung 5: contract test against the real service or the real producer, run by the judge | Mocks prove only the mock; a contract shows the two sides agree |
| Anything wired to a screen or entry point | Add rung 5: end-to-end run of the real app from the merged build with a Playwright trace, accessibility snapshot and measured element boxes asserted by script | Agents passed unit tests while end-to-end behaviour failed until given browser tests |
| Anything a person sees | Add rung 6: screenshots from that run compared pairwise with the approved design by a strong vision model of a different family; pixel baselines only on the same machine and browser | Vision judges are reliable at pairs, not scores |
| Released change | Add rung 7: golden-journey smoke checks on the live build and a canary comparison on errors and latency | Partial, time-limited release with canary-versus-control comparison catches what tests did not |

## Static floor (rung 3) settings

JavaScript and TypeScript: `jest/expect-expect` (or the Vitest equivalent) with the project's assertion names, `jest/no-conditional-expect`, `jest/no-disabled-tests`, Biome `noFocusedTests`, ESLint `no-empty` without `allowEmptyCatch`, typescript-eslint `no-floating-promises` and `no-misused-promises` (type-aware), Knip for unused files and exports, dependency-cruiser `circular`, `orphan` and `reachable: false` rules, `tsc --noEmit`. Python: ruff S110 (try-except-pass), BLE001 (blind except), the flake8-pytest-style rules, and a type checker where the project has one. Add a short custom rule for any repeated project fault, for example "a test must import the unit under test from its real path".

What the floor cannot prove: correct behaviour, that a mechanism exists in the product, timing, or that the visible half works.

## Not proof

The worker's verdict or summary; a same-family checker; a run the worker reports but the judge did not repeat; coverage alone; a screenshot score from any model.
