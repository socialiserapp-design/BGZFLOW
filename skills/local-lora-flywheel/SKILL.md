---
name: local-lora-flywheel
description: Orchestrate local open-weight coding workers under a cloud frontier lead, collect privacy-screened grounded fix trajectories automatically, and gate LoRA fine-tuning with held-out evals and forgetting checks.
---

# Local Worker & LoRA Flywheel

Use this skill when combining a cloud frontier orchestrator with local open-weight workers (for example Inkling 2 Mini, Qwen 3 Coder 30B, or Devstral Small 2 via Ollama or llama.cpp) and building a private LoRA training dataset from real verified work.

## 1. Hybrid Orchestration Loop (Cloud Brain + Local Hands)
1. **Plan & slice with the frontier lead:** Keep architecture, risk analysis, work-order writing, and final sign-off on the frontier model.
2. **Dispatch scoped jobs to the local worker at zero token cost:** Give the local worker an explicit `Only touch` list, `## Non-goals`, diff budget, and locked executable checks (`bgz order run`).
3. **Enforce the Round-2 Circuit Breaker:** Let the local worker take up to **2 attempts** verified by real automated checks and browser/device surface proof. Never let a local model spin in Round 3+ blind loops.
4. **Escalate cleanly on Round 3:** If a real blocker survives Round 2, trigger one Elephant & Goldfish design reset (`bg-egm-coarchitect`) plus one bounded Advisor triage (`advisor`), escalate the hard fix to a stronger model, and log `--root-cause-reset "<diagnosis>"`.

## 2. Grounded, Privacy-Safe Data Collection
Every live attempt and historical candidate stays strictly local under `~/.bgzflow/training-data/` (never inside a product git repository).

- **Grounded prompts only:** Every training example must include the exact pre-fix source context spans with paths and line numbers, plus the observed failure or review finding. Never train on commit subjects without pre-fix code.
- **Honest separation of tiers:**
  - `sft-candidates.jsonl`: historical fix commits pinned to `baseCommit` and `headCommit` (candidates until replayed against real tests).
  - `sft-verified.jsonl`: live repairs backed by executed check commands, exit codes, and a passing verdict.
  - `dpo-pairs.jsonl`: **genuine** same-prompt failed-vs-passed attempts only (never fabricated from deleted diff lines).
- **Mandatory privacy quarantine:** Every record and rendered export is scanned for credentials, tokens, database URIs, signed URLs, private keys, personal emails, and local user paths. Any hit is **quarantined** out of all training exports (never half-redacted inside a unified diff).
- **First engineering milestone before scaling:** Replay **one historical fix** and **one live failed-then-passed job** cleanly on a fresh checkout (`git apply --check` + tests) before investing GPU hours.

## 3. Pilot Readiness Thresholds (Before Running a LoRA)
Do not train an adapter on tiny or unsplit data. Check `bgz harvest-training --status` and meet these starting thresholds first:

| Mode | Minimum clean data (distinct issues, not retries) |
|---|---|
| **SFT (Grounded patch / tool LoRA)** | **500+ verified issues** (including **100+ real multi-turn tool episodes** when improving tool use) |
| **DPO (Preference LoRA)** | **300+ distinct same-prompt verified failed/passed pairs** |
| **RLVR (Verifier-guided RL)** | **100+ reproducible tasks** with pinned independent graders (4 to 8 rollouts per task) |

## 4. Split, Evaluation & Catastrophic-Forgetting Gate
1. **Leak-free split:** Split **70 / 15 / 15 (train / dev / test)** by `issueFamilyId` (never split retries or cherry-picks across train and test), keeping **at least 100 untouched final test tasks** (including newer commits or an unseen repo).
2. **Same-harness A/B test:** Evaluate the frozen base model vs the LoRA adapter inside the **exact same deployed agent, tools, quantization, and token budgets**. Measure first-attempt pass rate, clean patch application, tool execution accuracy, and failure recovery.
3. **Forgetting guard:** Also run an unrelated general coding and instruction-following suite. Promote the LoRA **only** when it shows a clear paired win on target tasks **and** does not regress the general suite by more than **2 percentage points**. Always keep the base weights and previous adapter hot-swappable for instant rollback.

## 5. Local GPU vs Rented Cloud GPU Selection
Run a 5-minute microbatch-1 forward/backward/optimizer/save/reload pilot at your longest sequence length before committing:
- **Train locally on your 24/7 PC** only if peak VRAM stays **<= 85% of available GPU memory** and projected runtime stays **<= 12 hours** (typical for 7B to 14B helpers on 24GB VRAM).
- **Rent a 48GB to 80GB cloud GPU overnight** for 24B to 32B models (like Inkling 2 Mini or Qwen 3 Coder 30B) ONLY when the pilot warrants it and every row in the export passes privacy quarantine and carries explicit cloud-use approval.
