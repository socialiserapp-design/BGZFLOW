# DeepSeek (Flash, Pro)

match: deepseek
tier: small
checked: 2026-11-18
recheck: 2026-12-18

The full method for this tier is `bg-small-model-work-orders`: load it before the first order. API details are in its DeepSeek notes.

## Use for
- Flash: short, fenced builds under locked tests. Pro: longer tool chains. [official](https://api-docs.deepseek.com/updates/)
- Not for: unknown root causes, new designs, timing or recovery logic across components, more than about 3 source files, writing acceptance tests, or judging any model's work.

## Settings
- Flash is served as `deepseek-flash`. Its October update shortens runtime and output length. Pro effort: low for simple, high for daily agent work, max for complex.
- Thinking is on by default. With tools, the reasoning content must be passed back on every turn or the API returns an error.

## Order wording
- One page. Fixed parts first and byte-identical across orders, so the cache is reused.
- Paste the code and signatures it needs. Never write "go read X".
- At most 7 rules, the most important first. Exact check commands.

## Worker lines
- Edit only the allowed files until the done-means commands pass.
- If the same command fails 3 times, stop and write what failed.
- Write no verdict: only the files changed, the commands run and their real output.

## Failure modes and fixes
- Long tool chains break in thinking mode when reasoning content is not returned. Fix: a harness that returns it; short jobs. [anecdote](https://github.com/openclaw/openclaw/issues/72044)
- Malformed tool calls and invented tool names; sessions that emit a tool call and stop. Fix: time, idle and step caps in the harness; the judge decides, not the worker. [anecdote](https://lushbinary.com/blog/deepseek-v4-ai-agents-function-calling-mcp-guide/)
- The highest effort does not fix an unclear order. When it edits the same area again and again, stop and escalate. [anecdote](https://www.siliconflow.com/blog/deepseek-v4-pro-reasoning-levels)

## As reviewer
- No review evidence was found. Use it as an extra reader or to try to break a change, never as the independent review of record.
