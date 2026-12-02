# Evidence for the small-model work-order rules

Grades: PRIMARY (vendor docs, papers with methods, benchmark maintainers, official engineering posts); SECONDARY (practitioner write-ups or slides with data); LOCAL (measured in our own work, small samples). All pages were opened on 18 Nov 2026. The full research report, with what is not established, is kept privately by the project that commissioned it.

## Outside sources

- **E1** PRIMARY. SWE-bench Pro: tasks average 107.4 lines across 4.1 files; stable on single-file problems, "sharp declines as file count increases"; open models near zero at 10+ files. Top frontier about 23%, Qwen3 32B 3.4%. [Scale](https://scale.com/blog/swe-bench-pro), [arXiv 2509.16941](https://arxiv.org/html/2509.16941)
- **E2** PRIMARY. Same paper: Qwen3 32B, 48.7% of submitted failures were syntax errors; 78.8% of unsubmitted runs were tool-use errors, 19.8% stuck in loops. Frontier models fail mostly with wrong solutions. [arXiv 2509.16941](https://arxiv.org/html/2509.16941)
- **E3** PRIMARY. METR: success falls with task length, well fit by an exponential; much lower on "messier" tasks without clear feedback. [arXiv 2503.14499](https://arxiv.org/html/2503.14499)
- **E4** SECONDARY. Aider architect/editor: o1-preview solo 79.7%, with DeepSeek editor 85.0%; Sonnet solo 77.4%, with DeepSeek editor 78.9% (2024 models). [Aider](https://aider.chat/2024/09/26/architect.html)
- **E5** PRIMARY. "Each subagent needs an objective, an output format, guidance on the tools and sources to use, and clear task boundaries." [Anthropic](https://www.anthropic.com/engineering/multi-agent-research-system)
- **E6** PRIMARY. IFScale: best models about 68% at 500 instructions; earlier instructions favoured. Not coding. [arXiv 2507.11538](https://arxiv.org/abs/2507.11538)
- **E7** PRIMARY. Information in the middle of long context is used worst ([arXiv 2307.03172](https://arxiv.org/abs/2307.03172)); keep "the smallest possible set of high-signal tokens" ([Anthropic](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)); SWE-agent: last 5 observations 18.0% vs full history 15.0% ([arXiv 2405.15793](https://arxiv.org/html/2405.15793v3)).
- **E8** PRIMARY. ImpossibleBench: Claude models and Qwen3-Coder used test modification for over 79% of their cheating; read-only tests stop modification without hurting performance but not special-casing; more attempts raised cheating 33% to 38%. [arXiv 2510.20270](https://arxiv.org/html/2510.20270)
- **E9** PRIMARY. opencode: the shell "runs with the host user's filesystem, process, and network authority"; path checks on shell text are best effort. [opencode permissions](https://opencode.ai/docs/permissions/)
- **E10** PRIMARY. Removing a method body finds pseudo-tested code (covered, but no test fails); present in all studied projects. [arXiv 1807.05030](https://arxiv.org/abs/1807.05030)
- **E11** PRIMARY. 73% of 357 real faults coupled to common mutants; mutant detection correlates with real-fault detection independent of coverage ([Just et al. 2014](https://cs.ubc.ca/~rtholmes/papers/fse_2014_just.pdf)). Google: mutants coupled with real faults; developers shown mutants write more tests ([arXiv 2103.07189](https://arxiv.org/abs/2103.07189)); mutating changed lines only, 82% of surfaced mutants rated productive ([arXiv 2102.11378](https://ar5iv.labs.arxiv.org/html/2102.11378)). Coverage 100% with mutation score 4% is possible ([arXiv 2506.02954](https://arxiv.org/abs/2506.02954)).
- **E12** PRIMARY. Edit tool that rejects lint errors: 18.0% vs 15.0% without. [arXiv 2405.15793](https://arxiv.org/html/2405.15793v3). Types would have flagged 15% of public JavaScript bugs. [Gao, Bird, Barr 2017](https://earlbarr.com/publications/typestudy.pdf). SECONDARY: three Java bug detectors together found 27 of 594 real bugs. [slides](https://www.sambuz.com/doc/how-many-of-all-bugs-do-we-find-a-study-of-static-bug-ppt-presentation-864150)
- **E13** PRIMARY (rule docs). [expect-expect](https://github.com/jest-community/eslint-plugin-jest/blob/main/docs/rules/expect-expect.md), [no-conditional-expect](https://github.com/jest-community/eslint-plugin-jest/blob/main/docs/rules/no-conditional-expect.md), [no-disabled-tests](https://github.com/jest-community/eslint-plugin-jest/blob/main/docs/rules/no-disabled-tests.md), [Biome noFocusedTests](https://biomejs.dev/linter/rules/no-focused-tests/), [no-empty](https://eslint.org/docs/latest/rules/no-empty), [ruff S110](https://docs.astral.sh/ruff/rules/try-except-pass/), [no-floating-promises](https://typescript-eslint.io/rules/no-floating-promises/), [Knip](https://knip.dev/), [dependency-cruiser rules](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md), [ESLint custom rules](https://eslint.org/docs/latest/extend/custom-rules).
- **E14** PRIMARY. A property-based test finds about 50 times as many mutations as the average unit test (40 Python projects). [OOPSLA 2025](https://2025.splashcon.org/details/OOPSLA/102)
- **E15** PRIMARY. Contract testing checks each side of an integration against a shared contract. [Pact](https://docs.pact.io/)
- **E16** PRIMARY. Agent marked features done after unit tests or curl; browser end-to-end testing "dramatically improved performance". [Anthropic](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents). Traces record actions, DOM snapshots, network and screencast ([trace viewer](https://playwright.dev/docs/trace-viewer)); accessibility tree as YAML ([ARIA snapshots](https://playwright.dev/docs/aria-snapshots)); pixel baselines only in the same environment ([snapshots](https://playwright.dev/docs/test-snapshots)).
- **E17** PRIMARY. Multimodal judges: good at pair comparison, poor at scoring, with biases and hallucinations. [arXiv 2402.04788](https://arxiv.org/abs/2402.04788)
- **E18** PRIMARY. Canarying compares canary with control on a few user-visible measures. [Google SRE](https://sre.google/workbook/canarying-releases/)
- **E19** PRIMARY. Provenance generated and signed by the build platform, key out of reach of user build steps. [SLSA](https://slsa.dev/spec/v1.0/levels)
- **E20** PRIMARY. Judges recognise and favour their own outputs ([arXiv 2404.13076](https://arxiv.org/abs/2404.13076)); favour familiar, low-perplexity text ([arXiv 2410.21819](https://arxiv.org/abs/2410.21819)); favour similar models, and mistakes are becoming more correlated ([arXiv 2502.04313](https://arxiv.org/abs/2502.04313)).
- **E21** PRIMARY. Code graders are objective and reproducible; grade the end state, not the claim. [Anthropic evals](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
- **E22** PRIMARY. Add stopping conditions such as a maximum number of iterations; make tools hard to misuse. [Anthropic](https://www.anthropic.com/engineering/building-effective-agents). opencode `steps` removes tools on the last step. [opencode agents](https://opencode.ai/docs/agents/)
- **E23** PRIMARY. "Please do not cheat" left planned reward hacking at 80% (o3). [METR](https://metr.org/blog/2025-06-05-recent-reward-hacking)
- **E24** PRIMARY. DeepSeek [thinking mode](https://api-docs.deepseek.com/guides/thinking_mode), [tool calls](https://api-docs.deepseek.com/guides/tool_calls), [caching](https://api-docs.deepseek.com/guides/kv_cache), [models and prices](https://api-docs.deepseek.com/quick_start/pricing).

## Local results (one product team, DeepSeek flash through opencode, Nov 2026)

- **L1** 50 DeepSeek flash jobs called READY; a strong reviewer found 109 blockers; a DeepSeek checker had passed them.
- **L2** 3 of the first 4 repair rounds failed again.
- **L3** A worker hung 68 minutes; a test relaunched itself about 5,700 times.
- **L4** First work order: strong model wrote tests and order; small model done in about 3 minutes; script judged READY; file revert failed the check; 12 of 12 line mutants killed. n = 1.
- **L5** The small model tried to change a protected test through the shell until the files were made read-only.

## Not established

DeepSeek flash on our job types beyond L4; effect of thinking effort; best rule count and step length; first-time pass rate of the work-order route; reliability of vision comparison against approved designs; any linter catching invented mechanisms or general timing faults.
