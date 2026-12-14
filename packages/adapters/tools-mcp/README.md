# @corbits-experimental/core-adapter-tools-mcp

The `tools` port over one or more Model Context Protocol servers, speaking
MCP's JSON-RPC itself (no SDK): one client per server over a transport
that sends a message and resolves to its answer, Streamable HTTP through
the kit's `Fetch` (JSON or event-stream answers, the `Mcp-Session-Id` and
`MCP-Protocol-Version` headers) or stdio (a child process, one JSON message
per line).

```ts
createToolsMcp({ servers, fetch? }): Tools & AsyncDisposable
```

| option    | meaning                                                                                                                    |
| --------- | -------------------------------------------------------------------------------------------------------------------------- |
| `servers` | by name: `{ url, headers? }` for HTTP, `{ command, args?, env? }` for stdio (`env` is added to this process's environment) |
| `fetch`   | for the HTTP servers; default the global fetch                                                                             |

The client speaks MCP `2025-06-18`: it sends that `protocolVersion` in
`initialize` and does not check the version a server answers (over HTTP
it sends the answered one back as `MCP-Protocol-Version`). It calls
`initialize`, then `notifications/initialized`, `tools/list` (following
`nextCursor`) and `tools/call`, and sends `notifications/cancelled` for a
stdio call that is aborted; it reads no other method and answers no
request from a server. A stdio server answers one JSON-RPC message per
line on stdout.

Each server is connected (`initialize`, then `notifications/initialized`) on
first use, and again on the use after its process exited or its session was
forgotten (an HTTP 404); the call that found it gone fails. `list` reads
every page of each server's `tools/list`; with more than one server a tool
is offered as `<server>__<tool>`. A call goes to the server whose last
listing offered its name; a name none offered lists every server again
before it is `not-found`. Disposing ends every HTTP
session and stops every process.

A tool result's content maps to `ResultContent`: text alone becomes a
string; otherwise `text` is a text block, `image` and `audio` blocks keep
their base64 data, an embedded text `resource` is its text, a binary one a
`document` titled by its URI, and a `resource_link` a `document` by URL.
`structuredContent` goes to `detail`, for the application.

## Failures

A result the server flags `isError` is an error result coded `tool-error`.
A server that cannot be reached or answers with a JSON-RPC error is an
error result with its message for `run`, and a `provider-error` Failure
(retryable when unreachable) for `list`; refusing statuses are classified as
for any remote service (`unauthorized`, `rate-limited`, `invalid-request`).
Header values never appear in a message.
