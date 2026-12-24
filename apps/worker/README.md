# @corbits-experimental/core-app-worker

`worker` of `@corbits-experimental/core-service` wired from environment
variables. `SIGTERM` or `SIGINT` drains: no new claims, running cycles finish or
are cut off after 30 s, as a crash would. A second one ends it at once. What the
worker carries on from is told on stderr, the same trouble once a minute.

```sh
HUB_URL=http://localhost:8080 HUB_TOKEN=ex ACCESS_ALLOW_ALL=1 \
  DIRECTORS=./examples/09-a-hub-and-workers/01-hub-and-worker.directors.ts bun apps/worker/src/main.ts
```

`DIRECTORS` is a file exporting `directors`, agents and workflows by ref, and
for the scripted model `script`, the replies it gives: text, or `tool.calls(..)`.
An earlier version of one is served from its `previous`. An example is
[examples/09-a-hub-and-workers/01-hub-and-worker.directors.ts](../../examples/09-a-hub-and-workers/01-hub-and-worker.directors.ts).

## API

`createWorkerApp(env): Promise<Working>` builds the worker from the
environment map it is given, and reads no other, as `src/main.ts` does with
`process.env`. Disposing it disposes the worker, then the adapters that own
processes or connections (`ISOLATION=subprocess` or `docker`,
`TOOLS=posix+lsp` or `mcp`, `MESSAGING=mail`). To compose a worker in
code, use `worker`.

## Environment

| variable                                                           | meaning                                                                                                                                                                                                                                |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HUB_URL`, `HUB_TOKEN`                                             | the hub's endpoint and an executor token, whose credential names the executor; required. A `ws:` or `wss:` endpoint reaches the hub over WebSocket                                                                                     |
| `HUB_CODEC`                                                        | `json` (default) or `cbor`: how each call to the hub is encoded                                                                                                                                                                        |
| `HUB_OPERATOR_URL`                                                 | the hub's `http(s):` endpoint for the messaging inbox's pushes, an operator route, when `HUB_URL` is a WebSocket one; default `HUB_URL`                                                                                                |
| `HUB_INSECURE`, `HUB_CA`, `HUB_PIN`                                | `HUB_INSECURE=1` sends the token over plain http to a hub that is not loopback, refused otherwise; `HUB_CA`, a file holding the hub's CA as PEM; `HUB_PIN`, `sha256/<base64>` of the hub certificate's key                             |
| `DIRECTORS`                                                        | file path (from the working directory) exporting `directors`, and optionally `script`, `tools` (`Tool[]`, for the names no director of the run carries code for) and `adapters` (each module's adapter by the module's name); required |
| `CONCURRENCY`                                                      | runs driven at once, default 8                                                                                                                                                                                                         |
| `INFERENCE`                                                        | `scripted` (default, the file's `script`), `anthropic` or `openai`; or several, comma-separated, each answering the sources whose `sourceId` is its name and the first the rest                                                        |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`                          | for `anthropic`; `OPENAI_API_KEY`, `OPENAI_BASE_URL` for `openai`                                                                                                                                                                      |
| `INFERENCE_MODEL`                                                  | model for a source that names none; default the adapter's `DEFAULT_MODEL`                                                                                                                                                              |
| `TOOLS`                                                            | `local` (default: the file's `tools`), `posix`, `posix+lsp`, `mail` or `mcp`                                                                                                                                                           |
| `TOOLS_WORKDIR`                                                    | the directory `posix` and `posix+lsp` work in; required for both                                                                                                                                                                       |
| `LSP_SERVERS`                                                      | for `posix+lsp`: JSON `{ "<language id>": { "command": [...] } }` (`typescript`, `python`, ...; a file's extension picks the language); required                                                                                       |
| `LSP_DIAGNOSE_AFTER`                                               | for `posix+lsp`: comma list of tools after which the file in their `path` is checked, e.g. `write_file,edit_file`                                                                                                                      |
| `MCP_SERVERS`                                                      | for `mcp`: JSON by server name, `{ "url", "headers"? }` (Streamable HTTP) or `{ "command", "args"?, "env"? }` (stdio); with several, tools are `<server>__<tool>`; required                                                            |
| `ACCESS`                                                           | `static` (default; `ACCESS_RULES`, `ACCESS_ALLOW_ALL`), `grants` (`ACCESS_GRANTS`) `cedar` (`ACCESS_POLICIES`, a file) or `openfga`                                                                                                    |
| `ACCESS_ALLOW_ALL`                                                 | `1` adds the rule `{ action: "*", resource: "*", decision: "allow" }` after `ACCESS_RULES`                                                                                                                                             |
| `OPENFGA_API_URL`, `OPENFGA_STORE_ID`                              | for `openfga`: the server and store; required                                                                                                                                                                                          |
| `OPENFGA_AUTHORIZATION_MODEL_ID`, `OPENFGA_API_TOKEN`              | for `openfga`: pin a model (default the latest) and a bearer token                                                                                                                                                                     |
| `OPENFGA_RELATION`, `OPENFGA_ASK_RELATION`                         | for `openfga`: the relation checked of `agent:<id>` on `tool:<name>` (default `can_call`), and one whose hold turns a denial into `ask`                                                                                                |
| `SECRETS`                                                          | `memory` (default, empty), `env`, `infisical` or `vault`                                                                                                                                                                               |
| `SECRETS_HANDLES`                                                  | JSON by handle: for `env` `{ "env": "<variable>", "allow": [agents] }` (the variable is read from the same map), for `infisical` and `vault` `{ "path", "key", "allow" }`                                                              |
| `INFISICAL_TOKEN`, `INFISICAL_PROJECT_ID`, `INFISICAL_ENVIRONMENT` | for `infisical`: a machine identity token, the project and environment; required                                                                                                                                                       |
| `INFISICAL_BASE_URL`                                               | for `infisical`; default `https://app.infisical.com`                                                                                                                                                                                   |
| `VAULT_ADDR`, `VAULT_TOKEN`                                        | for `vault`: the server and a token; required                                                                                                                                                                                          |
| `VAULT_MOUNT`, `VAULT_NAMESPACE`                                   | for `vault`: the KV v2 mount (default `secret`) and an optional namespace                                                                                                                                                              |
| `ISOLATION`                                                        | `inprocess` (default; its sidecars run the same tools as `local`), `subprocess` or `docker`                                                                                                                                            |
| `DOCKER_IMAGE`, `DOCKER_CPUS`, `DOCKER_MEMORY_MB`                  | for `docker`: default image `oven/bun:<this Bun>`; no CPU or memory limit unless set                                                                                                                                                   |
| `MESSAGING`                                                        | `memory` (default), `http` (`MESSAGING_WEBHOOK_URL`) or `mail`                                                                                                                                                                         |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`                            | for `mail`: the SMTP server (required), port (587) and `1`/`0` for TLS (default on for port 465)                                                                                                                                       |
| `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`                              | for `mail`: login (both or neither) and the sender address (required)                                                                                                                                                                  |
| `IMAP_HOST`, `IMAP_PORT`, `IMAP_SECURE`                            | for `mail`: polling starts only with `IMAP_HOST`; port 993, TLS default on for 993                                                                                                                                                     |
| `IMAP_USER`, `IMAP_PASS`                                           | for `mail` with `IMAP_HOST`; required                                                                                                                                                                                                  |
| `IMAP_MAILBOX`, `IMAP_POLL_MS`                                     | for `mail` with `IMAP_HOST`; default `INBOX` and 30 000                                                                                                                                                                                |

Whatever `TOOLS` is, a run's tools that carry their code run with it, and what
`TOOLS` names answers the rest.

`TOOLS=mail` sends over whichever `MESSAGING` is chosen. A received mail goes
to the hub's inbox of the run its address names after a `+`
(`agent+<runId>@example.com`, the first recipient with one); a mail without
one is reported and left unseen, so each poll reports it again.

A static policy denies what no rule matches, so one with no `ACCESS_RULES`
would refuse every request; the worker refuses to start with it unless
`ACCESS_ALLOW_ALL=1` asks for everything to be allowed.
