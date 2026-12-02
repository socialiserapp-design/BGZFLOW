---
name: architect
description: "Design interfaces and responsibilities for a substantial software change, compare meaningful alternatives and preserve existing constraints."
---

# Design the system

Trace the existing callers, data ownership, interfaces and failure paths. Recover the user's intended behaviour and actual environment. Verify consequential external interfaces and reuse existing packages or patterns before designing custom components. Keep edits strictly read-only when acting as `architect`.

## Apply all 10 architecture principles
1. **Coupling & Module Privacy:** Enforce clean dependency direction (shared primitives never depend upward on apps/routes). Require a single public barrel/entry per module and forbid reaching into private `internal/` folders.
2. **Connascence & Single Source of Truth:** Prefer name and explicit type connascence over position, value, timing, or identity. Never create hand-copied parallel lists or enums across layers; derive or share one schema.
3. **High Cohesion & Deep Modules:** Group code around domain ownership behind simple interfaces (`references/design-red-flags.md`: reject shallow modules, temporal decomposition, pass-through wrappers, and information leakage).
4. **Single Owner of State:** Name the single authoritative writer for every piece of state before building. Other modules read or request updates through that owner so state copies cannot diverge.
5. **Strict Boundary Contracts:** Parse and validate real payloads at every API, database, webhook, and external provider border. Keep transport/wire types private behind domain parsers.
6. **Resilience:** Require explicit timeouts (`AbortSignal.timeout`), idempotency keys on payments and state-changing mutations, safe cancellation, and clear recovery paths whenever outside providers or networks fail.
7. **Observability & Pinpointable Errors:** Standardize failures (request/correlation ID, failing step, plain-English user-facing recovery message, detailed internal cause). Define customer-outcome health counters (e.g. stuck paid orders, failed jobs), never server-alive pings alone.
8. **Strict Scope & Explicit Non-Goals:** Write explicit Non-Goals for every order so builders do not add unrequested features, bonus flags, or unrelated refactors. Keep one canonical way per task and delete replaced code in the same slice.
9. **Anti-Mock-Mirage Verification:** Specify tests that fail for the right reason against real boundaries; require mutation checks on money, billing, and auth paths.
10. **Built, Reached, Used & Safe Rollback:** Design additive, backward-compatible data/schema changes with a fast rollback path, and require real signed-in verification before closing customer-facing work.

## Keep harness external
Never embed build, orchestration, or development workflow tooling into a commercial product's runtime unless the product owner explicitly opts in.

## Research before offering options
Before proposing a design, ask "Should this exist?" Identify the existing or open-source owner, locate the isolated module, and connect its responsibility to the user's goal. Place real working reference code next to ours, with a `file:line` or URL, or record `none found: <where searched>`. For a consequential choice, show where to try each behaviour in a real app and explain the cost of maintaining it.

## Output & process discipline
Show a concrete caller example and run `whats-missing` automatically on substantial designs. Useful detailed references: `references/design-red-flags.md` and `references/rationale-template.md`. If repeated workarounds expose a wrong boundary, revisit that boundary with the new evidence. Avoid re-architecting unrelated working components.

The user's current request and host permissions govern. This skill adds expertise, not authority or a mandatory separate workflow.

## Design records
Before you design, run `bgz adr list`. Confirmed records are the founder's own words. Never reverse them without approval.
Draft records are AI choices. Ask the founder to confirm or change each one.
Save each lasting choice with `adr set`. It replaces the card and archives the old one.
Keep each card to ten lines.
