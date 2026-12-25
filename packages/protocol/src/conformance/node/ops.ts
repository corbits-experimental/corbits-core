import { acceptInput } from "../../internal/transition/accept.ts";
import { forkRun, type ForkRequest } from "../../internal/node/fork.ts";
import type { RunId } from "../../internal/shapes/ids.ts";
import { serveDuties, stateOf } from "../../internal/node/node.ts";
import { pushInput } from "../../internal/node/push-input.ts";
import { settleUnserved } from "../../internal/node/settle-unserved.ts";
import { startRun, type StartDuty } from "../../internal/node/start.ts";
import { REMOVE_OPS } from "./remove-ops.ts";
import type { NodeOp, NodeSettings } from "./world.ts";

// The node's operations as a node conversation calls them, by name, each over a JSON request, answering what
// the reference's function answers; and the fault wrapper's, which arm it.
// Another language's testee maps the same names onto its own node.

type Request = Record<string, unknown>;

const runOf = (req: Request): RunId => String(req["runId"]) as RunId;

const by = (req: Request): { principal?: string } =>
  typeof req["principal"] === "string" ? { principal: req["principal"] } : {};

const done = (): Promise<null> => Promise.resolve(null);

// What a settled run's events owe is served by its own row, not here.
const noDuties = (): Promise<void> => Promise.resolve();

// `{ call, nth? }`: the nth call (from 1) the node makes by that name.
const armed = (req: Request): [string, number] => [
  String(req["call"]),
  typeof req["nth"] === "number" ? req["nth"] : 1,
];

const FAULT_OPS: Readonly<Record<string, NodeOp>> = {
  "faults.fail": (world, req) => {
    world.faults.fail(...armed(req));
    return done();
  },
  "faults.hold": (world, req) => {
    world.faults.hold(...armed(req));
    return done();
  },
  "faults.reached": async (world, req) => {
    await world.faults.reached(String(req["call"]));
    return null;
  },
  "faults.calls": (world) => Promise.resolve(world.faults.calls()),
  "faults.go": (world, req) => {
    world.faults.go(String(req["call"]));
    return done();
  },
};

export const NODE_OPS: Readonly<Record<string, NodeOp>> = {
  ...FAULT_OPS,
  ...REMOVE_OPS,
  "node.configure": (world, req) => {
    world.configure(req as NodeSettings);
    return done();
  },
  "node.start": (world, req, signal) =>
    startRun(world.node, req as unknown as StartDuty, signal),
  "node.fork": (world, req, signal) =>
    forkRun(world.node, req as unknown as ForkRequest, signal),
  "node.push-input": (world, req, signal) =>
    pushInput(world.node, runOf(req), (s) => acceptInput(s, req["input"]), {
      ...by(req),
      signal,
    }),
  "node.serve-duties": async (world, req, signal) => {
    const { node } = world;
    const state = await stateOf(node, runOf(req), signal);
    const at = req["now"];
    const now = typeof at === "string" ? new Date(Date.parse(at)) : undefined;
    return serveDuties(state, node, signal, now);
  },
  "node.settle": async (world, req, signal) => {
    const { node } = world;
    const state = await stateOf(node, runOf(req), signal);
    return settleUnserved(node, state, undefined, noDuties, signal);
  },
};
