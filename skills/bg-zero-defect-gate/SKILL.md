---
name: bg-zero-defect-gate
description: "Compatibility entry for the former zero-defect review: use the full-spectrum audit and existing release verification without introducing another gate."
---

# Existing review and verification

This historical name does not promise zero defects or impose additional release conditions.

For whole-product, feature or change diagnosis, use [full-spectrum audit](../bg-full-spectrum-audit/SKILL.md), preserving the requested scope and authority. For an authorised completion or release check, use [the existing release checker](../bg-check-it-before-release/SKILL.md) with the relevant audit evidence.

A full audit runs through `bgz audit` (coverage ledger, deterministic scan, learning logs, report gate). That gate checks an audit report's form and evidence pointers; it is not a release condition.

Reuse the project's meaningful behavioural tests. Do not create a mandatory release gate, impose one product's design conventions, require a fixed reviewer count, or repeat the release review merely because this entry was invoked. Follow current user decisions and report missing evidence honestly.
