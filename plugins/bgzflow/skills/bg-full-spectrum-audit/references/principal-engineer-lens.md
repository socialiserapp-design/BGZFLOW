# 10x Principal Engineer & Software Designer Lens

An audit that lists 4,000 files and 7,000 regex warnings is an **inventory**, not an **architecture review**. A 10x engineer reads the actual system and answers four questions clearly:

1. **What actually runs in production vs what the repo pretends runs?**
   - Trace the build/deploy scripts (`package.json`, `release/`, `Dockerfile`, CI) FIRST. If build scripts rewrite paths or patch files on deploy, report that at the top: repo code ≠ live code.
   - Separate live deployed entry points from dead/never-imported code.

2. **What are the 3–5 root architectural diseases causing 80% of bugs?**
   Check every core subsystem against five hard engineering criteria:
   - **God files & mixed responsibilities:** Files >= 600 lines (critical >= 2,000) or functions >= 120 lines combining routing, business logic, DB writes, and external API calls. Splitting a god file into folders does NOTHING unless dependencies actually stop reaching across boundaries.
   - **Deep modules vs shallow pass-throughs** (see `codebase-design`): A good module hides deep complexity behind a tiny, stable front door. A bad module is a thin wrapper that leaks internal types/tables to callers and forces 15 files to change for one feature.
   - **Single authoritative writer per state / DB table:** If two features directly `INSERT`/`UPDATE`/`DELETE` the same table (e.g., `credits`, `posts`, `sessions`), bugs and race conditions are guaranteed. Name the one module that should own writes.
   - **Connascence & coupling:** Flag magic string couplings, copied pricing/status rules across files, cross-package relative imports, and duplicate engines (two FFmpeg/Chromium/AI wrappers doing one job).
   - **Deterministic vs AI split & unasked rules:** Use deterministic code for exact state, billing, schema, and routing; use AI for semantic judgment/generation. Flag every silent fallback, hardcoded-off flag, or unasked-for rule/cap/filter that breaks user outcomes.

3. **The Deletion Test (before proposing ANY new code):**
   For every tangled subsystem, ask:
   - What code, scripts, duplicate engines, or dead wrappers should be **deleted outright**?
   - Does an existing built-in capability or proven open-source library replace 500 lines of custom plumbing?
   - What is the **smallest clean box diagram** (one job, one front door, one state owner per box)?

4. **Strangler-Fig Untangle Plan (not a big-bang rewrite):**
   Order fixes by real customer risk and dependency order:
   - **Move 0:** Live money/security/data-loss hotfixes + truthful baselines.
   - **Move 1:** Make repo == deployed artifact (delete build-time patching) so fixes stop getting silently overwritten.
   - **Move 2..N:** Extract one clean box at a time out of the god file into its own folder behind one public interface, delete the old path in the same slice, and prove it on the real live customer journey (never mock-only unit tests).

## Verbatim Read-Proof Standard
- Never summarize code you did not read. Never truncate source lines before reading.
- When proving a root cause, paste 3–8 verbatim lines inside a fenced block whose first line is `// path/to/file.ts:line` — `bgz audit validate` mechanically verifies these lines exist on disk.
