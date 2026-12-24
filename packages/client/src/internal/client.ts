import {
  createClientTransportHttp,
  hasBytes,
  startRequest,
  withBytes,
  type BytesReader,
  type CancelRequest,
  type Director,
  type Event,
  type GateAnswer,
  type GateRef,
  type Labels,
  type NewInput,
  type OpenGate,
  type RunReport,
  type RunsPage,
  type RunState,
  type ServedDirectors,
  type ServedState,
  type Started,
  type StartOptions,
  type TransportOptions,
  type ValueRef,
  type ViewName,
} from "@corbits-experimental/core-protocol";
import {
  events,
  pages,
  settled,
  type Follow,
  type Observed,
} from "./observe.ts";
import { byteRoutes, type ByteRoutes } from "./bytes.ts";
import * as removal from "./remove-runs.ts";
import { refusal } from "./hub-error.ts";
import { run, search } from "./paths.ts";
import type { Open } from "./sse.ts";

// The hub's endpoint, and an operator token for it. The operator API is
// JSON over HTTP: an https: endpoint, or http: on loopback, unless
// `insecure`: anything else is refused when the client is
// made. `fetch` is the global one unless given: a hub in the same process
// passes its own, `hub.fetch`.
export interface HubClientOptions extends TransportOptions {
  readonly token: string;
}

// One method per operator route of the hub, and the removals by labels
// built on them.
export interface HubClient {
  // `POST /runs`; resolves the run's id, for a run to follow later or not
  // at all.
  start(directorRef: string, options?: StartOptions): Promise<string>;
  // `GET /runs`: oldest first by last append, or newest; `live` only the
  // runs not ended; `labels` only the runs carrying them.
  runs(query?: RunsQuery): Promise<RunsPage>;
  // `GET /runs/:id`: the run's report, its state as JSON.
  state(runId: string): Promise<RunReport<ServedState>>;
  // The run's report once it has ended or waits on something only a caller
  // can send (an answer, a module's input, a signal, a message), as
  // `operator.run` of `@corbits-experimental/core`'s runtime resolves it; it
  // follows the stream until then.
  run(
    runId: string,
    options?: { signal?: AbortSignal },
  ): Promise<RunReport<ServedState>>;
  // `start` and then `run`, for a director, or `{ ref }` naming one: the
  // report carries the new `runId`.
  run(
    director: Pick<Director, "ref">,
    options?: StartOptions & { signal?: AbortSignal },
  ): Promise<RunReport<ServedState>>;
  // `GET /runs/:id/:view`.
  view<V extends ViewName>(runId: string, view: V): Promise<RunState[V]>;
  // `GET /runs/:id/events`: whole, or with `stored` as the log holds them,
  // which is what a chain covers.
  events(
    runId: string,
    page?: { from?: number; limit?: number; stored?: boolean },
  ): Promise<Event[]>;
  // `GET /runs/:id/stream`: the run's events from `from` (default 1), live,
  // until its terminal event or `signal`. A dropped stream is opened again
  // after the last event it delivered; a 4xx is thrown.
  stream(runId: string, options?: Follow): AsyncIterable<Event>;
  // `GET /feed`: a page of rows for every run that changed since `after`,
  // or since the last page, for as long as it is followed.
  feed(options?: FeedQuery): AsyncIterable<RunsPage>;
  // `GET /gates`: across every live run, or `runId`'s tree.
  gates(query?: { runId?: string; labels?: Labels }): Promise<OpenGate[]>;
  // `POST /runs/:id/gates/:gateId/answer`; refused when `gate` is
  // undefined. The hub records its token's holder as `principal`.
  answer(gate: GateRef | undefined, answer: GateAnswer): Promise<void>;
  // `POST /runs/:id/inputs` with a chat message, under an id minted for
  // this call.
  send(runId: string, content: string): Promise<void>;
  // `POST /runs/:id/inputs` with any input, its `inputId` the caller's.
  push(runId: string, input: NewInput): Promise<void>;
  // `POST /runs/:id/cancel`. The hub records its token's holder as `principal`.
  cancel(runId: string, cancel: CancelRequest): Promise<void>;
  // `POST /runs/:id/erase`: an ended run's content goes, its log stays;
  // given `values`, only theirs, each by its position or bytes by their
  // blob (`[{ blob }]`), of a run that need not have ended but whose state
  // no longer holds them; given `{ unnamed: true }`, every blob its log and
  // queued inputs do not name.
  erase(
    runId: string,
    values?: readonly ValueRef[] | { readonly unnamed: true },
  ): Promise<void>;
  // `DELETE /runs/:id`: an ended run goes, its content and its log; an id
  // with no log, what was put or queued under it.
  delete(runId: string): Promise<void>;
  // `POST /work/directors`: which executors this hub process heard claim,
  // what they serve and in which pools, and why claims were refused.
  directors(): Promise<ServedDirectors>;
  // `GET /runs/:id/blobs/:blob`: the bytes a value of the run names, or a
  // range of them. Bytes a start, answer or input hands over with
  // `bytes(source, mediaType)` are put with `PUT /runs/:id/blobs` first.
  bytes(runId: string): BytesReader;
  // Erases every run carrying `labels` (`{ "run.root": runId }` a lineage),
  // a live one once `cancel` ends it; `values-inline` ones `deleteRuns` takes.
  eraseRuns(query: removal.RemoveRunsQuery): Promise<removal.ErasedRuns>;
  // Deletes every run carrying `labels`, its log and content, alike.
  deleteRuns(query: removal.RemoveRunsQuery): Promise<removal.DeletedRuns>;
}

export interface RunsQuery {
  readonly cursor?: string;
  readonly limit?: number;
  readonly order?: "oldest" | "newest";
  readonly live?: boolean;
  readonly erased?: boolean;
  readonly labels?: Labels;
}

export interface FeedQuery {
  readonly after?: string;
  readonly labels?: Labels;
  readonly signal?: AbortSignal;
}

type Call = (
  method: "GET" | "POST" | "DELETE",
  path: string,
  body?: unknown,
  init?: { signal?: AbortSignal; lastId?: string },
) => Promise<Response>;

async function started(
  call: Call,
  routes: ByteRoutes,
  directorRef: string,
  start: StartOptions,
): Promise<string> {
  const req = startRequest(directorRef, start);
  // Its trigger's bytes go to the run before it starts, under the id it
  // will have.
  const runId = req.runId ?? crypto.randomUUID();
  const ready = hasBytes(req)
    ? { ...(await withBytes(req, routes.put(runId))), runId }
    : req;
  const response = await call("POST", "/runs", ready);
  return ((await response.json()) as Started).runId;
}

function caller(options: HubClientOptions): Call {
  const { base, fetch: send } = createClientTransportHttp(options);
  return async (method, path, body, { signal, lastId } = {}) => {
    const response = await send(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${options.token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(lastId === undefined ? {} : { "last-event-id": lastId }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) throw await refusal(response);
    return response;
  };
}

// What the client follows, over `call`: a stream starts at `from`, or at
// `after` for the feed; a reconnect resumes after the last id it saw.
function followers(call: Call): {
  observed: Observed;
  feed: (query: FeedQuery) => AsyncIterable<RunsPage>;
} {
  const opener =
    (path: (lastId: string | undefined) => string): Open =>
    (lastId, signal) =>
      call("GET", path(lastId), undefined, {
        ...(signal ? { signal } : {}),
        ...(lastId === undefined ? {} : { lastId }),
      });
  const observed: Observed = {
    state: async (runId) =>
      (await (await call("GET", run(runId))).json()) as RunReport<ServedState>,
    open: (runId, from) =>
      opener(
        (lastId) => `${run(runId)}/stream${search(lastId ? {} : { from })}`,
      ),
  };
  const feed = ({ after, labels, signal }: FeedQuery) =>
    pages(
      opener(
        (lastId) => `/feed${search(lastId ? { labels } : { after, labels })}`,
      ),
      signal,
    );
  return { observed, feed };
}

// Drives a run to where it settles, starting it first when given a director.
function runner(
  call: Call,
  routes: ByteRoutes,
  observed: Observed,
): HubClient["run"] {
  return async (
    target: string | Pick<Director, "ref">,
    given: StartOptions & { signal?: AbortSignal } = {},
  ) => {
    const runId =
      typeof target === "string"
        ? target
        : await started(call, routes, target.ref, given);
    return settled(observed, runId, given.signal);
  };
}

// What a client sends a run: inputs and answers, each value's bytes put
// into the run before the value names them.
function senders(
  call: Call,
  routes: ByteRoutes,
): Pick<HubClient, "push" | "send" | "answer"> {
  const post = async (path: string, body: unknown): Promise<void> => {
    await call("POST", path, body);
  };
  const put = <T>(runId: string, value: T): Promise<T> =>
    withBytes(value, routes.put(runId));
  const push = async (runId: string, input: NewInput): Promise<void> =>
    post(`${run(runId)}/inputs`, await put(runId, input));
  return {
    answer: async (gate, answer) => {
      if (gate === undefined) throw new Error("no open gate to answer");
      const gateId = encodeURIComponent(gate.gateId);
      const given = await put(gate.runId, answer);
      await post(`${run(gate.runId)}/gates/${gateId}/answer`, given);
    },
    send: (runId, content) =>
      push(runId, {
        kind: "input.message",
        data: { inputId: crypto.randomUUID(), message: { content } },
      }),
    push,
  };
}

export function createHubClient(options: HubClientOptions): HubClient {
  const call = caller(options);
  const routes = byteRoutes(options);
  const get = async <T>(path: string): Promise<T> =>
    (await (await call("GET", path)).json()) as T;
  const { observed, feed } = followers(call);
  const client: HubClient = {
    start: (directorRef, start = {}) =>
      started(call, routes, directorRef, start),
    runs: (query = {}) => get(`/runs${search({ ...query })}`),
    state: observed.state,
    run: runner(call, routes, observed),
    view: (runId, view) => get(`${run(runId)}/${view}`),
    events: (runId, { stored, ...page } = {}) =>
      get(
        `${run(runId)}/events${search({ ...page, stored: stored || undefined })}`,
      ),
    stream: (runId, follow = {}) => events(observed, runId, follow),
    feed: (query = {}) => feed(query),
    gates: (query = {}) => get(`/gates${search(query)}`),
    ...senders(call, routes),
    cancel: async (runId, cancel) => {
      await call("POST", `${run(runId)}/cancel`, cancel);
    },
    erase: async (runId, values) => {
      const body =
        values === undefined || "unnamed" in values ? values : { values };
      await call("POST", `${run(runId)}/erase`, body);
    },
    delete: async (runId) => {
      await call("DELETE", run(runId));
    },
    directors: async () =>
      (await (await call("POST", "/work/directors")).json()) as ServedDirectors,
    bytes: routes.reader,
    eraseRuns: (query) => removal.eraseRuns(client, query),
    deleteRuns: (query) => removal.deleteRuns(client, query),
  };
  return client;
}
