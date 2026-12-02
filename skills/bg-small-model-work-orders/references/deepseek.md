# DeepSeek notes (from DeepSeek's documentation, read 18 Nov 2026)

Check the [models and prices page](https://api-docs.deepseek.com/quick_start/pricing) and [changelog](https://api-docs.deepseek.com/updates) before relying on these; names and prices change.

- **Models**: `deepseek-flash` (V4.1-Flash-1017; vision listed as supported) and `deepseek-v4-pro` (no vision). Both 1M context, up to 384K output, tool calls, JSON output. `deepseek-v4-flash` is a retired alias routed to flash.
- **Price shape**: input cache hit is about 50 times cheaper than a miss; output costs about 4 times a cache-miss input. Peak hours (01:00–04:00 and 06:00–10:00 UTC, weekdays) cost double.
- **Thinking**: on by default at effort `high`; levels low, high, max. `temperature`, `presence_penalty` and `frequency_penalty` are accepted but do nothing in thinking mode. The coding temperature advice (0.0) applies only with thinking off. Whether effort changes our fault types is not established; measure before changing it.
- **Tools with thinking**: pass the whole assistant message, including `reasoning_content`, back on every later request, or the API returns 400.
- **Strict tool schemas** (beta): `/beta` base URL, `strict: true` on every function, all properties required, `additionalProperties: false`; no `minLength`, `maxLength`, `minItems`, `maxItems`.
- **Caching**: automatic, best effort, full match of a cached prefix unit. Keep the fixed part of the order identical and first; check `prompt_cache_hit_tokens` in usage.
- **Long context**: 1M tokens of window is not 1M tokens of reliable attention. Keep orders short.
- **opencode route**: `steps` caps model steps; edit permissions are path rules where the last match wins; set temperature on the provider or model, not on the agent; the shell still has the user's file access, so protect tests on disk.
- **Vision**: flash is listed as vision-capable, but a flash look at its own screenshots is a same-family check and does not count as proof.
