---
name: review-fable
description: Use when the independent reviewer will be a Claude Fable model. Gives the settings and packet wording for that family, and when its cost is justified.
---

# Review by Claude Fable

Load `bg-review` first. This adds only what is specific to this family. Facts and sources: [card](../bg-model-cards/cards/claude-fable.md).

- **Pick:** the costly option. Use it for the riskiest release candidates and to settle two reviews that disagree. Not for routine changes.
- **Never** when the same model planned or led the work: that is not independent. Use another family.
- **Effort:** high.
- **Add to the packet:** "Report every finding, small ones included, with file and line. End with the files you covered." Its summaries can leave out small changes, so every finding needs a place in the code.
- **Give artefacts, not claims.** Do not write "the builder says this is done" or "treat this as finished": it then flags fewer faults.
- **Wording:** it reads "never" as absolute. Say exactly what is out of bounds (for example "change no files") and nothing broader.
- **Known gap:** the vendor has no review guidance for this model. The Opus advice (ask for everything, filter after) is used here and is unconfirmed for it.
