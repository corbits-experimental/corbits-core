# Interchange reboot: implementation plan

Source: "Proposal: Interchange improvements" (Notion). A new repository
that replaces `faremeter/interchange`; what it is and the rules for
changing it are in [README.md](../../README.md) and [AGENTS.md](AGENTS.md).

## Decisions

All seven are decided. The admin UI and `hub-client` are dropped: the hub
exposes a projection API and nothing in this repo renders it.

| # | Decision | Recommendation | Why |
|---|---|---|---|
| D1 | Greenfield repo or refactor in place | **Greenfield** (decided). New repo, upstream added as a git remote so leaf code can be cherry-picked with history. | Upstream landed 8 commits on 2026-11-24 alone; a long-lived refactor branch would spend most of its life merging. The proposal deletes ~85% of the code, so there is little to keep in place. |
| D2 | Own executor or Temporal/Hatchet | **Own executor** (decided) as the reference implementation, a few k lines. Define the lease and log-store ports so a Temporal or Hatchet adapter can implement them later. | The executor is the thing the protocol defines; outsourcing it before it exists means designing the protocol around a vendor. The ports keep the door open. |
| D3 | Log store | **Three adapters from the start: JSONL, SQLite, Postgres** (decided). No git store. | Three stores behind one port are the proof the port is real; git-as-log was special treatment and goes with storage-isogit and pack-messaging. |
| D4 | Policy engine | **Port `@intx/authz` as the first adapter (899 lines); add a Cedar adapter second to prove the port** (decided). | Cheap to keep, and a second adapter is the proof that the port is real. |
| D5 | Secrets | **Handles in the log, sealed delivery to sidecars** (decided). Secrets port: resolve, seal, rotate; isolation port: deliver. Adapters: env, Infisical. | Designed in the review session; keeps plaintext out of the log and the executor. |
| D6 | Messaging | **One messaging port, two adapters as the proof.** Default is `messaging-http`: JSON messages in over a webhook or WebSocket, out over HTTP, no envelope format of its own. Mail (`messaging-mail`, absorbing mime and mail-memory) is the second adapter. The mailbox index becomes a projection. | A message between agents or from a person is a JSON event; mail is one way to carry it, not the model. An HTTP default has no encoding, signing or threading rules to learn, and is what Builder and any UI already speak. NATS or Redis Streams can be a third adapter if fan-out is ever needed. |
| D7 | Builder compatibility | **New major. Builder migrates after Phase 5, as its own project** (decided). Builder stays pinned to the vendored revision until then. | Builder's AGENTS.md says vendor is append-only; a rewrite cannot land there incrementally. |

## Status

The protocol, the reference executor, the SDK (`@corbits-experimental/core`), the hub and its
client, `@corbits-experimental/core-service`, the adapters and both apps are built; the documents
named in [README.md](../../README.md) describe them, and `bun run loc` prints their
size. A budget of about 30,000 production lines was set here once; 0.48.0 was
already over it, with about 37,600. Three audit-and-fix
rounds come before any tag; `v1.0.0-protocol.1` is cut when the owner cuts
it. Builder's migration (D7) is its own project and may not shape anything
here.
