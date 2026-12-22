// Port `sidecar-adapter`: an isolation adapter over a launcher, the row
// playing the sidecar process it launches. Its calls:
//
//   start, deliver, call, stop  the port's operations
//   launched    the spec the adapter launched a process for
//   heard       the next message the process read on its stdin
//   say         {message} one JSON line, or {text} a line as it is, on the
//               process's stdout
//   exit        the process exits
//   terminated  whether the adapter ended the process itself, waiting for it
//               when `wait` is given
//
// A start waits 500 ms for its hello and a stop 200 ms for an exit.

import { createIsolationFromLauncher } from "@corbits-experimental/core-adapter-kit";
import type { PortContext } from "@corbits-experimental/core-protocol";
import {
  callsTestee,
  Queue,
  within,
  type CallWorld,
  type Op,
} from "./calls.ts";

const CONTEXT: PortContext = {
  runId: "run-1",
  intentId: "intent-1",
  directorRef: "p",
  bytes: {
    open: () => Promise.reject(new Error("the run holds no bytes")),
  },
};

// The process the row plays, and what the adapter did to it.
function played() {
  const heard = new Queue<unknown>();
  const exited = Promise.withResolvers<number>();
  const ended = Promise.withResolvers<true>();
  let terminated = false;
  let stdout: ReadableStreamDefaultController<Uint8Array> | undefined;
  const process = {
    stdin: {
      write: (chunk: string) => {
        for (const line of chunk.split("\n").filter((l) => l !== "")) {
          heard.put(JSON.parse(line));
        }
      },
      flush: () => 0,
    },
    stdout: new ReadableStream<Uint8Array>({
      start: (controller) => {
        stdout = controller;
      },
    }),
    exited: exited.promise,
    terminate: () => {
      terminated = true;
      ended.resolve(true);
      exited.resolve(137);
      return Promise.resolve();
    },
  };
  return {
    process,
    heard,
    say: (line: string) =>
      stdout?.enqueue(new TextEncoder().encode(`${line}\n`)),
    exit: () => {
      exited.resolve(0);
    },
    terminated: (wait: boolean): Promise<boolean> =>
      wait
        ? within("the end of the process", ended.promise)
        : Promise.resolve(terminated),
  };
}

function adapter(): CallWorld {
  const child = played();
  const specs = new Queue<unknown>();
  const isolation = createIsolationFromLauncher({
    helloTimeoutMs: 500,
    stopGraceMs: 200,
    launch: (spec) => {
      specs.put(spec);
      return child.process;
    },
  });
  const driven =
    (op: "start" | "deliver" | "call" | "stop"): Op =>
    (asked, signal) =>
      isolation[op](asked as never, CONTEXT, signal);
  return {
    calls: {
      start: driven("start"),
      deliver: driven("deliver"),
      call: driven("call"),
      stop: driven("stop"),
      launched: () => specs.take("a launch"),
      heard: () => child.heard.take("a message"),
      say: ({ message, text }) => {
        child.say(typeof text === "string" ? text : JSON.stringify(message));
        return Promise.resolve();
      },
      exit: () => {
        child.exit();
        return Promise.resolve();
      },
      terminated: ({ wait }) => child.terminated(wait === true),
    },
    close: async () => {
      await isolation[Symbol.asyncDispose]();
    },
  };
}

export const launcherTestee = (): ReturnType<typeof callsTestee> =>
  callsTestee("the isolation adapter", adapter);
