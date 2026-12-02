# Unknown model

match:
tier: small
checked: 2026-11-18
recheck: 2026-12-18

Use this when no card matches the model you are about to use.

## Use for
- One small, fenced job first. Its result tells you what the model can take next.

## Settings
- The vendor's default effort. Change one setting at a time and only after a measured result.

## Order wording
- Treat it as a small model: one page, pasted code, exact check commands, at most 7 rules, a way to stop and report a blocker.

## Worker lines
- Change only the files in the only-touch list.
- Done is defined by the commands under "Done means". Run them before you hand back.
- If the order cannot be done as written, stop and say why. Do not work around a test.

## Failure modes and fixes
- Assume the common ones until shown otherwise: stopping early, placeholder code, edits outside the job, tests changed to pass. The judge covers all four: it reruns the checks, scans added lines and compares the changed files with the allowed list.

## As reviewer
- Not until it has a card with review evidence.

## Then
- Read the vendor's own prompting guide and write a card in the same format. Keep local measurements in the private overlay.
