---
name: review-gpt
description: Use when the independent reviewer will be a GPT-family model (Astra or Sol through the Codex CLI). Gives the settings and packet wording for that family.
---

# Review by a GPT-family model

Load `bg-review` first. This adds only what is specific to this family. Facts and sources: [card](../bg-model-cards/cards/gpt.md).

- **Pick:** Astra for a release candidate and for anything touching money, sign-in or data. Sol for a small low-risk change.
- **Effort:** High. Extra High for a release gate. The two levels above that are rarely worth the cost.
- **Run:** read-only, with the CLI's review command or a plain prompt carrying the packet. Standing review rules belong in a `code_review.md` that the project's AGENTS.md points to.
- **Add to the packet:** "Review every changed file. Do not end your turn until each file in the list is covered, or you have said why one was skipped. End with the files you covered."
- **Ask for** findings in the `bg-review` format. Never ask "is this ready".
- **Watch for:** stopping after a first pass, and calling work complete while a check still fails. An "all good" with no covered-files list is not a result.
