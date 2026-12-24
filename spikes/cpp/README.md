# Corbits Core in C++20 (spike)

Protocol 0.48.0 in C++20, written from the spec (`.ai/docs/GUIDE.md` and
the pages under `.ai/docs/spec/`). It is the third spike, after
`rust/corbits-core` and `spikes/go`, and the one meant to fit on a
microcontroller: the core builds as ESP-IDF builds C++ (no exceptions, no
RTTI) and asks the OS for nothing. It is an executor's core and a client
of a hub; it has no node. The companion demo's body (`demos/companion/body`)
runs on it, on a desktop emulator and an ESP32.

```sh
bun run conformance:spikes cpp   # from the repo root: every shared row and executor scenario
```

What it covers, all passing:

1. **The shared corpus.** `testee/` answers the protocol's rows over stdio
   (`.ai/docs/spec/CONFORMANCE.md`): formats, names, endpoints, the
   reducer, the transitions, directors' commands, blobs and spilled
   values, hydration, modules, the append verdict, refs, durable
   functions. What it does not answer is named, with why, in
   `unsupported.json` here and in `../unsupported.json`; a row skipped
   without either fails the check.
2. **The executor.** All 109 files of `scenarios/`, through the shared
   runner and natively (`tests/scenario_test.cpp`): leases renewed and
   lost, stores that answer later or not at all, modules, signals and
   aborts, spilled values read back and spilled again, erasure, children,
   recovery.
3. **The same data natively** (`tests/`): the golden logs parse, write
   back byte for byte, fold to their recorded states and pass the
   transitions.
4. **Interop** (`check/interop.ts`). A worker (`worker/`) asks the
   TypeScript hub for the `executorId` to act as, claims runs and drives
   them through the hub's log store, lease, inbox and blobs; another takes
   over a run after the first is killed mid-call; a worker given a
   plain-http endpoint off loopback exits before any request; a run whose
   every value the hub spilled is driven, and one whose blobs are gone is
   refused; a blob larger than the reader's buffer is read range by range;
   an idle worker's claims, held four times as long as its receive
   timeout, are waited out on one connection; and the desktop proof below.
5. **The client's network** (`tests/http_test.cpp`), against servers on
   loopback: every wait bounded, a timed-out call not sent again, a held
   claim waiting past the receive timeout, two credentials' calls on one
   connection, held calls leaving a connection to the others, the hub's
   clock from its answers' `Date`, and a refused endpoint as a value.

Out of scope: a node or a hub (accepting inputs, erasing, forking,
sealing, waking parents), the SDK's directors, CBOR, the WebSocket
transport (it speaks JSON over HTTP only), TLS, crypto adapters and real
model providers.

## The desktop proof

```sh
bun spikes/cpp/check/interop.ts desktop-proof   # from the repo root; builds the worker first
```

A TypeScript hub on loopback with two executor credentials: `cpp-device`,
serving `weather` and listing the pool `device`, and `ts-main`, serving
`*` and listing no pool. A TypeScript worker on `ts-main` holds a workflow
whose one step starts a named child, `{ ref: "weather" }` in pool
`device`, and a weather agent of its own. The C++ worker, on `cpp-device`,
claims the child and runs it. The script asserts the child started as
`weather` in `device`, every event after its `run.started` is
`cpp-device`'s, the workflow completed with the child's reply as its
output and every event after its own start is `ts-main`'s, and `ts-main`'s
claims were never answered with the child's run id while `cpp-device`'s
were. Tokens are random per run and never printed; the hub, the workers
and the server are stopped whatever fails. `bun spikes/cpp/check/interop.ts`
runs it after the other cases.

## Durable functions

`corbits/durable.hpp` runs a C++20 coroutine as a director. Each thing it
awaits is a step in the log, so another executor can go on where one
stopped:

```cpp
durable::Flow<durable::Value> refund(durable::Context& run, durable::Value order) {
  auto charge = co_await run.call("charge", order)
                    .retry({.attempts = 3, .backoff_ms = 1000})
                    .undo(durable::Undo::call("refund", order).output_as("charge"));
  auto answer = co_await run.race(durable::racer("person", run.gate(durable::GateType::approval, charge)),
                                  durable::racer("late", run.sleep(3600000)));
  if (answer.winner == "late") co_return Err{failure("expired", "nobody answered in an hour")};
  co_return answer.value;
}

durable::DurableDirector director({.ref = "refund", .hash = "v1", .function = refund});
```

A step that fails ends the flow that awaits it, up to the function;
`durable::caught(step)` gives a `Result` instead. The function is run from
its start at every decision, and its frames are destroyed at the end of
each, so a destructor in one runs then too. One decision costs time in
proportion to the steps the run has.

`Step::undo` says how a step is taken back when the function fails or is
stopped. The function can ask for that itself, `co_await run.undo("charge")`,
once it no longer waits for the step; the undo is made once whoever asked. A
retry's wait doubles up to `max_backoff_ms`. A call, op, prompt or child that
may have had its effect though it failed is tried again only where the step
is `.idempotent()`, which a prompt is from the start, as is an op whose module
says so. A step no log could hold fails where it is asked for, with the code
`threw`; one whose module, op or director the code does not carry with
`not-carried`, and an op whose module refuses its arguments with
`invalid-arguments`. `DirectorOptions::children`, where it is set, is every
director the function may start; where it is not, the node judges a child's
name. A step the log already holds goes on by the log, whatever the code
carries by now, so a deployment may drop a module once no function begins its
ops: what was done gives its outcome, and what is in flight is waited for. An
attempt that comes due under code that lacks what its record names
fails at once with `not-carried`, and is tried again by its `retry`.

`durable::read(events)` says where a run stands from its log alone, without
the function: its phase, the steps it waits for, and for a person to look
into, those `owed` an undo, `unanswered`, `doubted` and `unread`. The engine
and the reader tell a record that cannot be read by one test, and no record,
however malformed, ends the process. An event of the module `durable` that
lacks a field still counts for the engine as one of its kind; the reader then
says `unread` and nothing else.

`testee/durable.cpp` interprets the rows' programs with this API. The API is
typed, so an undo of another kind than `call`, `op` and `child`, an output
name that is no text and what a prompt is about, before it is a text, cannot
be handed to it: the interpreter refuses those in its place.

## Spilled values

A payload over 16 KiB leaves its event for the run's blobs: the event
stores the empty value at the payload's position and a `blobs` entry
naming it. The executor is given a `BlobStore` (`MemoryBlobStore`, or the
worker's `HttpBlobStore`), reads each such value back into its place as it
reads the log and pulls inputs, and spills what it appends. An open run
whose state still holds a value the store does not is `refused`, code
`blobs-absent`, its message naming each as `seq <n> <path> <blob>`, before
the lease is taken and with nothing written; one whose missing values
nothing needs any more, erased ones say, is driven.

A tool's bytes go the same way: a port reads them through its call's
`CallBytes`, a range at a time into its own buffer, and hands bytes back
with `CallBytes::hand`.

## The worker

```sh
HUB_TOKEN=... build/dev/worker/corbits_worker --hub URL [--serves REF]... [--max N] [--wait MS] [--poll MS]
                                           [--lease-ttl MS] [--runs N] [--model hang] [--insecure]
HUB_TOKEN=... build/dev/worker/corbits_worker --hub URL --read-blob RUN BLOB [--buffer BYTES]
HUB_TOKEN=... build/dev/worker/corbits_worker --hub URL --stat-blob RUN BLOB
```

The token is read from `HUB_TOKEN` only; the URL from `--hub` or
`HUB_URL`; `HUB_INSECURE=1` is `--insecure`. It serves the weather agent
under each `--serves` name (`weather` when none) and holds at most
`--max` runs (1). Holding none, it claims with `waitMs` of `--wait` ms
(5000): the hub holds the claim and answers once it has a run to offer,
so an idle worker sends one request per wait instead of polling. While it
drives runs and has room for more, it claims without waiting every
`--poll` ms (200): one thread drives every run, so a held claim would
stall their calls and lease renewals. A claim answered with a 4xx but 408
and 429 is a refusal and the worker exits 1; no answer, 408, 429 or a 5xx
is tried again, after `--poll` ms when the worker is idle. An endpoint
`endpoint_refusal` refuses exits 2 before any request, and so does one
whose scheme its dialer does not speak: `https`, `ws` and `wss`, since it
speaks plain http only (below, "TLS"). `--connect-timeout`,
`--send-timeout` and `--receive-timeout` (ms) bound each wait on the
network. Its ids are `cpp-<nonce>-<n>`, the nonce drawn from
`std::random_device` at start.

`--read-blob` writes a blob of a run to standard output, read in ranges of
at most `--buffer` bytes (4096) into one buffer, and says on standard error
how many ranges it took; it exits 3 when the run holds no such blob.
`--stat-blob` prints the blob's size, or `absent`.

## The client

`worker/http.*` is the HTTP binding's client, over BSD sockets, which
POSIX and lwIP both have; the companion's body builds it for an ESP32. `host.hpp` beside it is a
hosted library's steady ticks and time of day.

**Endpoints.** `Connections::open(url, rule, options)` judges the
endpoint by `endpoint_refusal` and refuses a scheme its dialer does not
speak, answering a `Failure` (code the refusal's reason, or `scheme`):
nothing in the client ends the process.

**Timeouts.** Every wait on the network is bounded (`Timeouts`, defaults
5 s to connect, 10 s for the connection to take more of a request, 10 s
for more of an answer): the socket is non-blocking, and each wait is a
`select`. A bound is on one wait, not the call, so a long answer that
keeps coming is read to its end. A call the hub may hold, a claim with
`waitMs`, waits that much longer for its first byte. A wait that runs
out fails the call as `unavailable`, like any broken connection, and
closes the connection. The one retry stays what it was: a call on a kept
connection that failed at the send or before the answer's first byte is
made once more on a new one, since the hub closed it while it idled; a
timed-out call is not, since the hub may be working on it.

**Connections.** A `Connections` is the connections to one hub, shared by
the `Hub`s of every credential that calls it there (a
connection carries any number of calls, under any credentials). A call
borrows one for its length, an open one first so calls in turn stay on
one, and waits when none is free; any thread may call. A held call (a
claim that waits, a chunked put) keeps its connection for as long as it
lasts, so held calls take at most all but one, and the other calls always
have one. A client that holds n calls at once needs n + 1 connections
(`ConnectionOptions::size`, 2 by default). The companion's body holds at
most one: the recording it puts while the person speaks; it claims
without waiting, since the one thread that claims also moves its runs. So
it needs two: one the put keeps, one its link thread's calls (claims,
renewals, appends, reads, inputs) and the speaker's range reads take in
turn.

**Ids and the hub's clock.** An id is unique by a nonce the host draws at
boot from its random number generator, plus a count (`CountingIds`), and
never by the clock: a device with no clock set starts every boot at the
same time, and would mint the ids of its last boot again, which the hub
refuses as duplicates. Events still carry a time: `hub_time_ms()` is the
hub's clock as its latest answer's `Date` gave it, to the second, so a
device that cannot reach NTP sets its clock from the hub it already
talks to (`TickClock`'s epoch, its first answer's time less the ticks
then).

**TLS.** The bytes travel by a `Stream` a `Dialer` makes; `plain_dialer()`
dials TCP for `http`. An https dialer for ESP-IDF would: dial TCP as the
plain one does (the connect timeout applies), then run an mbedTLS
handshake over it (`esp_tls` with the socket, or mbedTLS on its own) at
TLS 1.2 or later, verifying the chain against `ca` when given (the
platform's bundle, `esp_crt_bundle_attach`, when not) and the host name;
check `pin` as the SHA-256 of the peer certificate's
SubjectPublicKeyInfo (`mbedtls_ssl_get_peer_cert`,
`mbedtls_pk_write_pubkey_der`) at every connection, a reconnect's too;
say `speaks("https")`; and in `send` and `receive` map `WANT_READ` and
`WANT_WRITE` to the same `select` on the socket, after first taking the
bytes mbedTLS already decrypted (`mbedtls_ssl_get_bytes_avail`), which no
`select` sees. `Connections::open` then admits `https`, and the rule's
`ca` and `pin` go to the dialer. A session holds mbedTLS's record buffers
for its life, 16 KiB in and 4 KiB out by ESP-IDF's defaults
(`CONFIG_MBEDTLS_SSL_IN_CONTENT_LEN`, `..._OUT_CONTENT_LEN`), plus the
handshake's peak; the incoming buffer cannot shrink unless the hub
negotiates a smaller record, which Bun does not. Not measured here: no
ESP-IDF toolchain on this machine.

## Build and test

Needs CMake 3.20, Ninja and a C++20 compiler; nothing else.

```sh
cmake --preset dev && cmake --build --preset dev && ctest --preset dev    # the native tests and the checks
cmake --preset test && cmake --build --preset test && ctest --preset test # the same under ASan and UBSan
cmake --preset size && cmake --build --preset size                         # -Os, to measure code size
bun spikes/cpp/check/interop.ts                                            # interop, from the repo root
build/dev/tests/scenario_test ../../packages/protocol/src/conformance run-to-its-end   # one scenario
```

`clang-format` (`.clang-format`) formats every source. `check/` holds the
portability checks ctest runs: every `#include` in `core/` and `demo/` is
on an allowed list (no `<iostream>`, `<filesystem>`, `<thread>`,
`<regex>`, `<locale>`, `<chrono>`, `<ctime>`, `<cstdio>`), and every public
header compiles alone under the device's flags.

## Layout

| Part | What |
| --- | --- |
| `core/` | the protocol: JSON, shapes, kinds, events, reducer, transitions, modules, blobs, directors, durable functions, executor, memory stores, a tick clock. Device code. |
| `demo/` | the weather agent, an in-memory model and tool. Device code. |
| `testee/` | the shared runner's testee: subjects, scenarios and the matching rule (desktop). |
| `tests/` | one executable per part, a forty-line harness, fixture reading (desktop: `<filesystem>`, `<iostream>`). |
| `worker/` | the HTTP binding's client over BSD sockets (POSIX or lwIP), plain http, and a claiming worker (desktop). |
| `check/` | the include check, the headers-alone build, the interop script. |
| `esp-idf/` | an ESP-IDF project running the demo on a device. **Not built here**: no ESP-IDF toolchain on the machine it was written on. |

## Design

**Errors are values.** `Result<T, E>` (a `std::variant` with checked
access) and `Failure` (the protocol's own error shape) everywhere; a store
answers `AppendError`, a driven port answers or throws `PortThrew`, a
director returns `Thrown` rather than throwing. Nothing in the core can
throw, so `-fno-exceptions` loses nothing.

**Single-threaded, pumped.** `Executor::pump()` advances every run it holds
as far as it can without waiting, and says whether anything moved. Stores
are synchronous ports (an ESP32's are memory or flash, and the worker's
HTTP calls block); driven ports are asynchronous: `call` hands over a
`Reply`, which may be called at once or later, and only queues the answer
(it holds a `weak_ptr` to the queue, so a reply to a stopped executor goes
nowhere). A store that cannot answer yet may say `pending` and is asked
again on a later pump. An aborted call still answers, since the run waits
for it before it ends. Lease renewal reads a `Ticks` port. So the caller owns the loop:
`app_main` on a device, a `select` loop or a timer on a desktop, the
scenario runner's notion of rest. No threads, no locks, and no coroutines
in the executor (a coroutine frame is a hidden heap allocation, and the
state machine is small); a durable function is one, since its author has
to write waits as plain code.

**Ports for everything outside.** `Clock` (the `at` of events), `Ids`,
`Ticks`, `LogStore`, `Lease`, `Inbox`, `BlobStore`, `DrivenPorts`,
`ModuleAdapter`, `Resolver`: abstract classes, since a device links one adapter each and a virtual call costs a
pointer. Few templates need a concept; `Err`'s constructor states its one
requirement with `requires`.

**Tables as data.** The kind table, PORT_OPS and the transition rules are
`constexpr` arrays with one row per row of the spec, `static_assert`ed in
order; payload shapes are `constexpr` data checked by one validator, which
also words the issues the fixtures expect.

**JSON.** Its own reader and writer. A document is the text plus a flat
tape of tokens, parsed in place: strings without escapes are views into the
text, numbers are kept as their spelling and read with `from_chars`. A
`json::Shared` (a shared pointer to the document plus a token index) is how
a payload travels: an event's `data`, a conversation's turns, an
outcome's output are all views into the document the event came in, never
copies. Numbers are written as `JSON.stringify` writes doubles; duplicate
keys and nesting past 64, the bound the protocol sets, are refused.

## Memory

What allocates, per event: the event's text (one `std::string`, moved in),
its tape (one vector, about 16 bytes a token), the shared control block.
The reducer adds map and set entries for ids, steps, timers and gates it
tracks, and keeps payloads as `Shared` views. The executor copies the
`RunState` once per decision so a refused batch rolls back, and writes each
new event once into its own string. Measured on the demo run (15 events,
5.1 KB as JSON): the events hold about 17 KB (about 1.1 KB each, 3.2 times
their JSON), and the whole run peaks at **36 KB of heap** in 591
allocations, memory stores included.

Code size at `-Os` (Apple clang, arm64, `size` of the archives): 311 KB
of text for the core without durable functions, which add 172 KB where
they are linked, and 25 KB for the demo; the executor is 99 KB of that,
the reducer 37 KB, the transitions 29 KB, the blobs 25 KB and the modules
17 KB. Shapes and tables are 40 KB of data, constant.

Largest stack frames on an ESP32 (`-fstack-usage`, xtensa GCC, `-Os`): an
input taken 2.2 KB, an outcome settled 1.7 KB, the log read 1.5 KB, the run
opened 1.2 KB, an event staged 1.1 KB. An outcome decided on (settle,
decide, add) comes to 3.5 KB before the validators and the director's own.
A `RunState` alone is 880 bytes, so batches are moved and rollback copies
are on the heap.

## On an ESP32

`esp-idf/` registers the core and the demo as a component compiled from the
sources in place and runs one weather run from `app_main` with `esp_timer`
ticks, printing the heap before and after. What a real port still needs:

- **Stack.** The run happens on the main task, which `sdkconfig.defaults`
  raises to 16 KB. The frames above leave room for a director and a port's
  HTTP call; measure your own with the stack watermark.
- **Heap.** 36 KB for a 15-event run fits any ESP32's internal RAM. A long
  run grows with its log: the memory store keeps every event, and the
  reducer keeps every turn. A device should keep the log in flash (a
  `LogStore` over a partition or LittleFS) and hold events in PSRAM, or let
  the hub hold the log, as the worker does.
- **Flash.** About 300 KB of code plus libstdc++'s share; fine on 4 MB.
- **What would not fit, or needs work.** Events up to the protocol's
  256 KB each, or conversations of real models, need PSRAM. The HTTP
  client builds on lwIP's sockets as it does on POSIX's; https needs the
  dialer described under "TLS", and its sessions' buffers are why a
  device shares two connections rather than open one per credential.
  `std::to_chars` for doubles must be in the toolchain's libstdc++
  (GCC 11 and later, which ESP-IDF 5 ships).
- **Toolchains.** Apple clang on a desktop and xtensa GCC, which compiles the
  core for an ESP32 in the companion's body, have built the core. The
  `esp-idf/` project itself has not been built.
