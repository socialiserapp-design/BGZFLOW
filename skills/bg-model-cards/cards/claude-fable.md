# Claude Fable

match: fable
tier: strong
checked: 2026-11-18
recheck: 2026-12-18

Source for this card: [official prompting guide](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-2.md).

## Use for
- Planning and leading other models, and the hardest judgment calls. It is the costly option: not for bulk building.

## Settings
- Default effort is high and most of the gain is there. Use the level above only for a measured gain.
- It stops early more often at low and medium effort.

## Order wording
- A "finishing work" paragraph (do not stop while asked-for work is owed; work through ordinary obstacles; stop only for a real blocker) roughly halves unfinished sessions and adds about 30% output.
- Left alone it adds to existing structure and duplicates code. For a refactor job only, an "act as the owner and long-term maintainer" line made it consolidate in about 75% of runs, but raised output 70 to 80% and brought unrequested tests and docs. Do not use that line for ordinary jobs.
- It reads "never" as absolute. Write "ask approval before deleting files" and name the steps that need no approval.
- Hard style limits make its prose choppy. Ask for short plain updates instead of a word cap.

## Worker lines
- Do not stop while work the order asks for is still owed. Work through ordinary obstacles. Stop only for a real blocker and say what it is.
- Change only what the order names. Reuse what exists instead of adding beside it.
- In the handback list every file you changed.

## Failure modes and fixes
- Its summaries can leave out small changes. Read the diff, not the summary.
- Told that an earlier answer "is done", it is less likely to flag its own earlier mistakes. Give it the artefacts, not a claim about them.
- Endings that list what remains and then stop still happen. The judge and a task checklist catch them.

## As reviewer
- No review guidance exists for this model. The Opus advice (ask for every finding, filter after) may carry over; that is unconfirmed. See `review-fable`.
