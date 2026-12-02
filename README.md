<div align="center">

# BGZFLOW v3.0

### Multi-Provider AI Orchestration, System One Decision Routing & Self-Sovereign Cloud-to-Local LoRA Compounding

**Architected & Built by [Simeon Kontogeorges](https://github.com/socialiserapp-design)**

[![Version: 3.0.0](https://img.shields.io/badge/release-v3.0.0-111827?style=for-the-badge)](CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-2563EB?style=for-the-badge)](LICENSE)
[![X: @socloapp](https://img.shields.io/badge/X-%40socloapp-000000?style=for-the-badge&logo=x&logoColor=white)](https://x.com/socloapp)
[![LinkedIn](https://img.shields.io/badge/LinkedIn-Simeon%20Kontogeorges-0A66C2?style=for-the-badge&logo=linkedin&logoColor=white)](https://www.linkedin.com/in/simeon-konto-soclo/)
[![GetRuthless](https://img.shields.io/badge/Abliterated%20Inference-GetRuthless.io-DC2626?style=for-the-badge)](https://getruthless.io)

![Hosts](https://img.shields.io/badge/Hosts-Codex%20%7C%20Claude%20Code%20%7C%20Gemini%20%7C%20Grok%20%7C%20Local%20Open--Weight-374151?style=flat-square)
![Skills](https://img.shields.io/badge/Selective%20Skills-113%2B-059669?style=flat-square)
![Agents](https://img.shields.io/badge/Specialist%20Agents-7%20Isolated%20Roles-7C3AED?style=flat-square)
![Zero-Trust Eval](https://img.shields.io/badge/Eval%20Sandbox-Node%20--permission%20OS--Isolated-D97706?style=flat-square)

> **BGZFLOW is the open-source orchestration, decision-routing, and self-improvement engine powering [Lucian](https://x.com/socloapp).**  
> Turn every frontier subscription and local GPU you already own into one disciplined, verifiable engineering system that compounds in capability on your own hardware — shifting more work local over time and driving your cloud bill down.

</div>

---

## Abstract & Core Thesis

Modern AI engineering suffers from four structural failure modes:
1. **Single-vendor lock-in & self-grading:** Paying frontier prices for routine edits, stalling when a weekly quota resets, and letting the same model family rubber-stamp its own diffs.
2. **System Two overuse:** Burning slow, expensive frontier reasoning tokens on micro-decisions (*"Which skill applies?"*, *"Did this screenshot clip a button?"*, *"Is this diff high-risk?"*).
3. **Mock-mirage verification:** Treating passing unit tests or model self-reports as proof that the real application works.
4. **Static, stateless capability:** Completing thousands of verified engineering tasks across cloud and local models without ever consolidating those verified workflows into sharper skills or stronger local weights.

**BGZFLOW v3.0** solves all four inside a zero-dependency-runtime, host-portable architecture:
- **Multi-Provider Pure Orchestration + 7 Specialist Agents:** Separates planning, fenced work-order dispatch, cross-family independent review, and live-surface verification across **Codex, Claude Code, Gemini, Grok, and local open-weight models** (Inkling 2 Mini 26B, Flint 40B, Qwen 3.8 125B, GLM 5.3 Flash).
- **System One Decision Layer (Jev 1.14):** Single-call speculative fan-out (`~200ms`) with Companion Nouls, full score distributions, 262K context, and multimodal bounding-box QA — with **judgments from Jev and deterministic truth tables in code**.
- **Two-Speed Self-Improvement & Self-Sovereign Local LoRA Compounding:** Combines a **Fast Loop** (GEPA-style Skill & Harness RSI) with a **Slow Loop** (**CoT-Proxy Multi-Turn LoRA Consolidation**, `arXiv:2611.33148`) featuring **Empty-Think Cross-Format Transfer**, **External 2-Sentence Summaries**, **Pure Action Stripping**, and **15% Out-of-Domain Forward-KL Replay via the Adapter-Disable Trick** — gated by an **OS/V8-enforced Zero-Trust Eval Sandbox**.

---

## 1. System Architecture: Multi-Provider Orchestration & Dual-Loop Flywheel

BGZFLOW enforces strict separation of concerns. One pure orchestrator owns the brief, design records, and fenced work orders; specialist agents execute inside isolated roles; cross-family reviewers audit read-only; and real-surface verification gates every promotion.

```mermaid
flowchart TB
    U["User Goal (Plain English)"] --> S1["System One Decision Layer<br/>(Jev 1.14 / GPT-5 Nano / Gemini Flash-Lite / Local)"]
    S1 -->|"1-Call Speculative Fan-Out (~200ms)<br/>Skills + Risk Band + Worker Lane"| O["Pure Orchestrator Lead<br/>(Plans, Fences Work Orders, Tracks ADRs, Never Hacks)"]

    O -->|"Hard Architecture & Adversarial Review"| C1["Frontier Cloud Pool<br/>(Codex / Claude / Gemini / Grok)"]
    O -->|"Scoped Coding, 512K Reading & Vision<br/>Zero Marginal Token Cost"| L1["Local Open-Weight Pool<br/>(Inkling 2 Mini 26B / Flint 40B / Qwen 3.8 125B)"]
    O -->|"7 Isolated Specialist Roles"| A1["Specialist Agents<br/>(Architect, Feature Builder, Bug Surgeon,<br/>Independent Reviewer, Live Verifier,<br/>Design Craftsperson, Research Scout)"]

    C1 & L1 & A1 --> G["Mechanical & Live Verification Stack<br/>(9-Tool Clean-Code Gate + Stryker Mutation +<br/>Round-2 Circuit Breaker + Live Surface Proof)"]

    G -->|"Verified Trajectories & Failure Traces"| FL["Fast Loop: Skill & Harness RSI (GEPA)<br/>Evolves SKILL.md, Model Cards & Checklists"]
    G -->|"Privacy-Quarantined, Provenance-Checked<br/>Verified Episodes"| SL["Slow Loop: CoT-Proxy Local LoRA Consolidation<br/>User-Scheduled QLoRA / BF16 + OOD KL Replay"]

    FL -.->|"Sharper Routing & Guardrails (Cloud + Local)"| O
    SL -.->|"Zero-Trust Eval Gate (<=2pp Forgetting Guard)<br/>Hot-Swappable Private Adapter Promotion"| L1
```

### The 7 Isolated Specialist Agents (`agents/`)
| Specialist Agent | Mode | Core Responsibility |
| :--- | :--- | :--- |
| **`bgz-architect`** | Design | Interface contracts, dependency boundaries, ADR trade-off analysis, deletion tests |
| **`bgz-feature-builder`** | Write (Fenced) | Implements scoped vertical slices strictly inside locked work-order file boundaries |
| **`bgz-bug-surgeon`** | Write (Fenced) | Root-cause reproduction, failing regression test first, minimal verified repair |
| **`bgz-independent-reviewer`** | **Read-Only** | Fresh-context adversarial audit from a **different model family** than the builder |
| **`bgz-live-verifier`** | Verification | Real-surface E2E proof (browser/CLI/device), mutation score, anti-mock checks |
| **`bgz-design-craftsperson`** | UI / Craft | Design tokens, accessibility, motion, SVG/audio craft, visual bounding-box QA |
| **`bgz-research-scout`** | Read-Only | Multi-channel primary-source research before committing to irreversible decisions |

---

## 2. Self-Sovereign Cloud-to-Local Compounding (Why This Matters)

> **Self-Sovereign Distillation, Not Commercial Model Scraping:**  
> Distilling a frontier lab's proprietary API to package and resell as a competing commercial model violates provider terms and erodes the ecosystem. **BGZFLOW takes the opposite stance:** it helps *individuals and engineering teams* run cloud models alongside their own local open-weight models on their own hardware, continuously hardening their local stack for **their own codebase, on their own systems**.

As you ship real work with BGZFLOW, capability compounds across two distinct timescales:

```mermaid
flowchart LR
    subgraph W1["Phase 1: Cloud-Heavy Bootstrap"]
        A1["Cloud Frontier: Architecture + Complex Slices<br/>Local Workers: Scoped Edits + 512K Reading"]
    end
    subgraph M1["Phase 2: Fast-Loop Skill RSI + First Private Adapters"]
        A2["Verified Patterns -> Sharper SKILL.md & Model Cards<br/>First Local LoRA Trained on Your Repo's Verified Fixes"]
    end
    subgraph M3["Phase 3: Local-First Sovereign Stack"]
        A3["Local Models Handle Majority of Daily Multi-Turn Engineering<br/>Cloud Frontier Reserved for Novel Architecture & Cross-Family Sign-Off"]
    end

    W1 -->|"Real Work + Verified Outcomes"| M1
    M1 -->|"User-Scheduled LoRA + Eval Gate"| M3
```

### Strict Source Provenance & ToS Compliance (`tools/foundation/cot-proxy-pipeline.mjs`)
BGZFLOW enforces **programmatic provenance separation** at the data-pipeline level (`classifySourceEligibility`) — not via honor system:

| Source Class | Private Local Audit / Skill RSI | Shared / Commercial LoRA Export | Enforcement |
| :--- | :---: | :---: | :--- |
| **`open_weight`** *(Inkling, Flint, Qwen, GLM, DeepSeek, Llama, Mistral…)* | Allowed | **Allowed** | Strict word-boundary regex (`OPEN_WEIGHT_MODEL_RE`) |
| **`human_authored`** *(User-authored & verified action sequences)* | Allowed | **Allowed** | Explicit `humanAuthored` provenance flag |
| **`closed_provider`** *(GPT/Codex, Claude, Gemini, Grok)* | **Fast-Loop Skill RSI Only** | **Blocked (`false`)** | Hard-coded export block (`CLOSED_PROVIDER_MODEL_RE`) |
| **`unknown_provider`** | Private audit only | **Blocked (`false`)** | Fail-closed default |

- **Fast Loop (100% ToS-clean across every provider):** Mines multi-turn sessions for recurring tool failures, corrections, and winning workflows to evolve `SKILL.md` rubrics, model cards, and verification checklists — making even closed frontier models measurably sharper inside your workspace without touching weights.
- **Slow Loop (User-Controlled, Never Silent):** Quietly harvests privacy-screened, independently verified trajectories locally. **You control when GPUs are touched:**
  - `manual` *(default)* — runs only when you trigger training.
  - `scheduled_window` — runs only in your chosen quiet hours (e.g., `02:00–06:00`), requires `≥ 15 min` GPU idle (`< 5%` util), and yields immediately on user activity.
  - `idle_with_confirm` — notifies you when the verified dataset threshold is met and waits for one-click approval.

---

## 3. CoT-Proxy Multi-Turn LoRA Architecture (`arXiv:2611.33148`)

Naive SFT on raw agent transcripts **fails catastrophically** on reasoning models: teacher-specific chain-of-thought prose causes format-clash degradation, conversational chatter dilutes tool-call precision, and naive fine-tuning induces severe catastrophic forgetting on general coding and math benchmarks.

BGZFLOW implements the **five non-negotiable empirical rules of CoT-Proxy Multi-Turn LoRA Consolidation** (`tools/foundation/cot-proxy-pipeline.mjs` + `skills/local-lora-flywheel/`):

```mermaid
flowchart TB
    RAW["Multi-Provider Transcripts<br/>(Codex / Claude / Antigravity / Local)<br/>Strict call_id & tool_use_id Accounting"] --> SEC["15-Rule Secret & PII Quarantine<br/>(Keys, Tokens, JWTs, DB URIs, Emails, Host Paths)"]
    SEC --> NORM["Canonical Executable Action Vocabulary<br/>(shell.run, file.read, file.edit, file.write, search.grep, agent.dispatch)<br/>100% Conversational Chatter Stripped (-10 to -12pp if retained!)"]
    NORM --> FMT["CoT-Proxy Cross-Format Target Construction<br/>1. Prefill Empty Think Block: &lt;think&gt;&lt;/think&gt; (Zero Loss)<br/>2. External 2-Sentence Summary: &lt;summary&gt;...&lt;/summary&gt; (&lt;=60w, &lt;=400c)<br/>3. Pure Parsed Tool Call + Clipped Observation (&lt;=3,000 tok)"]

    OOD["Fixed 1,000-Sample Out-of-Domain Pool<br/>(Initial Base Student on Unrelated Math/Chat/Instructions)<br/>NEVER In-Domain Coding Replay"] --> MIX["Per-Step Optimizer Batch (85% / 15% Mix)<br/>17 Verified Trajectory Samples + 3 OOD Replay Samples"]
    FMT --> MIX

    MIX --> TRAIN["LoRA / QLoRA Update (Rank-16, Alpha-32, lr=3e-5, AdamW)<br/>Target: Attention + MoE Router + Loop-Control Tensors<br/>Adapter-Disable Trick: Toggle LoRA Off for Reference Logits (Zero Extra VRAM)"]
    TRAIN --> EVAL["Zero-Trust Promotion Gate (Node --permission Sandbox)<br/>70/15/15 Split + 100-Sample Held-Out KL Drift + General Benchmark<br/>Promote ONLY IF Pass Rate Rises AND Regression &lt;= 2pp"]
```

### The Five Empirical LoRA Techniques Explained

1. **Empty Think-Block Prefill (Zero-Loss Cross-Format Transfer):**
   During training, BGZFLOW prefills `<think></think>\n` with masked loss (`ignore_index`) and **enables normal native thinking at inference**. The student retains its own internal reasoning voice while executing the stronger multi-step tool-use policy — avoiding teacher-student reasoning-style clash.
2. **External 2-Sentence CoT-Proxy Summary (`validateOpenCotProxySummary`):**
   A terse summary (`≤ 2` sentences, `≤ 60` words, `≤ 400` chars, strictly shorter than the raw thought, zero code fences, zero lists, zero control tokens) is placed in `<summary>...</summary>` **outside** the empty think block. Placing summaries *inside* `<think>` empirically drops multi-turn performance by **11–14 percentage points**.
3. **Zero-Chatter Canonical Action Stripping (`normalizeExecutableAction`):**
   Every provider's tool calls are normalized into one executable student-renderable vocabulary, and all surrounding conversational prose is stripped. Observations are clipped to `≤ 3,000` tokens, and untranslatable composite wrappers are explicitly rejected and counted. Leaving conversational prose around tool calls destroys CoT-Proxy gains by **10–12+ percentage points**.
4. **15% Out-of-Domain Forward-KL Replay + Adapter-Disable Trick:**
   Each update mixes **17 verified trajectory samples + 3 out-of-domain replay samples** drawn from a fixed pool of 1,000 generations from the initial base student on unrelated math, chat, and instruction prompts (**never** in-domain coding replay, which freezes policy improvement). Reference logits $\pi_{\text{ref}}$ are computed in-place by **toggling the LoRA adapter off** — eliminating the memory cost of holding a second frozen reference model in VRAM:
   $$\mathcal{L}(\theta) = \underbrace{-\frac{1}{|T_{\text{act}}|} \sum_{t \in T_{\text{act}}} \log \pi_\theta(y_t \mid y_{<t}, x)}_{\text{Token-Normalized CoT-Proxy CE (Empty Think Masked)}} \;+\; \lambda_{\text{KL}} \, \underbrace{D_{\text{KL}}\!\left(\pi_{\text{ref}}(\cdot \mid x_{\text{OOD}}) \;\|\; \pi_{\theta}(\cdot \mid x_{\text{OOD}})\right)}_{\text{Chunked-Head Forward KL (Adapter-Disabled } \pi_{\text{ref}}\text{)}}$$
5. **15-Rule Secret/PII Quarantine & Verified-Only Harvesting (`tools/foundation/training-harvester.mjs`):**
   Before any trajectory enters the training store, it passes a 15-rule scanner (private keys, cloud/API tokens, Stripe/GitHub/Slack keys, JWTs, auth headers, cookies, DB URIs, signed URLs, emails, and local user paths). Sessions default to `unverified_session` and are **never** falsely labeled resolved until upgraded by the independent fresh-checkout grader.

### Benchmark-Verified Local Open-Weight Worker Cards (`skills/bg-model-cards/`)
BGZFLOW ships with dated, hardware-verified local model cards so frontier orchestrators dispatch cleanly without context overflows or wasted repair loops *(measured on dual 12 GB GPUs + 56 GB RAM)*:

| Local Open-Weight Worker | Sweet-Spot Context | Measured Throughput | Hard 5-Constraint Coding Eval | Optimal Orchestration Lane |
| :--- | :---: | :---: | :---: | :--- |
| **Flint 40B Coder** | `131K` | **46–48 tok/s** | **5 / 5** | Fastest daily scoped coding slices, minimal RAM footprint |
| **Inkling 2 Mini (26B / 3.4B active, SQ-15)** | **`512K` + Vision** | **28–30 tok/s** | **5 / 5** | Crash-proof long agentic multi-tool runs + UI screenshots (6 GB VRAM headroom) |
| **Qwen 3.8 Flash-Next 125B** | **`512K`** | **32–34 tok/s** | **5 / 5** | Heavyweight multi-file architecture & reasoning + runtime control vector |
| **GLM 5.3 Flash** | Long Context | High-Throughput | Verified | Rapid open-weight teacher & secondary local/API worker lane |

---

## 4. System One Decision Layer (Powered by Jev 1.14)

Frontier reasoning models are the wrong tool for sub-second routing and screening. On first run, BGZFLOW asks **"What is your decision model?"** — choose **Jev 1.14 (TypeSafe System One — recommended)**, **OpenAI GPT-5 Nano**, **Gemini Flash-Lite**, a **Local Classifier**, or **None (deterministic rules only)**.

```mermaid
flowchart LR
    IN["Incoming Prompt / Diff / Screenshot<br/>(Up to 262K Context)"] --> FAN["Single Speculative Fan-Out Request<br/>(Shared State Read & Paid Once, ~200ms)"]
    FAN --> J1["Choice + Companion Noul<br/>(113+ Skill Routing & Worker Lane)"]
    FAN --> J2["Full Score Distribution<br/>(Risk, Readiness & Bimodal Disagreement Check)"]
    FAN --> J3["Multimodal Image + Box<br/>(Before/After UI Clipping & Layout QA)"]
    FAN --> J4["Long-Context Diff Audit<br/>(Unasked Scope & Policy Screening)"]
    J1 & J2 & J3 & J4 --> CODE["Deterministic Truth Table in Code<br/>(0.7 / 0.3 Confidence Bands + Hard Daily USD Cap +<br/>5-Min SHA-256 Dedupe Cache + Outage Breaker)"]
```

- **Judgments from Jev, decisions in code:** Atomic observable probabilities come from System One; routing thresholds, spend caps, and escalation rules stay auditable and unit-testable in code (`tools/foundation/jev-judgment.mjs`, `jev-budget.mjs`).
- **Full 10-Stage Decision Coverage:** (1) Prompt & domain triage, (2) Automatic skill selection, (3) Worker & model lane routing, (4) Pre-execution readiness gate, (5) Unasked-scope screening, (6) Continuous drift checkpoints, (7) Multimodal visual & bounding-box QA, (8) Diff & architecture risk scoring, (9) Outcome grading & worker league tables, (10) Skill promotion & regression drafting.

---

## 5. Zero-Trust Verification, OS-Sandboxed Grading & Clean-Code Gates

A model claiming *"tests pass"* is not evidence. BGZFLOW replaces honor-system verification with **mechanically enforced gates**:

```mermaid
flowchart TB
    DIFF["Worker Diff (Fenced Work Order)"] --> G1["Mechanical Safety & God-File Guard<br/>(hooks/mechanical-safety.mjs)<br/>Blocks >600-Line Unsplit Growth & Unsafe Mutations"]
    G1 --> G2["9-Tool Clean-Code Gate (tools/foundation/verify-gates.mjs)<br/>Biome 2.6.8 | dependency-cruiser | knip | jscpd | secretlint | pnpm audit | tsc"]
    G2 --> G3["Changed-Files Mutation Testing (tools/foundation/mutation-runner.mjs)<br/>StrykerJS on Changed Code Only — Catches Mock-Mirage Tests"]
    G3 --> G4["Zero-Trust OS/V8 Eval Sandbox (tools/foundation/cot-proxy-eval.mjs)<br/>Node --permission | Read-Only Repo | Write-Only Temp | Zero Child Processes/Workers | Stripped Env"]
    G4 --> G5["Cross-Family Independent Review + Live Surface Proof<br/>(Round-2 Circuit Breaker: Blocks Blind Round 3+ Retry Loops)"]
```

### Zero-Trust Grader Guarantees (`tools/foundation/cot-proxy-eval.mjs`, v3.0.0)
- **OS/V8-Enforced Execution Sandbox:** Executes candidate tests via Node's built-in `--permission` model (`--test-isolation=none`) with read-only access strictly to `<sandbox>` + `<sandboxTmp>`, write access strictly to `<sandboxTmp>`, **zero** `--allow-child-process`, **zero** `--allow-worker`, zero host junctions, and stripped environment variables. Candidate code physically cannot read host repos or answer keys (`ERR_ACCESS_DENIED`).
- **Zero Answer Leakage:** Opaque random directories, SHA-256 task IDs, single & double-escaped Windows/POSIX path scrubbing, and 7+ character commit-hash leakage checks on both `redOutput` and rendered prompts.
- **Production-Patch-Only Solvability Proof:** Proves per-file and per-test that applying *only* production source files from `headCommit` onto `baseCommit` + locked tests flips `RED → GREEN` across every declared test file.
- **Independent Fresh-Checkout Grading & Measurement Integrity:** Copies only allowed production edits into a clean `baseCommit` snapshot, separates infrastructure errors from model losses, strips closed and unclosed `<think>` blocks, and reports turn-weighted token statistics.

---

## 6. Quick Start

**Requirements:** Node.js 22+ and your agent CLI (**Claude Code**, **Codex**, **Gemini / Antigravity**, or **Grok**). Zero runtime `npm` dependencies required for installed hooks and tools.

### Install via Plugin Marketplace

**Claude Code**
```shell
claude plugin marketplace add socialiserapp-design/BGZFLOW
claude plugin install bgzflow@bgzflow
```

**Codex**
```shell
codex plugin marketplace add socialiserapp-design/BGZFLOW
codex plugin add bgzflow@bgzflow
```

### Build & Verify From Source
```shell
git clone https://github.com/socialiserapp-design/BGZFLOW.git
cd BGZFLOW
npm ci
npm run build                  # Builds & validates dist/bgzflow
npm run build:antigravity      # Builds & validates dist/bgzflow-antigravity
npm test                       # Runs full unit, hook, contract & eval suites
node scripts/leak-check.mjs --working-tree
```

### Key CLI Commands
```shell
node tools/bgz.mjs catalog                                      # Inspect 113+ selective skills
node tools/bgz.mjs route --request "Diagnose memory leak"       # Route skills & worker lane
node tools/foundation/cot-proxy-pipeline.mjs                    # Reconstruct & audit multi-turn episodes
node tools/foundation/mutation-runner.mjs                       # Run changed-files StrykerJS mutation gate
```

**New here?** Read [HOW-TO-USE.md](HOW-TO-USE.md) or [docs/adaptive-foundation.md](docs/adaptive-foundation.md) for your first ten minutes.

---

## 7. Beyond the Plugin: Lucian

**BGZFLOW** gives engineers the orchestration, System One routing, verification, and self-sovereign LoRA foundations directly inside their CLI tools today.

**[Lucian](https://x.com/socloapp)** is the full native platform built on top of BGZFLOW — designed as the **home of AI** for builders and businesses:
- **Every model and subscription in one native workspace:** Claude, ChatGPT/Codex, Gemini, Grok, GLM, and your local open-weight workers collaborating across desktop, mobile, and an always-on Cloud PC.
- **Autonomous agents that act in the real world:** Recurring loops, voice/phone calls, and approved real-world actions behind strict human approval rails.
- **Compounds with your business:** Connects to your local hardware on your schedule to consolidate verified work into private LoRA adapters — improving weekly while reducing cloud inference spend.

*(Need unconstrained / abliterated inference for security research, red-teaming, or zero-false-refusal workflows? Check out **[GetRuthless.io](https://getruthless.io)**.)*

---

## Author & Connect

<div align="center">

**Simeon Kontogeorges**  
*Founder & Systems Architect — BGZFLOW · Lucian · GetRuthless*

[![X: @socloapp](https://img.shields.io/badge/Follow%20on%20X-%40socloapp-000000?style=for-the-badge&logo=x&logoColor=white)](https://x.com/socloapp)
[![LinkedIn](https://img.shields.io/badge/Connect%20on%20LinkedIn-Simeon%20Kontogeorges-0A66C2?style=for-the-badge&logo=linkedin&logoColor=white)](https://www.linkedin.com/in/simeon-konto-soclo/)
[![GitHub](https://img.shields.io/badge/GitHub-socialiserapp--design-181717?style=for-the-badge&logo=github&logoColor=white)](https://github.com/socialiserapp-design)
[![GetRuthless](https://img.shields.io/badge/GetRuthless.io-Abliterated%20Inference-DC2626?style=for-the-badge)](https://getruthless.io)

**License:** [MIT](LICENSE) · **Authorship:** [AUTHORS.md](AUTHORS.md) · **Security:** [SECURITY.md](SECURITY.md)

</div>
