# Changelog

## 3.1.2 — Official TypeSafe 2-Call Progressive Disclosure Skill Router, Host-Scoped Catalogue & Spend Guard

- **TypeSafe 2-Call Progressive Disclosure Router (`tools/foundation/jev-provider.mjs`, `tools/foundation/router.mjs`):** Replaced multi-batch per-skill Pass-1 Noul scoring and unbounded complement loops with TypeSafe's official `skill_suggestion` 2-call architecture: Pass 1 sends 1 compact `Choice` (up to 200 skills, `<= 220` char 1-line descriptions, zero duplicated `state.candidates`) plus 4 Gate Nouls (`action < 0.30 && named < 0.50` early-exits in **1 call** on conversational/general turns); Pass 2 deep-checks ONLY the top 5 shortlist with real `SKILL.md` excerpts and `>= 0.30` fit Nouls; Pass 3 (`complement`) runs at most once and only when 2+ shortlist skills genuinely fit (`>= 0.30`). Cuts live per-turn API calls from 25–64 down to **1–3 calls** (hard cap 4).
- **Enforced Daily Spend Cap & 5-Minute Cross-Session Cache (`tools/foundation/jev-spend-guard.mjs`, `tools/foundation/routing-diagnostics.mjs`):** Reads `~/.bgzflow/decision-model.json` (`dailyCapUsd`, `dailyMaxCalls`, `dedupeTtlMs`) before HTTP, logs real token/USD spend to `~/.bgzflow/jev-routing-ledger.jsonl`, and serves repeat prompts across sessions from `~/.bgzflow/cache/jev-route-cache.json` with 0 HTTP calls.
- **Clean Host-Scoped & Shadow-Fixed Catalogue (`tools/foundation/catalog.mjs`, `hooks/lib/method-routing.mjs`, `hooks/foundation.mjs`):** Fixed `sameOwner` shadow regex (`bgzflow(?:-[^/]*)?`) to exclude stale versioned BGZFLOW installs (`bgzflow-2-8-4`, `bgzflow-2-8-5`), added `activeHost` scoping (`antigravity` / `claude` / `codex`) and deterministic `dedupeByName` (`project > bgzflow > .agents > host`), extracted method routing out of `hooks/foundation.mjs` (`-104` lines), and suppressed live paid routing on headless workers, Antigravity chat confirmations, and noisy mid-turn tool-failure events.

## 3.1.1 — Fix Read-Before-Edit Hook Read-Tool Coverage ("Broken Guard Ledger")

- **Fixed Read-Before-Edit Lockout on Narrowed `PostToolUse` Hook Configs (`hooks/lib/read-ledger.mjs`, `hooks/mechanical-safety.mjs`, `scripts/build-foundation.mjs`, `tools/foundation/sync-installs.mjs`):** Added `postToolUseCapturesReads(pluginRoot)` self-verification so `PreToolUse` fails open rather than locking out workers if an upgraded host's `hooks.json` or `hooks/hooks.json` omits file-read tools from `PostToolUse`. Build validation (`validatePackage`) and install sync (`sync-installs.mjs`) now mechanically enforce and repair read-tool `PostToolUse` matchers across Antigravity, Claude Code, and Codex.
- **Antigravity Wire-Format & Shell-Read Coverage (`hooks/foundation-agy.mjs`, `hooks/lib/read-ledger.mjs`):** Added JSON-stringified `toolCall.args` parsing, namespaced tool-name normalization (e.g. `default_api:read_file`, `mcp__filesystem__read_file`, `read_text_file`, `read_multiple_files`, `get_code_snippet`), and shell file-read ledger recording (`cat`, `head`, `tail`, `sed`, `Get-Content`, `gc`).

## 3.1.0 — Mechanical Anti-Skimming Hooks, Runnable CoT-Proxy / Sleep-Time Trainer, Authoritative Verification & 15 Full-Company Agents

- **Mechanical Read-Before-Edit + AST 1-Hop Blast-Radius (`hooks/lib/read-ledger.mjs`, `tools/foundation/ast-blast-radius.mjs`, `hooks/mechanical-safety.mjs`):** Records observed file reads and code-graph queries via `PostToolUse` and mechanically blocks blind or drifted edits in live sessions via `PreToolUse`, auto-surfacing unread 1-hop callers and exported symbols so founders speak plain English without ever prompting *"read the code"*.
- **Runnable Python CoT-Proxy / Sleep-Time / Microfitting LoRA Trainer (`tools/training/train_cot_proxy_lora.py`):** Consumes BGZFLOW's verified datasets with empty `<think></think>\n` zero-loss prefill masking, external `<summary>` supervision, **Adapter-Disable 15% OOD Forward-KL Replay** (zero second reference model in VRAM), leak-free `70/15/15` family-grouped splits, provenance enforcement, `--mode cot-proxy | sleep-time | microfit`, and GPU-free `--dry-run-contract` CI validation.
- **Authoritative Check Receipts & Unified Provenance Governance (`tools/foundation/training-governance.mjs`):** Eliminates self-certified `verifiedByChecks: true` booleans by requiring tamper-evident `CheckReceipt` digests bound to `patchSha256` + `baseCommit` + real command execution; unifies `open_weight` / `human_authored` vs `closed_provider` export gating across both `cot-proxy-pipeline.mjs` and `training-harvester.mjs` (emitting separate `sft-commercial-eligible.jsonl`).
- **Evidence-Grounded Anti-Skimming, Escalation, Tier-Adaptive Harness & Causal Safety (`faith-detector.mjs`, `escalate-defect.mjs`, `tier-harness.mjs`, `causal-gate.mjs`):** Detects unverified post-edit test-pass claims and fabricated `file:line` citations, adds a structured `escalate_defect` channel (cutting reward hacking), applies Tier-Adaptive FreeHand stripping for frontier models vs scaffolded work orders for local workers, and adds a `<10ms` Pre-Commit Causal Action Gate blocking duplicate charges and un-reconciled timeout retries.
- **10x Principal Engineer Orchestrator + 15 Full-Company & Engineering Specialist Agents (`agents/`, `skills/bg-marketing-system/`):** Embeds the 7-rung simplicity/deletion ladder mechanically into `bg-orchestrator` and adds 8 new company/engineering agents: Harvey-style Legal & Compliance Counsel (`bgz-legal-counsel`), Growth & Marketing Director (`bgz-growth-marketer` + `bg-marketing-system`), Security Red-Teamer (`bgz-security-auditor`), ML/LoRA Engineer (`bgz-ml-lora-engineer`), Product Operator (`bgz-product-operator`), Performance/SRE FinOps (`bgz-perf-sre`), Sales & Revenue (`bgz-revenue-sales`), and Finance & Ops (`bgz-finance-ops`).
- **3-OS CI Repaired + 17 New Dedicated Tests:** Resolved Antigravity ephemeral restoration, midnight intake determinism, and loop-guard session isolation; added dedicated unit/integration suites for `cot-proxy-pipeline`, `training-harvester`/`training-governance`, `cot-proxy-eval`, and all v3.1 mechanical/causal/faith guards.

## 3.0.0 — Self-Sovereign CoT-Proxy LoRA Flywheel, Zero-Trust Eval Sandbox & 7 Specialist Agents

- **Two-Speed Self-Improvement & CoT-Proxy Multi-Turn LoRA Pipeline (`tools/foundation/cot-proxy-pipeline.mjs`, `training-harvester.mjs`, `skills/local-lora-flywheel/`):** Implements `arXiv:2611.33148` empty-think cross-format transfer, external 2-sentence CoT-Proxy summaries, strict conversational-chatter stripping into a canonical executable action vocabulary, 15% out-of-domain forward-KL replay via the adapter-disable trick, 15-rule secret/PII quarantine, and strict programmatic provenance separation (`open_weight` / `human_authored` vs `closed_provider`).
- **Zero-Trust OS/V8-Sandboxed Evaluation Harness (`tools/foundation/cot-proxy-eval.mjs`):** Executes candidate tests under Node's `--permission` model with read-only repo access, write-only temp dirs, zero child processes/workers, stripped environment, zero answer leakage, and production-patch-only RED→GREEN solvability proof.
- **7 Isolated Specialist Agents (`agents/bgz-*.md`):** Architect, Feature Builder, Bug Surgeon, Read-Only Cross-Family Independent Reviewer, Live Verifier, Design Craftsperson, and Research Scout.
- **Changed-Files Mutation Testing & 9-Tool Clean-Code Gate (`mutation-runner.mjs`, `verify-gates.mjs`, `quality-gate.mjs`, `toolchain-cli.mjs`):** StrykerJS changed-files mutation runner, Biome/dependency-cruiser/knip/jscpd/secretlint/audit/tsc gates, and god-file/anti-mock enforcement.
- **Local Open-Weight Model Cards & Jev 1.14 10-Stage Decision Routing:** Hardware-verified model cards (Flint 40B, Inkling 2 Mini 26B 512K, Qwen 3.8 125B, GLM 5.3 Flash), fenced work-order dispatch (`work-order.mjs`, `work-order-judge.mjs`), and founder jobs strip + design records (`board.mjs`, `adr.mjs`).

## 2.7.4 — native provenance and private learning

Exclude recognized app-generated composer suggestions from human history, recall and routing, including older immutable records and cached views. Connect observed native failures and source-linked proposals to existing private executable-check/adoption and selective delivery. Missing owner checks leave a proposal unverified. No paid background model job, success receipt or new permission is introduced. Owner check configuration is not OS isolation against the same full-access account.


## 2.6.0 — Taste assets, AgentsORG graph/sound/SVG and Owl research

Import the complete pinned Taste assets and shared runtime with offline lookup,
integrity checks, fresh-directory export and preserved per-asset rights. Retain
original global policy/process tools as non-executable source rather than enabling
their browser, network, cleanup or style defaults.

Import AgentsORG's 201-node design reference graph and actual local WAV/cue-sheet
generators and SVG flipbook assembler, with fresh-output protection and local
synthesis as the default. Adapt conflicting operative graph instructions while
preserving concrete craft recipes. Add all14 Owl design-research methods plus14
relevant strategy/validation methods and a missing-data-aware card-sort helper.

The existing master/Jev path selects relevant methods and reference depth; current
decisions, private evidence and host authority stay shared. Tests distinguish
selection/body delivery, actual artifact output and still-unverified surfaces.
Routing evaluation can also inspect actual installed global libraries, not just
the isolated package. Asset-specific notices are preserved rather than claiming
that every bundled photograph/icon is MIT.

## 2.5.0 — substantive upstream design tools and recipes

Add an actual token-to-CSS compiler, detailed component specifications and optional
focus/RTL probes from plugin87; animation standards/recipes and interactive
prototype picker code from Emil Kowalski; official local extraction/framework
guides and optional configured-service adapter from Google Stitch; detailed web
colour and typography recipes from olzn UI Craft. Retain complete licences and
pinned source notes. The existing master and Jev select the relevant methods.
Imported routines share existing decisions and records, with no copied upstream
hooks, extra gates, automatic cleanup, credential scraping or service setup.

## 2.4.1 — preserve explicitly requested master and specialist combinations

Recognise a named master with named companions as an explicit method request,
including its source namespace. Preserve all requested methods if the optional
router is unavailable. Quoted examples, excluded alternatives and ordinary prose
do not gain authority. A literal skill marker no longer matches the prefix of a
hyphenated method name. The first native design-combination failure is retained;
local regressions exercise its actual selection path and negative boundaries.

## 2.4.0 — selective design specialists and reconciled craft guidance

The design master now routes to seven focused methods: visual direction, product
flows, design systems, accessibility, interface content, motion and native/adaptive
design. Adapt inspected current sources with pinned provenance and complete licence
notices. Preserve existing decisions, task-specific checks and the shared record;
no new startup hook, mandatory provider call or parallel design ledger is added.

Repair detailed references and stale evaluation cases that imposed a house style,
fixed design counts, unrelated devices, universal animation recipes or extra design
approval. Preserve usable optional recipes, actual accessibility and real outcome
verification. Generic voice requests no longer imply a Grok provider choice.
The recovery evaluator also rejects native success statuses accompanied by denied
actions or an empty answer; that evaluator remains development-only.

## 2.3.2 — fast confirmations and stronger outcome evaluations

Plain confirmations such as “Yes, that's right” no longer scan history or select
methods again. Preserve the original answer, pending compaction recovery,
explicit method requests and known stage changes. Mixed instructions and action
choices still take the ordinary path; the shortcut grants no tool authority.

Add native acceptance cases that require generated tests to catch a real rounding
bug and another wrong implementation, then check fresh inputs and the actual
command-line integration. Add a case that consumes a tested private method on a
later task while keeping it out of another project's catalogue. These evaluation
tools are development dependencies, not additional plugin startup work. The
private-method case supplies its candidate and checks; it does not demonstrate
autonomous discovery or unrestricted self-improvement.

## 2.3.1 — preserve a project's conversation across folder changes

Use the native launch/workspace root to keep one conversation's records together
when a tool enters a nested working directory. Preserve the actual working
directory as evidence. Separate repositories, worktrees and linked Git markers
remain boundaries; unrelated projects are not merged. Existing original records
are retained during any separately authorised recovery.

## 2.3.0 — Jev beyond model and skill selection

Expand `bg-jev` into a general entry point and add six selective specialists:
`jev-research`, `jev-quality`, `jev-context`, `jev-risk`, `jev-workflows` and
`jev-build`. The shared official-SDK helper supports live typed judgments,
offline previews, returned distributions/model/usage and explicit service failure.
Images and bounding boxes remain experimental. The ten-level guide is a menu of
capabilities; selecting a skill does not require every method or a remote call.
Judgments do not grant authority or replace direct outcome verification.

## 2.2.3 — avoid empty final routing calls

After successful ranking, skip the final model call when no additional skill or
model choice remains. Preserve explicit methods, dependency checks, cancellation,
main-agent fallback and reselection when the task or available capabilities change.
Retain only small numeric phase diagnostics in existing route records; reused
routes do not repeat old call costs. Elapsed routing time excludes prior catalogue
discovery; per-phase call time is cumulative, so concurrent calls can overlap.

## 2.2.2 — follow acknowledged native plan operations

Record Claude Desktop's incremental advance, indexed step changes and wrap-up
operations against their original requests. Preserve scope, delegated session
labels, recap and unanswered question buttons. Deduplicate repeated results and
mark stale, unmatched or unsupported operations uncertain instead of inventing
a current plan. Closing a task list never verifies the user's outcome, grants
permission or resolves an unfinished external operation. Original event records
remain unchanged; the derived current view rebuilds automatically.

## 2.2.1 — retain Claude Desktop's native plan steps

Accept the Desktop plan tool's `items` and `content` fields alongside Codex's
`plan` and `step` fields and the existing todo format. This restores automatic
plan records and method selection when Desktop acknowledges a stage change.
The regression check uses each host's real envelope, preserves the original
request, ignores proposals and duplicate events, and does not turn a completed
plan into a verified outcome.

## 2.2.0 — automatic current records and stage-aware selection

Maintain a rebuildable current view directly from native events, without a new
tracker or manual recordkeeping step. Preserve original sources, explicit Q&A,
declared assignments, acknowledged plans and unresolved operations. Keep reported
completion separate from actual verification and recover stale or missing views.
Preserve host-provided final assistant text as quoted evidence, including ordinary
prose questions, without treating it as a human decision.

Select methods when a successful native plan changes its active step. Reconsider
short continuations when the catalogue, available capabilities or policy changes.
Use native filesystem path resolution to reduce full-library discovery overhead
while retaining link checks and cache invalidation.

Recognize Claude Desktop's PowerShell tool and namespaced shell tools in the
existing narrow destructive-root accident guard. No additional Stop gate, model
council, permission expansion or skill-count limit is introduced.

## 2.1.3 — distinguish unknown capacity from a real obstacle

Keep optional, unconfirmed reviewer capacity from becoming a misleading claim
that a capability is unavailable. Surface missing information when it affects
the requested result or a real user decision. Strengthen the triage evaluation
to require explained harm and occurrence ratings, including honest unknowns.

## 2.1.2 — native record correlation and more selective routing

Keep distinct native tool calls distinguishable without exposing secret-shaped
identifiers. Treat older ambiguously masked records as incomplete, preserving
their original evidence. Retain verified catalogue references for continuation
and recognize the native asynchronous question format.

Give supporting-skill comparisons the actual instruction excerpt and source.
Require fit to the requested task, domain and available tools rather than a
shared word; no specialist skill is a valid result for simple work. Installation
guidance now checks hook trust in the actual host version used for the task.

## 2.1.1 — informed questions and useful risk ratings

Add an adapted 4x4 skill, taking the library to 48 skills. Four coverage areas
guide ongoing clarification without a sixteen-question ceiling. The planning,
interview and 4x4 skills share one procedure for useful questions, fair options,
current answers and existing authority.

Extend the existing review method with separate harm and occurrence ratings,
evidence status, affected scope, recovery and urgency. Unknown frequency stays
unknown. Ratings create no permission, automatic pass score or extra review.

Extend synthetic evaluations for necessary questions after sixteen decisions,
informed alternatives and evidence-based bug triage. Preserve failed host runs:
an edited file without observed plugin events does not establish plugin use.

## 2.1.0 — connected workflow and reconciled library

Review all 47 bundled skill bodies and their interaction instructions. Remove
conflicting provider defaults, forced fresh chats, question quotas, duplicate
approvals and retired paperwork. Preserve identifiable upstream licences and
make optional diagram dependencies explicit.

Connect current requests, attributed answers, assignments, outcome observations
and private tested procedures through one session API and the normal selector.
Executable checks observe the actual target; private improvements require an
observed improvement over a baseline and unseen-case checks before adoption.
Native hooks record and restore supported events; an owning application supplies
semantic associations, authority and trusted outcome checks.

Package only the active runtime and reconciled skills, retaining rollback copies
and checking dependency completeness. Expand synthetic behaviour checks to
include artifact tampering, package reuse on unseen input and source-grounded
non-code work. Local checks do not certify every optional workflow or host.

## 2.0.4 — native compaction recovery

Capture Codex post-compaction events without returning unsupported context fields.
Restore context once through a supported later hook, with an exclusive claim so
parallel tool calls do not deliver duplicate recovery text. Preserve valid native
transcript references and corrections. A real continued Codex conversation passed
manual compaction and recalled its latest decision; Claude Desktop was not yet
verified by that check.

## 2.0.3 — bounded project recall

Retrieve relevant original messages from other sessions in the same canonical
project, preserving corrections and source references without a database or model
call. Report incomplete history. Native Antigravity-to-Codex recall worked; the
first real Codex compaction test exposed a host-output incompatibility corrected
in 2.0.4. The failed evidence was retained.

## 2.0.2 — progressive delivery and coherent instructions

Keep explicit skill requests separate from provisional routing suggestions when
Jev fails. Deliver large selections progressively, without silently injecting
whole collections or losing requested methods. Preserve the original failure as
a regression case. Repair inherited instructions that required fixed providers,
fresh chats, manual read receipts or duplicate approvals.

The evaluation runner now checks its real assertion loader before invoking a
model, including Windows path handling. Local checks do not certify every skill
or replace real host and task verification.

## 2.0.1 — native Antigravity compatibility

Read both supported native transcript filenames and extract the actual human
request from the host wrapper. Keep added host metadata separate from user
decisions. Include the foundation entry instructions in the native rule package.

## 2.0.0 — adaptive foundation

Replaces the compulsory paperwork workflow with selective method delivery,
session continuity and narrow observable checks. Jev selection uses the official
SDK and a large catalogue, with explicit main-agent fallback when unavailable.
Provider choice uses supplied real capabilities and shared resource pools.

The current source and built package expose the foundation commands. Local mail
keeps its existing implementation and storage; `bgz mail` forwards to it. Historical
commands are retired; private historical records are excluded from this public source tree.

Retired from active entry points: automatic skill forging, mandatory clarity and
readiness scores, fixed councils, receipt-based completion and reply-blocking stop
loops. Existing project evidence remains historical evidence, not a release grant.

Validation covers catalogue and routing boundaries, continuity, and selected live
method scenarios. Selection quality still needs broader evaluation; overlap and
missing expertise remain possible. Native host delivery and real task effects must
be verified independently. No claim of perfect routing or zero hallucinations.

Earlier private changelogs describe the previous design and are excluded from this public tree.
Its historical enforcement claims are not promises made by this release.

