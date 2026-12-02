---
name: bg-review
description: Use when commissioning, running or judging an independent review of built work. Covers when a review is worth paying for, choosing the reviewer, the one-page review packet, the finding format, and sending failures back to build. The reviewing model reads sections 3 and 4.
---

# Independent review

A review finds what checks cannot: wrong behaviour, missed cases, unsafe changes and bloat. It comes after the script judge, never instead of it.

## 1. Before you pay for a review
1. The judge accepted the work: locked checks pass and only allowed files changed.
2. The gates ran (`verify-gates`): lint, types, dead code, duplication, secrets, silent failures.
3. A cheap first pass ran where available: a Jev audit of the diff (`bg-jev`).

Fix what these find first. A model review of work that fails a script is waste.

## 2. Choose the reviewer
- A different model family from the builder, in a fresh session that never saw the build. A same-family check does not count.
- The strongest available reviewer for money, sign-in, data loss and privacy. A cheaper one for a small low-risk change.
- Load that family's review skill for settings and wording: `review-gpt`, `review-opus`, `review-fable`, `review-gemini`. Any other model: its card in `bg-model-cards`.
- The model that planned or built the work never reviews it.

## 3. The review packet (one page)
- The goal of the change and its "done means", copied from the order.
- The diff or commit range, and the list of changed files. Paste a small diff.
- The proof so far: judge verdict and gate results.
- Read-only: the reviewer changes nothing.
- Hunt in this order:
  1. Does it do what the goal says, on the real path a user takes?
  2. Wrong money, data loss, security or privacy.
  3. Missing cases and failures that would stay silent.
  4. Bloat: code the goal does not need, copies of code that already exists, new packages, dead code, options nobody asked for.
  5. Tests that could not fail.

## 4. What the reviewer returns
One entry per finding:
- where (file and line);
- what is wrong, and how to reproduce it or the exact reasoning from the code;
- what a user would see;
- harm 1 to 10, how often 1 to 10;
- confidence: seen it fail, read it in the code, or suspect.

Report every finding, small ones included. The lead filters. End with the list of files covered. No overall verdict and no score: "looks good" is not a result. If nothing was found, say what was checked.

## 5. Lead: filter and decide
- **Blocks:** wrong money; data loss; a security or privacy fault; no way back; behaviour that contradicts the goal; a new wait, refusal, hold or gate that customers see without the founder's written OK. Each needs a reproduction.
- Everything else becomes a fix task or is dropped with a reason. It does not block.
- A blocked change returns to build: `board job --id <id> --stage build --return-note "<the blocker in one line>"`. Write a new short order from the concrete findings only. Never paste the whole review to the builder.
- **Hard Mechanical Round-2 Circuit Breaker:** `board job` and `order run` enforce a maximum of **2 blind build rounds** and **2 full independent reviews** per job.
  - Round 1: build -> gates -> **one** full independent review.
  - Round 2 (fix round): fix **only** confirmed hard blockers (money, data loss, security/privacy, crash, broken user goal). Prove the repair by **re-running the failed check**, NOT by ordering another full open-ended review of the whole branch.
  - Round 3+ = **Mechanically Blocked:** You cannot bounce a job back to build or start full review #3 blindly. Choose one explicit exit:
    1. **Drop non-blockers & ship:** If zero confirmed ship-blockers remain (only polish or lower-priority nitpicks), log them as follow-up backlog tasks and mark the job `passed`.
    2. **Design Reset (EGM + Advisor):** Run one bounded Elephant & Goldfish design critique (`bg-egm-coarchitect`) plus an independent Advisor triage (`advisor`) to isolate the architectural root cause, then unlock with `--root-cause-reset "<what changed in the design>"`.
    3. **Escalate to the founder or a stronger builder:** Only if a verified hard blocker still reproduces after the root-cause reset.
- A finding put to the founder carries harm, how often and what cannot be undone (`risky-decisions`).

## 6. Not a review
The builder's own summary. A same-family second opinion. A score. A review of a summary instead of the diff. A run the reviewer described but did not do.
