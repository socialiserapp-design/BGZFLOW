# GPT family (Astra, Sol) through the Codex CLI

match: gpt, astra, sol, codex
tier: strong
checked: 2026-11-18
recheck: 2026-12-18

## Use for
- Astra (`gpt-6.2-astra`): the hardest end-to-end builds, and reviews of release candidates.
- Sol (`gpt-6.2-sol`): everyday builds; cheaper. `gpt-6-astra` is an older name. [official](https://learn.chatgpt.com/docs/models)

## Settings
- Effort: Low for a scoped job, Medium or High for a complex change, Extra High for long agentic work. Max and Ultra are rarely needed; Ultra splits work across subagents. [official](https://learn.chatgpt.com/docs/learn/best-practices.md)
- Put the project's exact build and test commands in its AGENTS.md.

## Order wording
- Shape: Goal, Context, Constraints, Done when. [official](https://learn.chatgpt.com/docs/learn/best-practices.md)
- Define completion up front as things to run and inspect. Astra "can be more tentative" and may hand back after a first implementation. [official](https://developers.openai.com/blog/rethinking-skills-and-prompts-for-gpt-6-astra)
- Add: "Do not end your turn while an authorised next step remains. Stop only for a scope change, a blocker, a decision that belongs to the user, or an irreversible action. Under uncertainty choose a reasonable assumption and record it." [official](https://developers.openai.com/api/docs/guides/prompt-guidance)
- Soften "ask first" wording: name what needs approval and say everything else proceeds. It may stop work it could safely continue.
- No rigid step-by-step recipe. Name the checks that define done instead of "run all tests".
- Its own coding rules: reuse existing code; add no tests or helpers unless needed.

## Worker lines
- Do not end your turn while an authorised next step remains. Stop only for a scope change, a blocker, a decision that belongs to the user, or an irreversible action.
- Under uncertainty choose a reasonable assumption, record it in the handback and continue.
- Done is defined by the commands under "Done means". Run them and fix failures before you hand back.
- Reuse existing code. Add no tests, helpers or options the order does not ask for.

## Failure modes and fixes
- Stops early or calls partial work done (user reports: Codex issues [42937](https://github.com/openai/codex/issues/42937), [41176](https://github.com/openai/codex/issues/41176), [41882](https://github.com/openai/codex/issues/41882)). Fix: the completion line above, a done-means checklist, and the judge rerunning every check.
- A broad "fix everything" order at high effort produces a very large diff. Fix: one job per order with an only-touch list.

## As reviewer
- Use the CLI's review command with a `code_review.md` that AGENTS.md points to. No model is officially recommended for review; evidence for the review role is thin. [official](https://learn.chatgpt.com/docs/learn/best-practices.md)
- Require a list of the files it covered. See `review-gpt`.

## Not verified
No GPT-6.2-specific prompting guide and no vendor acknowledgement of "lazy" behaviour were found; the stopping advice comes from the Astra blog and the general prompt guide.
