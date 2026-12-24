# @corbits-experimental/core-service

Runs the agents and workflows of `@corbits-experimental/core` in several
processes. A **hub** keeps the runs and hands out work, **workers** do the
work, and your server **connects** to the hub to start runs and answer their
questions.

```sh
bun add @corbits-experimental/core @corbits-experimental/core-service
```

All three are in one program here. Usually each is a program of its own.

```ts
import { memory, tool, type, workflow } from "@corbits-experimental/core";
import { connect, hub, worker } from "@corbits-experimental/core-service";

const charge = tool({
  name: "charge",
  input: type({ order: "string", cents: "number" }),
  run: ({ order, cents }) => ({ chargeId: `ch_${order}_${cents}` }),
});
const order = workflow({
  name: "order",
  version: "1",
  input: type({ id: "string", cents: "number" }),
  uses: [charge],
  *run(flow, { id, cents }) {
    if (cents > 10_000) yield* flow.approve("manager", { id, cents });
    return yield* flow.call(charge, { order: id, cents });
  },
});

await using here = hub({
  stores: memory(),
  operators: { server: { token: "server-secret" } },
  workers: { a: { token: "a-secret", serves: [order] } },
});
await using working = worker({
  hub: here.url,
  token: "a-secret",
  uses: [order],
});

const app = connect({ hub: here.url, token: "server-secret" });
const run = await app.start(order, { id: "A", cents: 20_000 });
await (await run.gate("manager")).approve();
console.log(await run.output());
// -> { chargeId: "ch_A_20000" }
```

- `hub({ stores, operators, workers })` serves over HTTP, on this machine only
  unless `hostname` says otherwise. `memory()` forgets everything when the hub
  stops; `sqlite(file)` of `core/sqlite` keeps it.
- `worker({ hub, token, uses })` works on runs of what it `uses`. When a worker
  dies, another takes its runs once the lease has run out, after 30 seconds
  unless you say otherwise.
- `connect({ hub, token })` has the calls a runtime has. Its `operator` is the
  hub's client itself.

The tokens come from your secrets. What each of the three does when something
is missing or cannot be reached is in part 14 of the guide,
[`GUIDE.md`](../sdk/GUIDE.md#14-several-processes), which comes with
`@corbits-experimental/core`.

`@corbits-experimental/core-hub` and `@corbits-experimental/core-client` are
underneath, for a hub or a client of your own.
