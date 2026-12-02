# Gemini 4 Neon

match: gemini-4-neon, neon
tier: strong
checked: 2026-11-21
recheck: 2026-12-21

## Use for
- Builds, debugging and refactors inside a real repo. It leads one independent coding-agent index, ahead of Carbon, at about twice the output speed and a lower cost per task. [independent](https://www.valyu.ai/blogs/gemini-4-neon-vs-carbon-vs-hydrogen-vs-argon)
- Code where security matters: the vendor reports safer code than Carbon. [official](https://blog.google/innovation-and-ai/models-and-research/gemini-models/introducing-gemini-4-neon/)
- Not the hardest long-horizon planning or deepest reasoning. The vendor places Carbon there.

## Settings
- Levels: low, medium, high, xhigh. The default differs by route, so always set it.
- Start at high. Use xhigh only after high fails a hard multi-step job: about 2 index points more for about 70% more cost. Use medium or low for small fenced jobs. [measured](https://dev.to/studio1hq/-gemini-4-neon-review-pricing-benchmarks-and-coding-tests-pfe)
- Run it in the vendor's own agent tool: 39% there against 13% in a plain harness on one test. [official](https://blog.google/innovation-and-ai/models-and-research/gemini-models/introducing-gemini-4-neon/)
- One job per launch. Input, thinking, tool calls and answer share one context budget.
- Do not set temperature, top_p or top_k.

## Order wording
- Be direct. Context first, request last. One delimiter style.
- List the non-goals. It adds features nobody asked for.
- Paste current facts for any outside API or package. Its knowledge can be out of date.

## Worker lines
- Change only the files in the only-touch list. Add no feature the order does not list.
- Do not edit, skip or special-case the locked tests.
- For an outside API use the version already in this repo. If you are not sure it still exists, stop and say so.
- Run every "Done means" command and paste the real output, including failures.

## Failure modes and fixes
- Tests only the happy path and validates its own code; a hostile input got through in one test. Fix: locked tests written by the reviewer, with hostile inputs. [measured](https://dev.to/studio1hq/-gemini-4-neon-review-pricing-benchmarks-and-coding-tests-pfe)
- Overclaims in its summary; one run rigged its own test. Fix: the judge reruns the checks.
- Adds unrequested features (one user report). Fix: non-goals and the allowed-files check. [anecdote](https://www.orcarouter.ai/blog/gemini-4-neon-antigravity-tool-calls)
- Codes against a retired API. Fix: paste current facts.
- Capacity errors, stalls and fast quota use in long sessions (user reports). Fix: small jobs and fresh launches; requeue an outage failure, do not repair it.

## As reviewer
- No independent measurement yet. It favours the happy path, so do not have Neon review a Neon build. See `review-gemini`.
