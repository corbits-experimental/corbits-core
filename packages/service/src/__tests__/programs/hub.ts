import { sqlite } from "@corbits-experimental/core/sqlite";
import { hub } from "../../index.ts";
import { claim } from "./claims.ts";

const here = hub({
  stores: sqlite(process.env["DB"] ?? ":memory:"),
  erasable: true,
  operators: { front: { token: "front-secret", erase: true } },
  workers: {
    a: { token: "a-secret", serves: [claim] },
    b: { token: "b-secret", serves: [claim] },
  },
});
console.log(here.url);
await here.stopped;
