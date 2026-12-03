<div align="center">

# BGZFLOW v3.1

### The 10x Principal Engineer & Full-Company AI Operating System — Mechanical Anti-Skimming Hooks, 15 Specialist Agents, System One Routing & Runnable Self-Sovereign Local LoRA Compounding

**Architected & Built by [Simeon Kontogeorges](https://github.com/socialiserapp-design)**

[![CI](https://github.com/socialiserapp-design/BGZFLOW/actions/workflows/ci.yml/badge.svg)](https://github.com/socialiserapp-design/BGZFLOW/actions/workflows/ci.yml)
[![Version: 3.1.1](https://img.shields.io/badge/release-v3.1.1-111827?style=for-the-badge)](CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-2563EB?style=for-the-badge)](LICENSE)
[![X: @socloapp](https://img.shields.io/badge/X-%40socloapp-000000?style=for-the-badge&logo=x&logoColor=white)](https://x.com/socloapp)
[![LinkedIn](https://img.shields.io/badge/LinkedIn-Simeon%20Kontogeorges-0A66C2?style=for-the-badge&logo=linkedin&logoColor=white)](https://www.linkedin.com/in/simeon-konto-soclo/)
[![GetRuthless](https://img.shields.io/badge/Abliterated%20Inference-GetRuthless.io-DC2626?style=for-the-badge)](https://getruthless.io)

![Hosts](https://img.shields.io/badge/Hosts-Codex%20%7C%20Claude%20Code%20%7C%20Gemini%20%7C%20Grok%20%7C%20Local%20Open--Weight-374151?style=flat-square)
![Skills](https://img.shields.io/badge/Selective%20Skills-114%2B-059669?style=flat-square)
![Agents](https://img.shields.io/badge/Full--Company%20Agents-15%20Specialist%20Roles-7C3AED?style=flat-square)
![Runnable LoRA](https://img.shields.io/badge/Local%20LoRA-Runnable%20CoT--Proxy%20%2B%20OOD%20KL-D97706?style=flat-square)

> **Get dramatically better results from the ChatGPT/Codex and Claude subscriptions you already pay for — and compound your own private local models over time.**  
> **BGZFLOW** is the open-source orchestration, mechanical verification, and continual-learning engine powering **[Lucian](https://x.com/socloapp)** — turning stateless AI coding CLIs into a disciplined 10x engineering and company operating system that enforces code reading mechanically, prevents skimming and duplicate side-effects, and trains private LoRA adapters on your own hardware so you rely less on cloud APIs every week.

</div>

---

## Abstract & Engineering Thesis

Vanilla coding CLIs (Codex, Claude Code, Gemini CLI) are powerful models wrapped in thin stateless shells. In real multi-file production work, they fail in five predictable ways:

1. **Skimming & Prose-Rule Drift:** Telling an agent *"read the code first"* in a prompt or `AGENTS.md` only holds 4%–16% of the time under context pressure. Audits of real SWE agent sessions (`arXiv:2611.25760v2`) find **37.24%** contain unfaithful claims about edits or tests.
2. **The Harness Cage vs. Crutch Trade-Off (`arXiv:2612.02442v1`):** Rigid step-by-step prompt scaffolds help smaller/local models, but *cage* frontier models — burning extra tokens and lowering accuracy.
3. **Self-Certified Checks & Single-Call Risk:** Letting an agent declare *"verified"* via a boolean or retry an ambiguous timeout on a payment/deploy without causal reconciliation causes silent regressions and duplicate side-effects (`arXiv:2612.00565v1`, `arXiv:2612.01881v1`).
4. **Engineering-Only Blind Spots:** Real founders and teams don't just write code — they need OSS/ToS/contract legal checks, growth & marketing systems, security red-teaming, product unit economics, and SRE/FinOps under one contract.
5. **Stateless, Non-Compounding Intelligence:** Solving thousands of verified tasks across cloud and local models without harvesting authoritative, provenance-clean trajectories into sharper skills and stronger private local weights.

**BGZFLOW v3.1** closes every one of these gaps with real, tested code:
- **Mechanical Anti-Skimming Stack (`hooks/lib/read-ledger.mjs`, `ast-blast-radius.mjs`, `faith-detector.mjs`, `escalate-defect.mjs`):** Speak plain English — hooks mechanically block blind edits (`PreToolUse`), surface unread 1-hop callers (`<80ms`), verify post-edit execution receipts & `file:line` citations, and provide a sanctioned `escalate_defect` escape hatch instead of reward-hacking.
- **10x Principal Engineer Orchestrator + 15 Full-Company Specialist Agents (`agents/`):** Embeds a 7-rung simplicity/deletion ladder backed by mechanical proofs, **Tier-Adaptive Harness Stripping** (`tier-harness.mjs`: FreeHand minimal mode for frontier models vs structured work orders for local workers), and 15 roles spanning Engineering, Harvey-style Legal Counsel, Growth Marketing (`bg-marketing-system`), Security Red-Teaming, ML/LoRA, Product, Sales, and Finance.
- **Authoritative Governance + Runnable CoT-Proxy / Sleep-Time / Microfitting LoRA Trainer (`training-governance.mjs`, `tools/training/train_cot_proxy_lora.py`):** Eliminates self-certified booleans with tamper-evident `CheckReceipt` digests, unifies open-weight vs closed-provider provenance across every exporter, and ships a runnable PyTorch/PEFT trainer implementing empty-think masking + **Adapter-Disable 15% OOD Forward-KL Replay**.

---

## 1. System Architecture: 10x Orchestrator, 15 Specialist Agents & Dual-Loop Flywheel

```mermaid
flowchart TB
    U["Founder / Engineer Goal (Plain English)"] --> S1["System One Decision Layer<br/>(Jev 1.14 / GPT-5 Nano / Gemini Flash-Lite / Local)"]
    S1 -->|"1-Call Speculative Fan-Out (~200ms)<br/>Skills + Risk Band + Worker Tier"| O["10x Principal Engineer Orchestrator<br/>(7-Rung Deletion Ladder + Tier-Adaptive FreeHand/Scaffolded Routing)"]

    O -->|"FreeHand Minimal Mode<br/>Hard Mechanical Gates Only"| C1["Frontier Cloud Subscriptions<br/>(Codex / Claude / Gemini / Grok)"]
    O -->|"Structured Fenced Work Orders<br/>Zero Marginal Token Cost"| L1["Local Open-Weight Pool<br/>(Inkling 2 Mini 26B / Flint 40B / Qwen 3.8 125B)"]
    O -->|"15 Isolated Roles"| A1["Full-Company Specialist Roster<br/>(9 Engineering & Quality + 6 Company, Legal, Growth & Ops)"]

    C1 & L1 & A1 --> G["Mechanical Verification & Causal Safety Stack<br/>(Read-Before-Edit + AST Blast-Radius + FaithDetector +<br/>9-Tool Clean-Code Gate + Stryker Mutation + Pre-Commit Causal Gate)"]

    G -->|"Failure Traces & Winning Workflows"| FL["Fast Loop: Skill & Harness RSI (GEPA)<br/>Evolves SKILL.md, Model Cards & Checklists (All Providers)"]
    G -->|"Authoritative CheckReceipts +<br/>Unified Provenance Gate"| SL["Slow Loop: Runnable Local LoRA Trainer<br/>CoT-Proxy / Sleep-Time / Per-Repo Microfitting + 15% OOD KL Replay"]

    FL -.->|"Sharper Routing & Zero-Slop Guardrails"| O
    SL -.->|"Permission-Sandboxed Eval Gate (<=2pp Forgetting Guard)<br/>Hot-Swappable Private Adapter Promotion"| L1
```

### The 15 Full-Company & Engineering Specialist Agents (`agents/`)

| Domain | Agent (`agents/bgz-*.md`) | Mode | Core Responsibility |
| :--- | :--- | :---: | :--- |
| **Engineering** | **`bgz-architect`** | Read-Only | Deep-module contracts, deletion test, single state owners, 5-Line Architecture Cards |
| **Engineering** | **`bgz-feature-builder`** | Fenced Write | Scoped vertical slices inside locked work-order file boundaries |
| **Engineering** | **`bgz-bug-surgeon`** | Fenced Write | Root-cause trace, failing regression test first, smallest verified repair |
| **Engineering** | **`bgz-independent-reviewer`** | Read-Only | Fresh-context adversarial audit from a **different model family** than the builder |
| **Engineering** | **`bgz-live-verifier`** | Verification | Real-surface E2E proof, StrykerJS mutation checks, rollback readiness |
| **Engineering** | **`bgz-design-craftsperson`** | UI / Craft | Design tokens, accessibility, motion, SVG/audio craft, visual bounding-box QA |
| **Engineering** | **`bgz-security-auditor`** | Read-Only | Auth/RLS/payment invariants, causal retry safety, sandbox & supply-chain red-team |
| **Engineering** | **`bgz-ml-lora-engineer`** | ML / Eval | CoT-Proxy / Sleep-Time / Microfitting datasets, provenance gates, `<=2pp` forgetting probes |
| **Engineering** | **`bgz-perf-sre`** | Perf / Ops | Profiling, token/KV-cache FinOps, crash recovery, idempotency, observability |
| **Company** | **`bgz-legal-counsel`** | Read-Only | **Harvey-style** jurisdiction-first contracts, IP, OSS license traps, AI ToS & GDPR *(flagged for qualified counsel sign-off)* |
| **Company** | **`bgz-growth-marketer`** | Strategy | **`bg-marketing-system`**: positioning, launches, CRO/copywriting, SEO/AEO, distribution loops |
| **Company** | **`bgz-product-operator`** | Strategy | ICP validation, pricing/packaging, funnels, competitive teardowns, retention |
| **Company** | **`bgz-research-scout`** | Read-Only | 6-channel live primary-source research (arXiv, GitHub, HF, HN, forums, docs) |
| **Company** | **`bgz-revenue-sales`** | Commercial | Researched outreach, discovery frameworks, ROI proposals, objection handling |
| **Company** | **`bgz-finance-ops`** | Financial | SaaS/AI token gross-margin modeling, cashflow/runway scenarios, vendor audits |

---

## 2. Mechanical Anti-Skimming & Automatic "Read the Code" (Plain-English Founder Mode)

You never have to repeat *"read the actual code"* or *"check callers"* in prompts. BGZFLOW enforces code reading and claim fidelity mechanically through hooks:

```mermaid
sequenceDiagram
    participant A as Coding Agent (Any Model)
    participant H as BGZFLOW Mechanical Hooks
    participant L as Session Read-Ledger + AST Blast-Radius
    participant F as FaithDetector + escalate_defect

    A->>H: PreToolUse Edit(service.mjs) [without reading first]
    H->>L: verifyReadBeforeEdit(sessionKey, service.mjs)
    L-->>H: BLOCKED (unread) + 1-hop callers [caller.mjs:2] + symbols [charge]
    H-->>A: DENY: Read service.mjs first + inspect unread 1-hop caller.mjs:2
    A->>H: PostToolUse Read(service.mjs) & Read(caller.mjs)
    H->>L: Record canonical path + SHA-256 content hash + line ranges
    A->>H: PreToolUse Edit(service.mjs) [fresh SHA-256 match]
    H-->>A: ALLOW (unless file drifted on disk or >600-line god-file growth)
    A->>F: Completion claim ("All tests pass after fixing service.mjs:42")
    F->>L: Verify post-last-edit exitCode=0 command + valid file:line bounds
    Note over A,F: If a locked test or spec is genuinely broken, agent calls escalate_defect instead of faking a pass
```

- **`hooks/lib/read-ledger.mjs` + `hooks/mechanical-safety.mjs`:** Records `{canonicalPath, sha256, lineRanges[], symbols[]}` on every `PostToolUse` read or MCP code-graph query, and mechanically denies blind or externally drifted edits in live sessions (`PreToolUse`).
- **`tools/foundation/ast-blast-radius.mjs`:** Built-in zero-dependency `<80ms` exported-symbol & 1-hop caller scanner (JS/TS/Python/Go/Rust) that pairs cleanly with MIT/Apache-2.0 accelerators such as `ast-grep` (MIT) and `codebase-memory-mcp` (MIT, `arXiv:2603.27277`).
- **`tools/foundation/faith-detector.mjs` + `tools/foundation/escalate-defect.mjs`:** Catches unverified post-edit test-pass claims and fabricated `file:line` citations (`arXiv:2611.25760v2`), and gives workers a structured `escalate_defect` escape hatch (`arXiv:2608.29460v3`, cutting reward hacking from 23.6% → 5.3%).
- **`tools/foundation/tier-harness.mjs`:** Applies **Tier-Adaptive Harness Stripping** (`arXiv:2612.02442v1`): frontier models run in minimal FreeHand mode backed by mechanical hooks; local/small workers get structured fenced work orders.

---

## 3. Self-Sovereign Cloud-to-Local Compounding & Unified Governance

> **Self-Sovereign Distillation — Not Scraping Frontier Labs to Resell:**  
> Distilling a frontier company's API to package and resell as a competing model violates provider terms. **BGZFLOW is built for the opposite:** helping individuals and teams combine cloud subscriptions with local open-weight models on their own hardware, continuously hardening their skills and training private adapters **for their own codebase, on their own systems** — steadily shifting daily work local and shrinking cloud bills over time.

```mermaid
flowchart LR
    subgraph W1["Phase 1: Cloud-Assisted Bootstrap"]
        A1["Frontier Subscriptions: Hard Architecture & Cross-Family Review<br/>Local Workers: Scoped Coding, 512K Reading & Vision"]
    end
    subgraph M1["Phase 2: Fast-Loop Skill RSI + First Private Adapters"]
        A2["Authoritative CheckReceipts + 15-Rule Privacy Quarantine<br/>Per-Repo Microfitting & CoT-Proxy LoRA Trained Overnight Locally"]
    end
    subgraph M3["Phase 3: Local-First Sovereign Stack"]
        A3["Private Local Adapters Handle Most Daily Multi-Turn Engineering<br/>Cloud Frontier Reserved for Novel Architecture & Final Sign-Off"]
    end

    W1 -->|"Verified Work + CheckReceipts"| M1
    M1 -->|"Held-Out Eval Gate (<=2pp Forgetting)"| M3
```

### Single Authoritative Verification & Provenance Service (`tools/foundation/training-governance.mjs`)
Both `cot-proxy-pipeline.mjs` and `training-harvester.mjs` share one programmatic governance boundary:

1. **Zero Self-Certified Booleans:** `captureLiveVerifiedFix()` **never** trusts a caller-supplied `verifiedByChecks: true` flag. Promoting a fix to `verified` requires an authoritative `CheckReceipt` minted from real command execution (`executeVerifiedCheck`) and cryptographically bound via SHA-256 digest to `patchSha256 + baseCommit + command + exitCode === 0 + outputSha256`. Missing or tampered receipts are automatically downgraded to `attempt-only`.
2. **Unified Export Provenance Gate (`evaluateExportPolicy`):**

| Source Class | Fast-Loop Skill RSI | Local-Private Audit (`sft-verified.jsonl`) | Shared / Commercial Export (`sft-commercial-eligible.jsonl`) |
| :--- | :---: | :---: | :---: |
| **`open_weight`** *(Inkling, Flint, Qwen, GLM, DeepSeek, Llama, Mistral…)* | Allowed | Allowed | **Allowed** |
| **`human_authored`** *(User-authored & verified action sequences)* | Allowed | Allowed | **Allowed** |
| **`closed_provider`** *(GPT/Codex, Claude, Gemini, Grok)* | Allowed | Local-private only | **Mechanically Blocked** |
| **`unknown_provider`** | Allowed | Local-private only | **Mechanically Blocked (Fail-Closed)** |

---

## 4. Runnable CoT-Proxy, Sleep-Time & Microfitting LoRA Trainer

BGZFLOW v3.1 ships a **runnable Python trainer (`tools/training/train_cot_proxy_lora.py`)** implementing the five empirical CoT-Proxy rules (`arXiv:2611.33148`) plus late-2026 zero-forgetting continual modes (`Sleep-Time Training`, `arXiv:2611.39784`; `Per-Repo Microfitting`, `arXiv:2611.20258`):

```mermaid
flowchart TB
    RAW["Multi-Provider Transcripts & Git Fixes<br/>(Codex / Claude / Antigravity / Local)<br/>Authoritative CheckReceipt + 15-Rule Secret/PII Quarantine"] --> GOV["Unified Governance Gate (training-governance.mjs)<br/>Splits sft-verified.jsonl vs sft-commercial-eligible.jsonl<br/>Leak-Free 70 / 15 / 15 Family-Grouped Split"]
    GOV --> FMT["CoT-Proxy Target Construction (train_cot_proxy_lora.py)<br/>1. Empty Think Prefill: &lt;think&gt;&lt;/think&gt; (Masked ignore_index = -100)<br/>2. External 2-Sentence &lt;summary&gt; (&lt;=60w, &lt;=400c, outside think)<br/>3. Pure Canonical Tool Actions (Zero Conversational Chatter)"]

    OOD["Fixed 1,000-Sample Out-of-Domain Pool<br/>(Initial Base Student on Unrelated Math/Chat/Instructions)"] --> MIX["Per-Step Optimizer Mix (85% Trajectory / 15% OOD Replay)<br/>17 Verified Trajectory Samples + 3 OOD Replay Samples"]
    FMT --> MIX

    MIX --> TRAIN["Runnable PyTorch / PEFT / 4-Bit QLoRA or BF16 Executor<br/>Modes: cot-proxy | sleep-time | microfit (Rank-16, Alpha-32, lr=3e-5)<br/>Adapter-Disable Trick: model.disable_adapter() for Reference Logits (Zero Extra VRAM)"]
    TRAIN --> EVAL["Held-Out Eval & Forgetting Gate (cot-proxy-eval.mjs)<br/>Promote ONLY IF Pass Rate Rises AND General Regression &lt;= 2pp"]
```

### The Core Objective Implemented in `train_cot_proxy_lora.py`
$$\mathcal{L}(\theta) = \underbrace{-\frac{1}{|T_{\text{act}}|} \sum_{t \in T_{\text{act}}} \log \pi_\theta(y_t \mid y_{<t}, x)}_{\text{Token-Normalized CoT-Proxy CE (Empty Think Masked with } -100\text{)}} \;+\; \lambda_{\text{KL}} \, \underbrace{D_{\text{KL}}\!\left(\pi_{\text{ref}}(\cdot \mid x_{\text{OOD}}) \;\|\; \pi_{\theta}(\cdot \mid x_{\text{OOD}})\right)}_{\text{Forward KL via } \texttt{model.disable\_adapter()} \text{ (Zero 2nd Model Copy in VRAM)}}$$

- **Why each rule is enforced in code:** Placing summaries inside `<think>` drops accuracy **11–14 pp**; leaving conversational chatter around actions drops gains **10–12+ pp**; in-domain replay freezes policy while 15% out-of-domain forward-KL preserves general capabilities; and **Per-Repo Microfitting (`--mode microfit`)** trains parameter-isolated per-project adapters with zero cross-project forgetting.
- **User-Controlled Scheduling (Never Silent):** `manual` *(default)*, `scheduled_window` (quiet hours + `≥15 min` GPU idle + instant yield on activity), or `idle_with_confirm`.

### Benchmark-Verified Local Open-Weight Worker Cards (`skills/bg-model-cards/`)
*(Measured on dual 12 GB GPUs + 56 GB RAM)*

| Local Open-Weight Worker | Sweet-Spot Context | Measured Throughput | Hard 5-Constraint Coding Eval | Optimal Orchestration Lane |
| :--- | :---: | :---: | :---: | :--- |
| **Flint 40B Coder** | `131K` | **46–48 tok/s** | **5 / 5** | Fastest daily scoped coding slices, minimal RAM footprint |
| **Inkling 2 Mini (26B / 3.4B active, SQ-15)** | **`512K` + Vision** | **28–30 tok/s** | **5 / 5** | Crash-proof long agentic multi-tool runs + UI screenshots |
| **Qwen 3.8 Flash-Next 125B** | **`512K`** | **32–34 tok/s** | **5 / 5** | Heavyweight multi-file architecture & reasoning |
| **GLM 5.3 Flash** | Long Context | High-Throughput | Verified | Rapid open-weight teacher & secondary worker lane |

---

## 5. System One Decision Layer (Powered by Jev 1.14)

On first run, BGZFLOW asks **"What is your decision model?"** — choose **Jev 1.14 (TypeSafe System One — recommended)**, **OpenAI GPT-5 Nano**, **Gemini Flash-Lite**, a **Local Classifier**, or **None (deterministic rules only)**.

```mermaid
flowchart LR
    IN["Incoming Prompt / Diff / Screenshot<br/>(Up to 262K Context)"] --> FAN["Single Speculative Fan-Out Request<br/>(Shared State Read & Paid Once, ~200ms)"]
    FAN --> J1["Choice + Companion Noul<br/>(114+ Skill Routing & Worker Tier)"]
    FAN --> J2["Full Score Distribution<br/>(Risk, Readiness & Bimodal Check)"]
    FAN --> J3["Multimodal Image + Box<br/>(Before/After UI Clipping QA)"]
    FAN --> J4["Long-Context Diff Audit<br/>(Unasked Scope Screening)"]
    J1 & J2 & J3 & J4 --> CODE["Deterministic Truth Table in Code<br/>(0.7 / 0.3 Bands + Hard Daily USD Cap + 5-Min SHA-256 Cache)"]
```

---

## 6. Pre-Commit Causal Safety & Honest Verification Boundaries

```mermaid
flowchart TB
    ACT["Proposed Action or Patch"] --> G1["Mechanical PreToolUse Guards (hooks/mechanical-safety.mjs)<br/>Read-Before-Edit + God-File Limit (600 Lines) + Secret/Root-Delete Block"]
    G1 --> G2["Pre-Commit Causal Action Gate (tools/foundation/causal-gate.mjs)<br/>Idempotency Keys + Blocks Duplicate Charges & Un-Reconciled Timeout Retries (<10ms)"]
    G2 --> G3["9-Tool Clean-Code Gate + Changed-Files Mutation Testing<br/>Biome | dependency-cruiser | knip | jscpd | secretlint | audit | tsc | StrykerJS"]
    G3 --> G4["Permission-Restricted V8 Eval Harness (tools/foundation/cot-proxy-eval.mjs)<br/>Node --permission Defence-in-Depth (Read-Only Repo, Zero Child Processes/Workers, Path Scrubbing)"]
    G4 --> G5["Cross-Family Independent Review + Live-Surface Proof<br/>(Round-2 Circuit Breaker + FaithDetector Post-Edit Receipt Audit)"]
```

### Security & Sandbox Honesty Note
`tools/foundation/cot-proxy-eval.mjs` uses Node's `--permission` model (restricting filesystem reads strictly to the sandbox, writes strictly to temp, disabling child processes and worker threads, scrubbing host paths/commit hashes, and stripping environment variables). Per official Node.js security guidance, `--permission` is **defence-in-depth**, not a hard OS security boundary against hostile/adversarial code. When grading **untrusted third-party repositories**, run the evaluator inside a disposable container or MicroVM (`docker run --network=none --read-only`, Firecracker, or Apple Silicon MicroVMs such as `pullrun`).

---

## 7. Quick Start

**Requirements:** Node.js 22+ and your agent CLI (**Claude Code**, **Codex**, **Gemini / Antigravity**, or **Grok**). Core hooks and JS tools have **zero runtime npm dependencies**. Python 3.10+ is optional and only needed to execute local LoRA training.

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

### Build, Test & Dry-Run Trainer From Source
```shell
git clone https://github.com/socialiserapp-design/BGZFLOW.git
cd BGZFLOW
npm ci
npm test                                       # Full 3-OS unit, hook, governance & eval suite
npm run build                                  # Builds & validates dist/bgzflow
node scripts/leak-check.mjs --working-tree --plugin-surface

# Validate CoT-Proxy LoRA contract & provenance gate without a GPU:
python tools/training/train_cot_proxy_lora.py --dry-run-contract \
  --dataset ~/.bgzflow/training-data/sft-commercial-eligible.jsonl \
  --output-dir ~/.bgzflow/adapters/dry-run --export-policy shared_or_commercial

# Run actual 4-bit QLoRA training locally (after pip install -r tools/training/requirements.txt):
python tools/training/train_cot_proxy_lora.py \
  --model Qwen/Qwen2.5-Coder-7B-Instruct \
  --dataset ~/.bgzflow/training-data/sft-commercial-eligible.jsonl \
  --ood-pool ~/.bgzflow/training-data/ood-replay-1000.jsonl \
  --output-dir ~/.bgzflow/adapters/my-repo-v1 \
  --mode cot-proxy --qlora-4bit --rank 16 --alpha 32 --lr 3e-5
```

**New here?** Read [HOW-TO-USE.md](HOW-TO-USE.md) or [docs/adaptive-foundation.md](docs/adaptive-foundation.md).

---

## 8. Beyond the Plugin: Lucian

**BGZFLOW** gives builders the 10x engineering orchestrator, mechanical anti-skimming hooks, 15 company/engineering specialist agents, and local LoRA flywheel inside their existing CLI tools today.

**[Lucian](https://x.com/socloapp)** is the full native platform built on BGZFLOW — designed so everyday builders and businesses get **dramatically better results from the ChatGPT/Codex and Claude subscriptions they already own**, alongside their local GPUs:
- **Every model and subscription in one native OS:** Claude, ChatGPT/Codex, Gemini, Grok, GLM, and local open-weight workers collaborating across desktop, mobile, and an always-on Cloud PC.
- **Full-company execution with strict causal safety rails:** Agents across engineering, marketing, legal review, sales, and finance running behind pre-commit idempotency and human approval rails.
- **Compounds privately on your own hardware:** Overnight Sleep-Time and Per-Repo Microfitting LoRA training turns your team's verified work into faster, smarter local models that shrink your cloud bill over time.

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
