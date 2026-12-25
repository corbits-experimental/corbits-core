import { setTimeout as sleep } from "node:timers/promises";
import {
  envelopeHash,
  failed,
  type PortResult,
  type GrantRef,
  type PortContext,
  type SidecarId,
  type SidecarSpec,
  type ToolCall,
  type ToolResult,
} from "@corbits-experimental/core-protocol";
import { raceAbort } from "./fault.ts";
import { streamLines } from "./lines.ts";

// A launched sidecar process: its stdin and stdout
// carry the control channel.
export interface SidecarProcess {
  readonly stdin: { write(chunk: string): unknown; flush(): unknown };
  readonly stdout: ReadableStream<Uint8Array>;
  readonly exited: Promise<number>;
  // Ends the process without its cooperation, for one that ignores stop or
  // never says hello.
  terminate(): Promise<void>;
}

// Starts the process for a spec; a throw is `start-failed`.
export type LaunchSidecar = (spec: SidecarSpec) => SidecarProcess;

export interface SidecarTimes {
  // How long `start` waits for hello before it is `start-failed`.
  helloTimeoutMs: number;
  // How long `stop` waits for the process to exit before terminating it.
  stopGraceMs: number;
}

type Delivered = PortResult<{ envelopeHash: string }>;
type Called = PortResult<{ result: ToolResult }>;

const lost = (): PortResult<never> =>
  failed({
    message: "the sidecar exited",
    code: "sidecar-lost",
    retryable: true,
  });

export const unknownSidecar = (sidecarId: SidecarId): PortResult<never> =>
  failed({ message: `unknown sidecar ${sidecarId}`, code: "not-found" });

// One sidecar from launch to exit, over the control channel. Once it is
// gone, by exit or a closed pipe, every delivery and call is `sidecar-lost`.
export class Sidecar {
  readonly #process: SidecarProcess;
  readonly #options: SidecarTimes;
  readonly #hello = Promise.withResolvers<string | undefined>();
  readonly #waiters = new Map<string, ((result: Delivered) => void)[]>();
  // Calls waiting for their result, by the id this adapter gave each.
  readonly #calls = new Map<string, (result: Called) => void>();
  #alive = true;

  constructor(process: SidecarProcess, options: SidecarTimes) {
    this.#process = process;
    this.#options = options;
    void process.exited.then(this.#die, this.#die);
    void this.#read().then(this.#die, this.#die);
  }

  // The sidecar's public key, or undefined once it is clear none will come.
  async hello(signal: AbortSignal): Promise<string | undefined> {
    const timeout = AbortSignal.timeout(this.#options.helloTimeoutMs);
    const greeted = await raceAbort<string | undefined>(
      AbortSignal.any([signal, timeout]),
      this.#hello.promise.then((key) => ({ ok: true, output: key })),
    );
    return greeted.ok ? greeted.output : undefined;
  }

  async deliver(
    envelope: string,
    name: string,
    signal: AbortSignal,
  ): Promise<Delivered> {
    const hash = await envelopeHash(envelope);
    if (!this.#alive) return lost();
    const acked = Promise.withResolvers<Delivered>();
    this.#waiters.set(hash, [
      ...(this.#waiters.get(hash) ?? []),
      acked.resolve,
    ]);
    this.#send({ type: "deliver", envelope, name });
    return raceAbort(signal, acked.promise);
  }

  call(
    call: ToolCall,
    grants: readonly GrantRef[],
    context: PortContext,
    signal: AbortSignal,
  ): Promise<Called> {
    if (!this.#alive) return Promise.resolve(lost());
    const id = crypto.randomUUID();
    const answered = Promise.withResolvers<Called>();
    this.#calls.set(id, answered.resolve);
    this.#send({ type: "call", id, call, grants, context });
    return raceAbort(signal, answered.promise);
  }

  async stop(): Promise<void> {
    const exited = this.#process.exited.then(
      () => true,
      () => true,
    );
    if (this.#alive) {
      this.#send({ type: "stop" });
      // Ended with the wait, so the timer does not keep a program up that is
      // done.
      const waited = new AbortController();
      const { signal } = waited;
      const grace = sleep(this.#options.stopGraceMs, false, { signal });
      const left = await Promise.race([exited, grace.catch(() => false)]);
      waited.abort();
      if (!left) await this.#process.terminate();
    }
    await exited;
  }

  terminate(): Promise<void> {
    return this.#process.terminate();
  }

  // Anything on stdout that is not a reply is the sidecar program's own.
  async #read(): Promise<void> {
    for await (const line of streamLines(this.#process.stdout)) {
      let reply: Partial<Record<string, unknown>>;
      try {
        reply = JSON.parse(line) as typeof reply;
      } catch {
        continue;
      }
      const { type, envelopeHash: hash, message, publicKey, id } = reply;
      if (type === "hello" && typeof publicKey === "string") {
        this.#hello.resolve(publicKey);
      } else if (type === "delivered" && typeof hash === "string") {
        this.#settle(hash, { ok: true, output: { envelopeHash: hash } });
      } else if (type === "refused" && typeof hash === "string") {
        this.#settle(
          hash,
          failed({
            message: String(message),
            code: "open-failed",
            retryable: false,
          }),
        );
      } else if (type === "result" && typeof id === "string") {
        // The executor checks the result against the op's schema.
        const result = reply["result"] as ToolResult;
        this.#calls.get(id)?.({ ok: true, output: { result } });
        this.#calls.delete(id);
      }
    }
  }

  // A write to a closed pipe throws or rejects; either means a dead sidecar.
  #send(message: Record<string, unknown>): void {
    const { stdin } = this.#process;
    try {
      for (const pending of [
        stdin.write(`${JSON.stringify(message)}\n`),
        stdin.flush(),
      ]) {
        if (pending instanceof Promise) pending.catch(this.#die);
      }
    } catch {
      this.#die();
    }
  }

  #settle(hash: string, result: Delivered): void {
    for (const resolve of this.#waiters.get(hash) ?? []) resolve(result);
    this.#waiters.delete(hash);
  }

  // An arrow so it can be handed to then() as is.
  readonly #die = (): void => {
    this.#alive = false;
    this.#hello.resolve(void 0);
    for (const hash of this.#waiters.keys()) this.#settle(hash, lost());
    for (const resolve of this.#calls.values()) resolve(lost());
    this.#calls.clear();
  };
}
