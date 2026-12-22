// Port `sidecar`: a sidecar program on its own, the row playing the adapter
// that launched it. Its calls:
//
//   send         {message} one JSON line, or {text} a line as it is, on its
//                stdin
//   receive      {count?} the next messages of its stdout, a list
//   close-input  its stdin closes
//   exit         the code it exits with
//
// The program holds the tools `read`, `context` and `environment`
// (fake-sidecar-server.ts).

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { callsTestee, Queue, within, type CallWorld } from "./calls.ts";

const PROGRAM = fileURLToPath(
  new URL("fake-sidecar-server.ts", import.meta.url),
);

function launched(): CallWorld {
  const child = spawn(process.execPath, [PROGRAM], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const said = new Queue<unknown>();
  createInterface({ input: child.stdout }).on("line", (line) => {
    said.put(JSON.parse(line));
  });
  const exited = new Promise<number | null>((resolve) => {
    child.on("exit", (code) => {
      resolve(code);
    });
  });
  return {
    calls: {
      send: ({ message, text }) => {
        const line = typeof text === "string" ? text : JSON.stringify(message);
        child.stdin.write(`${line}\n`);
        return Promise.resolve();
      },
      receive: ({ count = 1 }) =>
        Promise.all(
          Array.from({ length: Number(count) }, () => said.take("a message")),
        ),
      "close-input": () => {
        child.stdin.end();
        return Promise.resolve();
      },
      exit: () => within("its exit", exited),
    },
    close: async () => {
      child.kill("SIGKILL");
      await exited;
    },
  };
}

export const sidecarTestee = (): ReturnType<typeof callsTestee> =>
  callsTestee("the sidecar", launched);
