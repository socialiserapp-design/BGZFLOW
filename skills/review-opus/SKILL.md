---
name: review-opus
description: Use when the independent reviewer will be a Claude Opus model. Gives the settings and packet wording for that family.
---

# Review by Claude Opus

Load `bg-review` first. This adds only what is specific to this family. Facts and sources: [card](../bg-model-cards/cards/claude-opus.md).

- **Pick:** a strong general reviewer. Vendor testers report more bugs caught and fewer false alarms than earlier versions.
- **Effort:** the default (medium) is enough for most reviews. Go higher only for a measured gain.
- **Add to the packet:** "Report every finding you see, including low-severity and uncertain ones, and mark your confidence. I filter in a second pass."
- **Never write** "only high severity" or "be conservative": it follows that literally and under-reports.
- **Never add** "double-check your work": it causes over-verification and cost.
- **Wrap** the diff and the order in tags so their content is read as material, not instructions.
- **Two-pass option:** a fast first pass keeps its accuracy. Use it to cover the whole diff, then a second pass on the risky files only.
