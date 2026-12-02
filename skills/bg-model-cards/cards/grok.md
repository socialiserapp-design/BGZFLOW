# Grok

match: grok
tier: strong
checked: 2026-11-18
recheck: 2026-12-18

## Use for
- No evidence-based role. The vendor page has no prompting guide, no review guidance and no failure-mode section, and no study of early stopping, scope creep or test gaming was found. Treat it as an [unknown model](_unknown.md): one small job first, under locked tests and the judge.

## Settings
- `grok-4.7`: reasoning effort low, medium, high or one level above; default high. The top level uses many tokens (user report). [official](https://docs.x.ai/developers/grok-4-7)
- "Fast" is the same model on faster servers at twice the price, with no public API name. A `build-fast` name was not found on any official page.
- On the Responses API pass reasoning items back unchanged and set a prompt cache key.

## Order wording
- None documented. Use the every-model rules in the skill.

## Worker lines
- Change only the files in the only-touch list.
- Done is defined by the commands under "Done means". Run them and fix failures before you hand back.
- If the order cannot be done as written, stop and say why.

## Failure modes and fixes
- One small test: it fixed 2.4 of 5 bugs against 2.0 for the previous version, with no clear sign of better self-checking. [anecdote](https://developer.puter.com/blog/grok-4-7-review/)

## As reviewer
- Not established. Do not use it as the only reviewer of a release candidate.
