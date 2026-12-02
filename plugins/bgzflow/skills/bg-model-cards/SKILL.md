---
name: bg-model-cards
description: Use just before handing a build or review job to another model, or when choosing which model gets a job. One short dated card per model family with its settings, how to word its order, its known failure modes and the fix for each.
---

# Model cards

A card is dated knowledge, not a rule. Models and names change: when a card is past its re-check date, or the model name is new, read the vendor's own guide and update the card. Which models are available today is in the team's status record, never here.

## How to use
1. Open only the card for the model you are about to use.
2. Write the order with its "Order wording" lines. Launch with its "Settings".
3. Choose the reviewer from a different family from the builder.
4. No card: use [unknown model](cards/_unknown.md), start with one small job, then add a card from the vendor's guide.

| Family | Card | Best use, by evidence |
|---|---|---|
| GPT (Astra, Sol) | [gpt](cards/gpt.md) | Astra: hard builds and release reviews. Sol: routine builds. |
| Claude Opus | [claude-opus](cards/claude-opus.md) | Building in a real repo; code review. |
| Claude Fable | [claude-fable](cards/claude-fable.md) | Planning and leading other models; the hardest calls. |
| Gemini 4 Neon | [neon](cards/neon.md) | Builds, debugging and refactors in a real repo; fast. |
| Gemini 4 Carbon | [carbon](cards/carbon.md) | Hardest plans and deep reasoning; review with proof. Slow. |
| Gemini (Argon, Hydrogen, Orchestrator) | [gemini](cards/gemini.md) | Argon plans and reviews; Hydrogen implements. Orchestrator is a pair, not one model. |
| Grok | [grok](cards/grok.md) | Not established; treat as unknown. |
| DeepSeek (Flash, Pro) | [deepseek](cards/deepseek.md) | Short, fenced builds under locked tests. |

## What holds for every model
- **Say what must be complete as checks, and what must not be added as a short fence.** "Done means" is a list of exact commands and observable results. The fence is the only-touch list plus a few non-goals. The two lists stop both failure types: stopping early and adding bloat. (Vendor guides for GPT and Claude; see the cards.)
- **Keep the order to what the job needs.** In a study of four coding agents, extra requirements in context files did not raise success and cost over 20% more; agents obeyed the extras and the task got harder. [study](https://arxiv.org/abs/2602.11988)
- **Give a way to stop.** An explicit "stop and report the blocker" option cuts test gaming. Locked tests stop test edits but not special-casing in the product code, so a script and a reviewer still check the result. [study](https://www.greaterwrong.com/posts/qJYMbrabcQqCZ7iqm/impossiblebench-measuring-reward-hacking-in-llm-coding-1)
- **Check with tools after the work, not with more prose before it.** Added and removed lines, new files, new packages, duplication, complexity, dead code, placeholder markers, empty catches, skipped or assertion-free tests.
- **Never accept a model's own "done".** Every family here has reports of declaring completion early. The judge script reruns the checks.

Why bloat matters: in measured samples AI-written changes carried about 1.7 times the issues of human ones, with more duplicated code and higher complexity. Sources and numbers: [evidence](references/evidence.md).

Card format: `match` (words that identify the family in a model or runner name), `tier` (`strong` or `small`), `checked` and `recheck` dates, then Use for, Settings, Order wording, Failure modes and fixes, As reviewer, Sources. A private overlay may add or replace cards; local measurements belong there, not in the shared package.
