---
name: deslop
description: Remove AI-generated code slop, unrequested bloat, and architectural shortcuts from changed code
---

# Remove AI code slop and unrequested bloat

Check the diff against the base branch and strip AI-generated bloat, over-engineering, and sloppy shortcuts before accepting work.

## Focus Areas
- **Unrequested additions:** Features, fallback modes, config flags, docs, or unrelated "bonus" refactors not explicitly asked for in the goal or excluded by `## Non-goals`.
- **Parallel abstractions ("two ways to do one task"):** New wrappers, duplicate helpers, or shallow pass-through functions beside existing working code. Reuse existing helpers or delete the obsolete path cleanly.
- **Architectural & coupling shortcuts:** Reaching across module boundaries into `internal/` files, split state copies, or leaking external API/DB shapes straight into UI code.
- **Silent or opaque failures:** Empty `catch` blocks, abnormal defensive `try/catch` swallowing errors on trusted paths, or bare generic errors (`throw new Error('failed')`) that hide the root cause and failing step.
- **Missing resilience on external I/O:** New `fetch` or external SDK calls lacking timeouts/abort signals or safe error handling.
- **Type escapes & decorative tests:** Casts to `any` bypassing real contracts, mirror tests that only assert broken mocks, skipped tests (`.skip`/`.only`), or unnecessary comments that merely restate the next line.
- **Size & nesting bloat:** Deeply nested blocks that belong in small single-purpose helpers with early returns, or functions exceeding cognitive complexity limits (`> 15`).

## Guardrails
- Keep intended behavior unchanged unless fixing an explicit bug.
- Never bundle a bug fix with an unrelated architectural cleanup or new feature.
- Prefer surgical, minimal diffs over broad rewrites and delete unused code instead of commenting it out.
- Keep the final summary concise (1-3 sentences).
