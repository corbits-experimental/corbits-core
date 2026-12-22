# Corbits Core in C++20 (spike, outdated)

> **Outdated.** This spike implements protocol 0.44.0 and has not been brought
> up to the current one. It is not run by `bun run conformance:spikes`, and
> what it says it passes was true of the corpus at 0.44.0. For a current
> implementation in another language read `spikes/go` or `spikes/rust`.

Protocol 0.44.0 in C++20, written from the spec (`.ai/docs/GUIDE.md` and
the pages under `.ai/docs/spec/`). It is the third spike, after `spikes/rust` and
`spikes/go`, and the first meant to fit on a microcontroller: the core
builds as ESP-IDF builds C++ (no exceptions, no RTTI) and asks the OS for
nothing. It reads the language-neutral fixtures in
`packages/protocol/src/conformance/` in place, and uses the TypeScript hub
only as a black box over HTTP.

What it covers, all passing:

1. **Format.** Every golden log parses and writes back byte for byte, every
   vector of `parse/valid.jsonl` parses, and every vector of
   `parse/refused.jsonl` is refused for its stated reason
   (`tests/format_test.cpp`). A `directorRef` is a name, a `pool` too, and
   the actor's `lease` an integer of at least 1.
2. **Names.** The grammar of names (`bun scripts/spec.ts grep name`): `name_refusal`,
   `pattern_refusal`, `parse_word`, `word_pattern_refusal`, `match_name`
   and `match_word` (`core/include/intx/names.hpp`, no `<regex>`); every
   vector of `names/valid.jsonl`, `names/refused.jsonl` (by its reason),
   `names/words.jsonl` and `names/matches.jsonl` (`tests/names_test.cpp`).
3. **Reducer.** Every golden log folds to the state `states/<log>.jsonl`
   records after each event, and the `pool` of `run.started` and
   `child.spawned` reaches the status and children views
   (`tests/reducer_test.cpp`).
4. **Transitions.** `validate_transition`, its rules one row each of §6's
   table: the golden logs pass, each row of `transitions/refused.jsonl` is
   refused at its last event by its rule id and code, and each of
   `transitions/accepted.jsonl` is accepted into the whole state it answers
   (`tests/transition_test.cpp`).
5. **Executor.** All 59 files of `scenarios/` run against a runner written
   from the conformance runner's matching rule (`tests/scenario_test.cpp`); none is skipped. A
   hand-written agent (`demo/`: a model call, a tool call, a reply) runs to
   completion on the memory stores (`tests/demo_test.cpp`).
6. **Transport security.** `endpoint_refusal`
   (`core/include/intx/transport.hpp`) says where a client may send its
   credential: a grammar judged on the endpoint's string, nothing
   normalised (`127.1` and `LOCALHOST` are not endpoints), https or wss
   anywhere, http or ws on loopback, or anywhere when told `insecure`;
   every one of the 78 vectors of `transport/endpoints.jsonl`, by its
   reason (`tests/transport_test.cpp`).
7. **Interop.** A worker (`worker/`) asks the TypeScript hub's
   `work.identity` for the `executorId` to act as, claims runs with a
   closed claim body (`max`, `directors`, `format`, and `waitMs` while it
   holds no run), and drives them through the hub's log store, lease and
   inbox under an integer lease; a worker of another credential takes over
   a run after the first is killed mid-call; a worker given a plain-http
   endpoint off loopback exits before any request; a worker drives a run
   whose values the hub spilled, reading them back from the run's blobs,
   and refuses one whose blobs are gone (below); a blob larger than the
   reader's buffer is read range by range and its size stated; an idle
   worker's claims, held four times as long as its receive timeout, are
   waited out and every call stays on one connection; a call to a server
   that never answers, or stalls mid-body, fails as timed out within the
   receive timeout; and the desktop proof (`check/interop.ts`).
8. **The client's network.** `tests/http_test.cpp`, against servers on
   loopback: every wait bounded (no answer, an answer stalled mid-body, a
   connect nobody answers), a timed-out call not sent again, a held claim
   waiting past the receive timeout, two credentials' calls on one
   connection, held calls leaving a connection to the others, the hub's
   clock from its answers' `Date`, and a refused endpoint as a value.

Out of scope: modules beyond refusing their inputs, putting blobs (the
worker's client reads them, `blobs.get` a range at a time into a buffer
the caller holds and `blobs.stat`, but never puts one, so a tool's bytes
output has nowhere to go; the core itself calls no blob operation),
forks, erasure (`values.erased` parses, folds and is judged, but nothing
erases), pushing a child's end (`input.childEnded` parses, folds and is
judged, and only a node pushes one), the HTTP server side and so the door
(`hub/executor-access.jsonl` is not run: no part of this spike serves
`/ports`), `lease.holder` (no lease here answers it; the executor never
asks), TLS, real model providers. Sealing is the node's, so an executor
here sends its events bare and holds no scheme, as the protocol asks. No
scenario needs the rest. It has no CBOR codec and no WebSocket transport
, so it speaks JSON over HTTP only.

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
runs it after the two other cases.

## Spilled values

A hub spills a payload over its threshold (16 KiB unless configured; 0
spills every one) to the run's blobs, and serves the stored event: the
empty value at the payload's position and a `blobs` entry naming it
. The worker's log store and inbox read each such value
back from the run's blobs, a 4 KiB range at a time, and put it in place
before the core sees the event; the core reads no blob store. A value
still empty was not there to read (erased, or a log moved without its
blobs). An open run whose log holds one is `refused`, code
`blobs-absent`, its message naming each value as `seq <n> <path> <blob>`,
before the lease is taken and with nothing written; a pulled input that
holds one refuses the run the same way, left unacked. An ended run decides
nothing and reads as it is. It refuses on any absent value the log holds,
where the TypeScript executor refuses only on one the run's state still
needs (`heldAbsent`), so a run whose erased value nothing needs any more
is refused here and driven there. An input becomes an event from its kind
and data alone, inline, and the hub spills it again.
`check/interop.ts` drives a run against a hub that spills everything, then
serves the same log from a hub without its blobs: the worker reports
`refused ... seq 1 /trigger/payload sha256-...` and the log stays at its
`run.started`.

## The worker

```sh
HUB_TOKEN=... build/dev/worker/intx_worker --hub URL [--serves REF]... [--max N] [--wait MS] [--poll MS]
                                           [--lease-ttl MS] [--runs N] [--model hang] [--insecure]
HUB_TOKEN=... build/dev/worker/intx_worker --hub URL --read-blob RUN BLOB [--buffer BYTES]
HUB_TOKEN=... build/dev/worker/intx_worker --hub URL --stat-blob RUN BLOB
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
POSIX and lwIP both have; the companion's body builds it for an ESP32.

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
cmake --preset dev && cmake --build --preset dev && ctest --preset dev    # levels 1-6, 8 and the checks
cmake --preset test && cmake --build --preset test && ctest --preset test # the same under ASan and UBSan
cmake --preset size && cmake --build --preset size                         # -Os, to measure code size
bun spikes/cpp/check/interop.ts                                            # level 7, from the repo root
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
| `core/` | the protocol: JSON, shapes, kinds, events, reducer, transitions, director commands, executor, memory stores. Device code. |
| `demo/` | the weather agent, an in-memory model and tool, a tick clock. Device code. |
| `tests/` | one executable per level, a forty-line harness, fixture reading (desktop: `<filesystem>`, `<iostream>`). |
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
nowhere). Lease renewal reads a `Ticks` port. So the caller owns the loop:
`app_main` on a device, a `select` loop or a timer on a desktop, the
scenario runner's notion of rest. No threads, no locks, no coroutines (a
coroutine frame is a hidden heap allocation, and the state machine is
small).

**Ports for everything outside.** `Clock` (the `at` of events), `Ids`,
`Ticks`, `LogStore`, `Lease`, `Inbox`, `DrivenPorts`, `Directors`: abstract
classes, since a device links one adapter each and a virtual call costs a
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
5.3 KB as JSON): the events hold about 17 KB (about 1.1 KB each, 3.2 times
their JSON), and the whole run peaks at **38 KB of heap** in 595
allocations, memory stores included.

Code size at `-Os` (Apple clang, arm64, `size` of the archives): 191 KB of
text for the core, 27 KB for the demo; the executor is 72 KB of that, the
reducer 34 KB, the endpoint rule 7 KB and the names 4 KB. Shapes and
tables are 31 KB of data, constant.

Deepest stack frames at `-Os` (`-fstack-usage`, arm64): the executor's
input check 2.4 KB, its start 2.3 KB, an outcome 2.1 KB, a decision 1.5 KB;
a decision's deepest chain (pump, take, decide, stage, validate, shape
check) comes to about 10 KB.

## On an ESP32

`esp-idf/` registers the core and the demo as a component compiled from the
sources in place and runs one weather run from `app_main` with `esp_timer`
ticks, printing the heap before and after. What a real port still needs:

- **Stack.** The run happens on the main task, which `sdkconfig.defaults`
  raises to 16 KB for the ~10 KB measured above (Xtensa frames differ from
  arm64; measure with the stack watermark).
- **Heap.** 35 KB for a 15-event run fits any ESP32's internal RAM. A long
  run grows with its log: the memory store keeps every event, and the
  reducer keeps every turn. A device should keep the log in flash (a
  `LogStore` over a partition or LittleFS) and hold events in PSRAM, or let
  the hub hold the log, as the worker does.
- **Flash.** About 200 KB of code plus libstdc++'s share; fine on 4 MB.
- **What would not fit, or needs work.** Events up to the protocol's
  256 KB each, or conversations of real models, need PSRAM. The HTTP
  client builds on lwIP's sockets as it does on POSIX's; https needs the
  dialer described under "TLS", and its sessions' buffers are why a
  device shares two connections rather than open one per credential.
  `std::to_chars` for doubles must be in the toolchain's libstdc++
  (GCC 11 and later, which ESP-IDF 5 ships).
- GCC was not available here; only Apple clang has built the core.

## Fixtures it runs

`golden/*.jsonl` (28 logs, 261 events), `states/*.jsonl`,
`parse/valid.jsonl` (126), `parse/refused.jsonl` (231),
`names/valid.jsonl` (24), `names/refused.jsonl` (48),
`names/words.jsonl` (33), `names/matches.jsonl` (39),
`transport/endpoints.jsonl` (78), `transitions/refused.jsonl` (87),
`transitions/accepted.jsonl` (16), `scenarios/*.json` (59). Not `hub/executor-access.jsonl`: there is no
door here.
