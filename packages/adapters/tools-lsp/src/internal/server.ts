import { pathToFileURL } from "node:url";
import type { Subprocess } from "bun";
import { setTimeout as sleep } from "node:timers/promises";
import { createRpc, type Rpc } from "./rpc.ts";

export interface Diagnostic {
  range: { start: { line: number; character: number } };
  severity?: number;
  message: string;
}

export interface Document {
  path: string;
  text: string;
  languageId: string;
}

export interface LanguageServer {
  // Opens the document, waits for its publishDiagnostics, closes it.
  // null means the server published nothing within the wait.
  diagnostics(
    doc: Document,
    waitMs: number,
    signal: AbortSignal,
  ): Promise<Diagnostic[] | null>;
  // Opens the document, sends one position request about it, closes it.
  request(
    method: string,
    doc: Document,
    position: { line: number; character: number },
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<unknown>;
  shutdown(): Promise<void>;
  readonly exited: Promise<unknown>;
}

const SHUTDOWN_GRACE_MS = 1000;

interface Published {
  uri: string;
  version?: number;
  diagnostics: Diagnostic[];
}

type Listeners = Set<(published: Published) => void>;

interface Connection {
  child: Subprocess<"pipe", "pipe", "ignore">;
  rpc: Rpc;
  listeners: Listeners;
}

async function connect(
  command: readonly string[],
  root: string,
  timeoutMs: number,
): Promise<Connection> {
  const child = Bun.spawn([...command], {
    cwd: root,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
  const rpc = createRpc(child.stdout, child.stdin);
  const listeners: Listeners = new Set();
  rpc.onNotification("textDocument/publishDiagnostics", (params) => {
    for (const listener of listeners) listener(params as Published);
  });
  // One empty settings object per item asked for: every server default.
  rpc.onRequest("workspace/configuration", (params) =>
    (params as { items: unknown[] }).items.map(() => null),
  );
  const rootUri = pathToFileURL(root).href;
  const params = {
    processId: process.pid,
    rootUri,
    workspaceFolders: [{ uri: rootUri, name: root }],
    capabilities: {
      textDocument: { publishDiagnostics: { versionSupport: true } },
      workspace: { configuration: true },
    },
  };
  try {
    const unbounded = new AbortController().signal;
    await rpc.request("initialize", params, timeoutMs, unbounded);
  } catch (error) {
    child.kill("SIGKILL");
    throw error;
  }
  rpc.notify("initialized", {});
  return { child, rpc, listeners };
}

type WithDocument = <T>(
  doc: Document,
  body: (uri: string, version: number) => Promise<T>,
) => Promise<T>;

function documents(rpc: Rpc): WithDocument {
  // LSP wants versions to increase per document, across reopenings too, and
  // a fresh version per opening is what tells this opening's diagnostics
  // apart from a late publish for the previous one. A server that publishes
  // without versions cannot be told apart that way, and its first publish
  // after the opening is taken.
  const versions = new Map<string, number>();
  // One opening per document at a time: an open/close pair interleaved with
  // another would close the document under it.
  const chains = new Map<string, Promise<unknown>>();
  return <T>(
    doc: Document,
    body: (uri: string, version: number) => Promise<T>,
  ) => {
    const uri = pathToFileURL(doc.path).href;
    const run = async (): Promise<T> => {
      const version = (versions.get(uri) ?? 0) + 1;
      versions.set(uri, version);
      const { languageId, text } = doc;
      const textDocument = { uri, languageId, version, text };
      rpc.notify("textDocument/didOpen", { textDocument });
      try {
        return await body(uri, version);
      } finally {
        rpc.notify("textDocument/didClose", { textDocument: { uri } });
      }
    };
    const next = (chains.get(uri) ?? Promise.resolve()).then(run, run);
    chains.set(
      uri,
      next.catch(() => null),
    );
    return next;
  };
}

function awaitDiagnostics(
  listeners: Listeners,
  target: { uri: string; version: number },
  waitMs: number,
  signal: AbortSignal,
): Promise<Diagnostic[] | null> {
  const { promise, resolve, reject } = Promise.withResolvers<
    Diagnostic[] | null
  >();
  const finish = (): void => {
    listeners.delete(listener);
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  };
  const listener = (published: Published): void => {
    const current =
      published.version === undefined || published.version === target.version;
    if (published.uri !== target.uri || !current) return;
    finish();
    resolve(published.diagnostics);
  };
  const onAbort = (): void => {
    finish();
    reject(new Error("diagnostics aborted"));
  };
  const timer = setTimeout(() => {
    finish();
    resolve(null);
  }, waitMs);
  listeners.add(listener);
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) onAbort();
  return promise;
}

async function stop({ child, rpc }: Connection): Promise<void> {
  try {
    const unbounded = new AbortController().signal;
    await rpc.request("shutdown", null, SHUTDOWN_GRACE_MS, unbounded);
    rpc.notify("exit", null);
    // Ended with the wait, so the timer does not keep a program up that is
    // done.
    const waited = new AbortController();
    const { signal } = waited;
    const grace = sleep(SHUTDOWN_GRACE_MS, undefined, { signal });
    await Promise.race([child.exited, grace.catch(() => {})]);
    waited.abort();
  } catch {
    // A server that will not shut down cleanly is killed below.
  }
  child.kill("SIGKILL");
  await child.exited;
}

export async function startServer(
  command: readonly string[],
  root: string,
  timeoutMs: number,
): Promise<LanguageServer> {
  const connection = await connect(command, root, timeoutMs);
  const withDocument = documents(connection.rpc);
  return {
    diagnostics: (doc, waitMs, signal) =>
      withDocument(doc, (uri, version) =>
        awaitDiagnostics(
          connection.listeners,
          { uri, version },
          waitMs,
          signal,
        ),
      ),
    request: (method, doc, position, ms, signal) =>
      withDocument(doc, (uri) =>
        connection.rpc.request(
          method,
          { textDocument: { uri }, position },
          ms,
          signal,
        ),
      ),
    shutdown: () => stop(connection),
    exited: connection.child.exited,
  };
}
