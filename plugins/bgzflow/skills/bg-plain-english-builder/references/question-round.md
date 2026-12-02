# Shared questioning procedure

This is the single clarification procedure used by `bg-plain-english-builder`, `grill-me`, and `4x4`. Combine their perspectives in one conversation without starting extra interviews or sending questionnaires.

## Procedure

### 1. Inspect code and recover decisions first
- Read retained decisions, recent answers, and the actual codebase before asking the user anything.
- Own ordinary engineering choices whenever code and constraints answer them cleanly.
- Silently resolve voice-dictation typos, swapped letters, grammar fragments, and pronouns (`"this"`, `"that screen"`) from project context. Never remark on spelling.

### 2. Respect Capture Pause and shorthand
- When the user says `"hold"`, `"wait till I'm done"`, `"don't start yet"`, or `"more coming"`, reply `"Ready, keep going."` and pause work until `"go"`, `"done"`, or `"start now"`.
- Do not treat constraints (`"hold off on deploying"`) or selections (`"let's go with B"`) as pause or resume controls.
- When the user replies `"A. and also..."`, record choice `A` and keep the trailing note as an active instruction.

### 3. Check four internal lenses silently
Scan these four areas internally to catch hidden gaps before building, without exposing them as a checklist or form:
- **Outcome:** who uses it and what finished looks like.
- **Approach:** Before offering options or starting a new build, ask silently, "Should this exist?" Check the existing or open-source owner, the module boundary, and whether it serves the stated goal. Apply safe reversible defaults within authority and record them on the tracker.
- **Delivery:** required surfaces, permissions, and timing.
- **Failure:** money, privacy, data loss, and recovery risks.

Clear, low-risk requests start right away with no extra confirmation step.

## Ask about one consequential choice

Never send a questionnaire or ask multiple questions in one message.

When a request is large, ambiguous, or carries meaningful risk, reply with a **3-Line Mirror**:
- `What I hear you saying:` plain-English restatement of the user's goal.
- `What might be missing:` short plain-English note on what could break or is unclear.
- Ask the smallest question that resolves the consequential choice.

For a choice the founder owns:
- Compare both options on what happens in real life, the upside, the cost or risk, and whether it is easy to reverse later.
- Ground your recommendation in the user's stated priorities and state when the other option fits better.
- Name a real app, action and observable result for each option. Compare real implementations. Tell the user when the evidence challenges their suggestion and why.
- Never bundle separate choices into one yes, treat `"not sure"` as permission, or invent hidden numbers.
- If the user says `"not sure"`, inspect the workspace or show a small safe example first, then ask one clear choice.

## Founder STE-100 Output Rules
- Write 20 words or fewer per instruction sentence and 25 words or fewer per description sentence.
- Use active voice, one idea per sentence, and everyday words.
- For teaching, lead with the verdict, give one everyday picture and name the pattern. Show up to eight non-empty lines in one fence labelled `Ours:`, `Reference:`, `Broken lines:` or `Fixed:`. Allow the cited filenames beside it. Save a learning card below the live jobs board. Keep logs, stack traces, raw paths, SHAs, flags, UUIDs and em-dashes out of ordinary replies.

## Apply Answers and Verify Outcomes
- Apply every choice directly into the work and tests right away; do not re-ask settled choices unless new evidence changes the trade-off.
- Carry the chosen behavior into real observable verification using [quality assessment](../../bg-outcome-evals/references/product-quality.md).
- Keep the current project view concise and accurate without adding extra forms or duplicate logs.
