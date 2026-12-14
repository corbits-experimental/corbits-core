# @corbits-experimental/core-adapter-inference-anthropic

The `inference` port over the Anthropic Messages API, streamed.

```ts
createInferenceAnthropic({ apiKey, baseUrl?, fetch?, defaultModel?, onDelta? }): Inference
const DEFAULT_MODEL: string
```

- `apiKey`: sent as `x-api-key`; scrubbed from every Failure message and
  never recorded.
- `baseUrl`: default `https://api.anthropic.com`; requests go to
  `${baseUrl}/v1/messages`.
- `fetch`: replaces the global fetch (tests replay captured bytes through it).
- `defaultModel`: used when the request's source names no model; default
  the exported `DEFAULT_MODEL` (`claude-sonnet-5-5`).
- `onDelta`: hears each text, thinking and tool-call fragment as the
  stream delivers it; a tool call opens with its id and decoded name as its
  block starts.

`stopReason`: `end_turn`, `stop_sequence` and `pause_turn` are `end`,
`max_tokens` is `max-tokens`, `tool_use` is `tool-use`, `refusal` is
`refusal`. Usage: `input_tokens` (cached tokens already excluded),
`cache_read_input_tokens`, `cache_creation_input_tokens` and
`output_tokens`; Anthropic reports no thinking share, so `thinking` is 0.

## Failure codes

Only the normative codes (`failure.codes` in [the spec](../../../.ai/docs/spec/common/failure.md)):

| code               | when                                                                                        | retryable                            |
| ------------------ | ------------------------------------------------------------------------------------------- | ------------------------------------ |
| `rate-limited`     | 429 or a `rate_limit_error` event                                                           | yes, `retryAfterMs` from Retry-After |
| `unauthorized`     | 401, 403, or an `authentication_error`/`permission_error` event                             | no                                   |
| `context-overflow` | a 400 whose message says the prompt is too long                                             | no                                   |
| `invalid-request`  | any other 4xx, an effort budget over `maxTokens`, a tool name too long for the wire         | no                                   |
| `provider-error`   | 5xx, a network failure, a dropped or truncated stream (retryable); a malformed stream (not) | as stated                            |
| `aborted`          | the signal was aborted                                                                      | no                                   |
