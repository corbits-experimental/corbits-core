import { Failed, tool, type, workflow, type Flow } from "../../../index.ts";

export const Order = type({
  id: "string",
  lines: type({ sku: "string", qty: "number", cents: "number" }).array(),
});
type Order = typeof Order.infer;
export const world = {
  log: [] as string[],
  price: 900,
  cardDown: 0,
  noCourier: false,
};
const did = (what: string) => void world.log.push(what);

export const reserve = tool({
  name: "reserve",
  input: type({ order: "string", sku: "string", qty: "number" }),
  idempotent: true,
  run: ({ sku }) => {
    did(`reserve ${sku}`);
    return { sku };
  },
});
export const release = tool({
  name: "release",
  input: type({ order: "string", sku: "string" }),
  idempotent: true,
  run: ({ sku }) => did(`release ${sku}`),
});
export const charge = tool({
  name: "charge",
  input: type({ order: "string", cents: "number" }),
  idempotent: true,
  run: ({ cents }) => {
    if (world.cardDown-- > 0)
      throw new Failed({
        code: "network",
        message: "the card network is down",
      });
    did(`charge ${cents}`);
    return { chargeId: `ch_${cents}` };
  },
});
export const refund = tool({
  name: "refund",
  input: type({ "charge?": { chargeId: "string" } }),
  idempotent: true,
  run: ({ charge: paid }) => did(`refund ${paid?.chargeId}`),
});
export const quote = tool({
  name: "quote",
  input: type({ budget: "number" }),
  run: ({ budget }) => ({ budget, price: world.price }),
});
export const book = tool({
  name: "book",
  input: type({ order: "string", price: "number" }),
  run: ({ order }) => {
    if (world.noCourier)
      throw new Failed({ code: "no-courier", message: "nobody drives today" });
    return `t-${order}`;
  },
});

// --- the heart

export const shipping = workflow({
  name: "shipping",
  version: "1",
  input: type({ order: "string", price: "number" }),
  uses: [book],
  *run(flow, job) {
    return { tracking: yield* flow.call(book, job) };
  },
});

function* courier(flow: Flow) {
  for (let budget = 500; budget <= 1100; budget += 200) {
    const { price } = yield* flow.call(quote, { budget });
    if (price <= budget) return price;
  }
  throw new Failed({
    code: "no-courier",
    message: "every courier costs too much",
  });
}

export const order = workflow({
  name: "order",
  version: "1",
  input: Order,
  uses: [quote, reserve, release, charge, refund, shipping],
  *run(flow, { id, lines }) {
    const cents = lines.reduce((sum, l) => sum + l.qty * l.cents, 0);
    if (cents > 10_000)
      yield* flow.approve("manager", { id, cents }, { timeout: "24h" });
    const price = yield* courier(flow);
    yield* flow.all(
      lines.map(({ sku, qty }) =>
        flow.call(
          reserve,
          { order: id, sku, qty },
          { undo: () => flow.call(release, { order: id, sku }) },
        ),
      ),
      { concurrency: 2 },
    );
    const { chargeId } = yield* flow.call(
      charge,
      { order: id, cents },
      {
        retry: { attempts: 3, backoff: "10s" },
        undo: (paid) => flow.call(refund, { charge: paid }),
      },
    );
    const { tracking } = yield* flow.child(shipping, { order: id, price });
    return { chargeId, tracking };
  },
});
