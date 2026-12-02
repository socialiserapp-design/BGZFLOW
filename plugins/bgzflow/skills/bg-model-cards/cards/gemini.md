# Gemini (Argon, Hydrogen, Orchestrator)

match: gemini, argon, hydrogen, antigravity, orchestrator
tier: strong
checked: 2026-11-21
recheck: 2026-12-21

## Use for
- Neon and Carbon have their own cards: [neon](neon.md), [carbon](carbon.md).
- Argon: planning and review. Hydrogen: fast routine implementation.
- "Orchestrator" is two models in one conversation, not one model. A planner (Neon, Carbon or Argon) plans and reviews; Hydrogen makes the edits. The thinking-level setting does not apply to it. To get Neon or Carbon alone, launch that model by name. [official](https://antigravity.google/docs/models)

## Settings
- Thinking cannot be turned off. Levels are low, medium and high, plus one more on Hydrogen. Default is medium on Argon.
- Pick the lowest level that meets the quality bar. The top level can overthink a simple prompt and run out of output. [official](https://aistudio.google.com/docs/thinking?generate-content=true)
- Do not set temperature, top_p or top_k.

## Order wording
- Be direct, not persuasive. Use one delimiter style throughout, tags or Markdown, never both. Put context first and the request last. [official](https://aistudio.google.com/docs/prompting-strategies)

## Worker lines
- Change only the files in the only-touch list.
- Leave no placeholder: every function you add is complete. If you cannot complete one, stop and say so.
- Done is defined by the commands under "Done means". Run them before you hand back.

## Failure modes and fixes
- Leaves placeholder code and reports the task finished (user report). Fix: placeholder scan on added lines and the judge rerunning checks. [anecdote](https://discuss.ai.google.dev/t/antigravity-gemini-4-argon-high-reproducible-incomplete-code-over-two-weeks-without-a-fix-subscription-still-renewing/200706)
- Makes unrequested edits that break other parts (user report). Fix: only-touch list and the allowed-files check. [anecdote](https://www.xda-developers.com/gemini-4-argon-antigravity-claude-code-same-project/)

## As reviewer
- One small sample: as an adversarial reviewer on 4 changes it made 3 valid findings and no false alarms, but missed the same defects on every run. Precise, with repeatable blind spots. See `review-gemini`. [anecdote](https://github.com/tkakkie/ribbitto/issues/1041)
