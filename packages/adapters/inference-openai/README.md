# @corbits-experimental/core-adapter-inference-openai

The `inference` port over the OpenAI Chat Completions API (or a relay that
speaks it), streamed.

```ts
createInferenceOpenai({ apiKey, baseUrl?, fetch?, defaultModel?, onDelta? }): Inference
const DEFAULT_MODEL: string
```

- `apiKey`: sent as the bearer token; scrubbed from every Failure message
  and never recorded.
- `baseUrl`: default `https://api.openai.com/v1`; requests go to
  `${baseUrl}/chat/completions`.
- `fetch`: replaces the global fetch (tests replay captured bytes through it).
- `defaultModel`: used when the request's source names no model; default
  the exported `DEFAULT_MODEL` (`gpt-5.6-sol`).
- `onDelta`: hears each text, thinking and tool-call fragment as the
  stream delivers it; a tool call opens once its id and name have both
  arrived, argument pieces sent before them held until then, and a call a
  relay sends without an id gets one minted when the stream finishes.

`stopReason`: `stop` is `end`, `length` is `max-tokens`, `tool_calls` and
`function_call` are `tool-use`, `content_filter` (or any refusal text) is
`refusal`. Usage: `input` is `prompt_tokens` less
`prompt_tokens_details.cached_tokens`, `cacheRead` those cached tokens,
`cacheWrite` 0, `output` is `completion_tokens` (reasoning included) and
`thinking` is `completion_tokens_details.reasoning_tokens`.

## Failure codes

Only the normative codes (`failure.codes` in [the spec](../../../.ai/docs/spec/common/failure.md)):

| code               | when                                                                                    | retryable                            |
| ------------------ | --------------------------------------------------------------------------------------- | ------------------------------------ |
| `rate-limited`     | 429 or `rate_limit_exceeded`                                                            | yes, `retryAfterMs` from Retry-After |
| `unauthorized`     | 401, 403 or `invalid_api_key`                                                           | no                                   |
| `context-overflow` | a 400 for a context too long                                                            | no                                   |
| `invalid-request`  | any other 4xx, a tool name over 64 characters on the wire                               | no                                   |
| `provider-error`   | 5xx, a network failure, a dropped or truncated stream (retryable); malformed JSON (not) | as stated                            |
| `aborted`          | the signal was aborted                                                                  | no                                   |
