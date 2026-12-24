import { expect, test } from "bun:test";
import {
  defineModule,
  Failure,
  InboundMessage,
  timerInput,
  type Director,
} from "@corbits-experimental/core-protocol";
import {
  compute,
  defineWorkflow,
  literal,
  map,
  receive,
  wait,
  wasm,
} from "../internal/lower.ts";
import { library, TRAP } from "./wasm-fixtures.ts";
import { post } from "./workflow-fixtures.ts";
import { running } from "./workflow-running.ts";

const receiving = (director: Director) => running(director, null, [post]);

const letter = (id: string, subject: string) =>
  post.inputs.letter({ subject }, { id });

test("a `receive` step's `step.completed` records the input it took as `inputId`, its data the step's output; an input that arrives is taken by one step, the first running `receive` of its kind, in step-id order, whose `where` takes it [step.takes-input][sdk.module.receive.order][sdk.module.receive.arrives][sdk.module.receive.replay]", () => {
  const run = receiving(
    defineWorkflow({
      id: "letters",
      steps: {
        invoice: receive(post.inputs.letter, {
          where: (l) => l.subject === "invoice",
        }),
        first: receive(post.inputs.letter),
        second: receive(post.inputs.letter),
      },
    }),
  );
  run.input(letter("a", "hello"));
  run.input(letter("b", "again"));
  run.input(letter("c", "invoice"));
  const steps = run.state().steps;
  expect([
    steps.first?.inputId,
    steps.invoice?.inputId,
    steps.second?.inputId,
  ]).toEqual(["post:a", "post:c", "post:b"]);
  expect(steps.first?.output).toEqual({ ref: 'json:{"subject":"hello"}' });
});

test("a step that starts takes the first input, in log order, that no step has taken, however early it came: two steps started together share out what had arrived in their order [sdk.module.receive.started]", () => {
  const run = receiving(
    defineWorkflow({
      id: "letters",
      steps: {
        sorted: wait({ forMs: 1000 }),
        first: receive(post.inputs.letter, { after: ["sorted"] }),
        second: receive(post.inputs.letter, { after: ["sorted"] }),
      },
    }),
  );
  run.input(letter("a", "one"));
  run.input(letter("b", "two"));
  expect(Object.keys(run.state().steps)).toEqual(["sorted"]);
  run.input(timerInput("wait-sorted"));
  const steps = run.state().steps;
  expect([steps.first?.inputId, steps.second?.inputId]).toEqual([
    "post:a",
    "post:b",
  ]);
});

const meant = (subject: string) =>
  receive(post.inputs.letter, {
    input: literal(subject),
    where: (l, wanted: string) => l.subject === wanted,
  });

test("`receive(moduleInput, { input, where })` waits for one of the module's inputs, `moduleInput` its handle; it has no default input, and `where(data, input)` is asked with the data that came and the step's own `input`, so each step takes the letter meant for it [sdk.module.receive][sdk.module.receive.input]", () => {
  const run = receiving(
    defineWorkflow({
      id: "letters",
      steps: { invoice: meant("invoice"), receipt: meant("receipt") },
    }),
  );
  run.input(letter("a", "receipt"));
  run.input(letter("b", "invoice"));
  const steps = run.state().steps;
  expect([steps.invoice?.inputId, steps.receipt?.inputId]).toEqual([
    "post:b",
    "post:a",
  ]);
});

test("a `where` that throws fails its receive step with code `receive-function`, and the input goes on to the next step [sdk.module.receive.where-throws]", () => {
  const run = receiving(
    defineWorkflow({
      id: "letters",
      steps: {
        picky: receive(post.inputs.letter, {
          where: () => {
            throw new Error("no");
          },
        }),
        rest: receive(post.inputs.letter),
      },
    }),
  );
  run.input(letter("a", "hello"));
  const steps = run.state().steps;
  expect([steps.picky?.phase, steps.picky?.error]).toEqual([
    "failed",
    { message: "step picky: where threw: no", code: "receive-function" },
  ]);
  expect(steps.rest?.inputId).toBe("post:a");
});

test("when a `receive` step starts it takes the first input of its kind the run already holds that its `where` takes [sdk.module.receive.started]", () => {
  const run = receiving(
    defineWorkflow({
      id: "letters",
      steps: {
        sorted: wait({ forMs: 1000 }),
        second: receive(post.inputs.letter, {
          after: ["sorted"],
          where: (l) => l.subject === "two",
        }),
      },
    }),
  );
  for (const id of ["one", "two", "three"]) run.input(letter(id, id));
  run.input(timerInput("wait-sorted"));
  expect(run.state().steps.second?.inputId).toBe("post:two");
});

const awaited = (stepId: string, kind = "awaited"): string =>
  `signal.${kind} {"stepId":"${stepId}","signalName":"input.post:letter"}`;

test('until an input arrives a `receive` step awaits a signal named for the input\'s kind, `signal.awaited { stepId, signalName: "input.<module>:<name>" }`, abandoned with `signal.abandoned` once the step completes or fails [sdk.module.receive.awaits]', () => {
  const run = receiving(
    defineWorkflow({
      id: "letters",
      steps: {
        first: receive(post.inputs.letter),
        picky: receive(post.inputs.letter, {
          after: ["first"],
          where: () => {
            throw new Error("no");
          },
        }),
      },
    }),
  );
  const signals = (): string[] =>
    run.since(2).filter((line) => line.startsWith("signal."));
  expect(signals()).toEqual([awaited("first")]);
  run.input(letter("a", "hello"));
  expect(signals().slice(1)).toEqual([
    awaited("first", "abandoned"),
    awaited("picky"),
  ]);
  run.input(letter("b", "hello"));
  expect(run.state().steps.picky?.phase).toBe("failed");
  expect(signals().at(-1)).toBe(awaited("picky", "abandoned"));
});

test("a map's `receive` items take the inputs that arrive in step-id order, after the map and before the steps that sort after it [sdk.module.receive.order]", () => {
  const one = receive(post.inputs.letter);
  const run = receiving(
    defineWorkflow({
      id: "letters",
      steps: {
        zeta: map(one, { input: literal([1, 2]) }),
        alpha: one,
        zz: one,
      },
    }),
  );
  for (const id of ["a", "b", "c", "d"]) run.input(letter(id, id));
  const took = Object.entries(run.state().steps).map(([id, step]) => [
    id,
    step.inputId,
  ]);
  expect(took).toEqual([
    ["alpha", "post:a"],
    ["zeta", undefined],
    ["zeta-0", "post:b"],
    ["zeta-1", "post:c"],
    ["zz", "post:d"],
  ]);
});

test("a function's answer is recorded once and read from the log afterwards: a compute's function and a receive's `where` are not called again by the decisions that follow [sdk.function.recorded-once]", () => {
  const calls: string[] = [];
  const run = receiving(
    defineWorkflow({
      id: "letters",
      steps: {
        counted: compute(() => calls.push("compute")),
        first: receive(post.inputs.letter, {
          where: (l) => calls.push(`where ${String(l.subject)}`) > 0,
        }),
        second: receive(post.inputs.letter, { after: ["first"] }),
      },
    }),
  );
  run.input(letter("a", "one"));
  run.input(letter("b", "two"));
  expect(run.state().status.status).toBe("completed");
  expect(calls).toEqual(["compute", "where one"]);
});

test("a wasm function is a receive's `where` as an arrow would be, and its trap fails the step with code `receive-function` [sdk.wasm.fn][sdk.wasm.fails-slot]", async () => {
  const traps = await wasm(library({ functions: { boom: TRAP } }));
  const where = traps.fn<[unknown, unknown], boolean>("boom");
  const run = receiving(
    defineWorkflow({
      id: "letters",
      steps: { picky: receive(post.inputs.letter, { where }) },
    }),
  );
  run.input(letter("a", "hello"));
  const error = run.state().steps.picky?.error;
  expect(error?.code).toBe("receive-function");
  expect(error?.message).toStartWith(
    "step picky: where threw: wasm function boom: ",
  );
});

const mail = (version: number, input = InboundMessage) =>
  defineModule({
    name: "mail",
    version,
    inputs: { letter: input, card: input },
  });
const waitingOn = (module: ReturnType<typeof mail>, name: "letter" | "card") =>
  defineWorkflow({ id: "w", steps: { got: receive(module.inputs[name]) } })
    .hash;

test("a workflow's hash names the op or input a step names as `<module>@<version>/<op or input>`: it changes with the module's version and with the name, and not with the shapes the module holds [sdk.module.hash]", () => {
  expect(mail(2).inputs.letter.ref).toBe("mail@2/letter");
  const hash = waitingOn(mail(1), "letter");
  expect(waitingOn(mail(1, Failure as never), "letter")).toBe(hash);
  expect(waitingOn(mail(2), "letter")).not.toBe(hash);
  expect(waitingOn(mail(1), "card")).not.toBe(hash);
});

const box = (name: string) =>
  receive(defineModule({ name, inputs: { got: InboundMessage } }).inputs.got);

test("a workflow carries the modules of its steps in the code-unit order of the steps' ids, whatever order they are written in [sdk.workflow.running.order]", () => {
  const flow = defineWorkflow({
    id: "w",
    steps: {
      b: box("bank"),
      a9: box("ninth"),
      a: box("post"),
      a10: box("tenth"),
    },
  });
  const names = flow.modules?.map(({ name }) => name);
  expect(names).toEqual(["post", "tenth", "ninth", "bank"]);
});
