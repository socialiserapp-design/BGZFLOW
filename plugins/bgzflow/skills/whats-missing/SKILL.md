---
name: whats-missing
description: "Find hidden architecture, resilience, observability, scope, and commercial customer gaps before building, merging, or releasing — and whenever the user asks what's missing."
---

# What's Missing (Production & Commercial Gap Finder)

Run this check automatically before building a substantial change (`architect`), before accepting/merging (`independent-reviewer`), before marking a release complete (`live-verifier`), and whenever the user asks "what's missing?" or "is this ready?". Do NOT load for small, trivial edits.

## 1. Architecture & Engineering Gaps (All 10 Principles)
Check every proposed design or diff against what breaks real systems:
1. **Coupling & Module Privacy:** Do modules talk only through declared public entrypoints, with zero imports reaching into another module's `internal/` or `private/` files?
2. **Connascence & Single Source of Truth:** Are lists, status enums, fees, and option sets defined once and derived cleanly, with no hand-copied lists or hidden ordering assumptions?
3. **Cohesion & Deep Modules:** Are responsibilities grouped by domain ownership behind simple interfaces instead of fragmented wrappers or shallow pass-throughs?
4. **Single Owner of State:** Does every piece of shared state (orders, credits, sessions, active selection) have exactly one writer so copies cannot drift in production?
5. **Strict Boundary Contracts:** Are inputs and outputs validated at every API, database, queue, and external provider border rather than relying on optimistic types or mocked unit tests?
6. **Resilience Under Failure:** Do all external network/provider calls have hard timeouts, idempotency keys on charges/mutations, and explicit cancellation, retry, and recovery paths?
7. **Observability & Pinpointable Errors:** Does every failure path preserve diagnostic detail (structured error envelope with request/correlation ID, failing step, plain-English user message, and customer-outcome health counters for stuck paid jobs) so both user and operator can pinpoint the exact fault immediately?
8. **Strict Scope & Explicit Non-Goals:** Are unrelated refactors, bonus flags, and parallel "second ways" kept out?
9. **Anti-Mock-Mirage Verification:** Are failure paths tested against real contracts (and mutation-tested on money, auth, or permissions), never treating mocked unit tests as production proof?
10. **Built, Reached, Used & Rollback:** Can the change be rolled back safely, and is real signed-in end-to-end use required before marking complete?

## 2. Commercial & Customer-Experience Gaps
- Trace the complete user journey before and after the change (discovery, action, wait/loading, result, support/recovery).
- Check empty, loading, error, offline, slow-network, and phone-width states.
- Verify transparent spend/pricing disclosure before user approval, clear permissions/privacy boundaries, and immediate plain-English recovery guidance when something fails.

## 3. Research-Before-Options Standard
- Before options or a new build, ask "Should this exist?" Identify the existing or open-source owner, the isolated module and the user goal this design serves.
- Put our current lines beside working reference code, citing `file:line` or a URL. If the search comes up empty, record `none found: <where searched>`. For consequential choices, name a real app and the action that lets the founder feel each option.

## 4. Harness Separation
- Keep build tools, orchestrator rules, and development harnesses out of commercial apps unless the owner explicitly chooses to include them.
