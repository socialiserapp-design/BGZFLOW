---
name: review-gemini
description: Use when the independent reviewer will be a Gemini-family model (Argon or Carbon). Gives the settings and packet wording for that family.
---

# Review by a Gemini-family model

Load `bg-review` first. This adds only what is specific to this family. Facts and sources: [card](../bg-model-cards/cards/gemini.md).

- **Pick:** Argon or Carbon. The vendor's own default has them plan and review while Hydrogen implements.
- **Thinking level:** medium, or high for a release candidate. Not the top level: it can overthink and run out of output.
- **Packet wording:** direct, not persuasive. One delimiter style throughout, tags or Markdown. Put the diff and context first and the request last. Set no temperature.
- **What the small evidence shows:** precise findings with few false alarms, but the same blind spots on every run. A second run finds the same things.
- **So:** on risky work pair it with a reviewer from another family. Do not rerun it to get more coverage.
- **Never** let it review work it built: as a builder it has been reported to leave placeholders and still report the task finished.
