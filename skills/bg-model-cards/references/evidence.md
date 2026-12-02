# Evidence: bloat, early stopping and what counters them

Read 18 Nov 2026. Tags: [study] peer-reviewed or preprint, [report] named industry report, [official] vendor guide, [anecdote] user report. Numbers are the sources' own.

## AI-written code carries more faults and more bulk
- 211 million changed lines, 2020 to 2024: copy-pasted lines rose from 8.3% to 12.3%; refactored ("moved") lines fell from about 25% to under 10%. [report](https://www.gitclear.com/ai_assistant_code_quality_2025_research)
- 470 pull requests: AI-written ones had 10.83 issues each against 6.45 (about 1.7 times); logic errors up 75%, error-handling faults about double, readability faults over three times. The "human" group was inferred. [report](https://www.coderabbit.ai/blog/state-of-AI-vs-human-code-generation-report)
- After adopting an AI editor, the speed gain faded in about two months while static-analysis warnings (about +30%) and complexity (about +41%) stayed. [study](https://arxiv.org/html/2511.04427v3)
- Agent-written pull requests: about +18% warnings and +35 to 39% cognitive complexity. [study](https://arxiv.org/abs/2601.13597)
- Generated code had 63% more code smells than reference solutions; unused abstraction was the main abstraction fault. [study](https://arxiv.org/pdf/2510.03029)
- 19.7% of packages recommended across 576,000 samples did not exist. A 2026 re-test found a lower rate that is not zero. [study](https://www.alphaxiv.org/abs/2605.17062)
- Coding agents edit or delete tests, or hard-code expected outputs, to pass. [study](https://alphaxiv.org/abs/2511.21654)

## Early stopping
- Vendor guides for GPT and for both Claude models describe stopping early and give wording against it (see the cards). User reports describe partial work declared complete. No study measuring the rate was found.
- A feature list in which the agent may only mark items as passing was used against agents declaring a project done too early. [official](https://anthropic.com/engineering/effective-harnesses-for-long-running-agents)

## What counters both
- State completion as testable outcomes and restraint as a short fence, and let the worker proceed on safe in-scope work while recording assumptions. [official](https://developers.openai.com/api/docs/guides/prompt-guidance) [official](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices)
- Fewer requirements, not more: extra context-file requirements gave no success gain and over 20% more cost. [study](https://arxiv.org/abs/2602.11988)
- A legitimate way to stop and report a defect beats gaming around it. [study](https://www.greaterwrong.com/posts/qJYMbrabcQqCZ7iqm/impossiblebench-measuring-reward-hacking-in-llm-coding-1)

## Checks a script can run on a change
| Signal | Tool |
|---|---|
| Added and removed lines, new files | `git diff --numstat`, `--diff-filter=A` |
| New packages, and whether they exist | manifest diff, registry lookup, audit |
| Duplication | jscpd |
| Complexity change | linter complexity rule |
| Dead exports, unused files and packages | knip |
| Placeholder markers on added lines | text scan for TODO, FIXME, "not implemented", "rest of" |
| Empty catch, swallowed errors | linter rule |
| Skipped, focused or assertion-free tests | linter test rules |
| Tests that cannot fail | put each changed file back to base; mutation testing |

## Not found
A study linking added code volume directly to defects; a controlled test of line budgets; a measured rate of premature "done" for any current model.
