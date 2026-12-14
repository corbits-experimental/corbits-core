# @corbits-experimental/core-app-hub

The hub ([spec](../../.ai/docs/spec/roles/hub.md)) wired to adapters for its four ports (log store, lease,
inbox, blob store), each chosen by environment, and served with `Bun.serve`. It holds
no state of its own: every answer is a fold of a run's log.

```sh
HUB_TOKENS='{"operator":[{"id":"op","token":"op"}],"executor":[{"id":"ex","token":"ex","serves":["*"]}]}' bun run start
```

## API

`createHubApp(env): Promise<Hub>` builds the hub from the environment map
it is given, and reads no other; disposing it disposes the hub, then closes
the sqlite database and postgres client it opened. An operator's id is
recorded as who started a run, sent an input or answered a gate; an
executor's names it on every event it appends. To compose a hub in code, use `createHub` with store adapters
of your own.

`src/main.ts` holds it with `await using`, serves it with a 60 s idle
timeout, so long polls and event streams survive, and on `SIGTERM` stops the
server, then disposes the app.

## Environment

| variable       | meaning                                                                                                                                                                                                                                                                                                                                                          |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HUB_TOKENS`   | the hub's credentials as JSON, `{ operator, executor? }` as `createHub` takes them: each a row with an `id` and a `token` or its `sha256`, an operator's with the `scope` it is held to and `erase: true` when it may erase and delete runs, an executor's with the `serves` it runs and the `spawns` and `scope` it is held to; at least one operator; required |
| `LOG_STORE`    | `memory` (default), `jsonl`, `sqlite` or `postgres`                                                                                                                                                                                                                                                                                                              |
| `LEASE`        | `memory`, `fs`, `sqlite` or `postgres`; default: `LOG_STORE`'s family                                                                                                                                                                                                                                                                                            |
| `INBOX`        | `memory`, `fs`, `sqlite` or `postgres`; default: `LOG_STORE`'s family                                                                                                                                                                                                                                                                                            |
| `BLOBS`        | `memory`, `fs`, `sqlite` or `postgres`; default: `LOG_STORE`'s family, so a durable log keeps its bytes durably                                                                                                                                                                                                                                                  |
| `DATA_DIR`     | directory for `jsonl` and `fs`                                                                                                                                                                                                                                                                                                                                   |
| `SQLITE_PATH`  | database file for `sqlite`; its directory is created                                                                                                                                                                                                                                                                                                             |
| `DATABASE_URL` | connection URL for `postgres`                                                                                                                                                                                                                                                                                                                                    |
| `WS_PORT`      | when set, the port the binding is also served on over WebSocket, on every interface; the operator API stays on `PORT`                                                                                                                                                                                                                                            |
| `PORT`         | listening port, default 8080 (`main.ts` only)                                                                                                                                                                                                                                                                                                                    |

The four mix freely: a log store fences on the leases it is sent and
never reads lease storage. The ports that pick `sqlite`
share one database (in WAL mode) and those that pick `postgres` one client,
each opened only if some port picks it and closed with the app.
