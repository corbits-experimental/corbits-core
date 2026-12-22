# Conformance

Generated from the rule records. Do not edit. Protocol 0.48.0.

## Contents

- [The corpus](#the-corpus)
- [Running the rows without bun](#running-the-rows-without-bun)
- [The matching rule](#the-matching-rule)
- [A testee over stdio](#a-testee-over-stdio)
- [The runners](#the-runners)
- [Portable share](#portable-share)
- [Unchecked rules](#unchecked-rules)

## The corpus

Everything starts at `packages/protocol/src/conformance/manifest.json`. It names every data file, its family, the JSON Schemas each row (or the whole file) satisfies, and for a row file the `subject` it runs and its `matching`. A row is `{ id, name, rules, requires?, given, answer }`; a stepped row has `steps` in place of `answer`. `rules` cites rule ids, a case as `id#key`.

| family     | files | what it holds                                                             |
| ---------- | ----- | ------------------------------------------------------------------------- |
| `pure`     | 99    | rows of a pure function, `subject`: any language runs them                |
| `fixture`  | 2     | a fixture read whole                                                      |
| `stepped`  | 67    | conversations: each step a call and what it answers                       |
| `harness`  | 5     | rows that still name a world only a TypeScript test builds                |
| `golden`   | 28    | a log read whole, with the views it folds to                              |
| `states`   | 28    | a log read whole, with the run state it folds to                          |
| `table`    | 3     | a table read whole                                                        |
| `scenario` | 109   | an executor's run against a scripted world                                |
| `adapter`  | 26    | rows of an adapter's `subject`: a testee that holds the adapter runs them |

## Running the rows without bun

1. Read the manifest. Refuse a format or an `operators` version you do not know.
2. Validate every row of a file against each schema the manifest lists for it (`schemas/*.schema.json`, JSON Schema 2020-12); a row that fails is a broken corpus, never a pass.
3. For each row of a `pure` file, ask your implementation of the file's `subject` for its answer to `given`, and match it against `answer` by the matching rule below.
4. Write the report, one JSON line each: a header, one line per row (`row`, `rules`, `result` of `pass`, `fail` or `skipped`), then a summary (`schemas/report.schema.json`). A rule passes when a row citing it passed and none failed; a skipped row proves nothing.

## The matching rule

- A refusal matches by its code only, never by its message.
- An object matches key by key; under `exact` the answer holds no key the row does not, under `subset` it may.
- A plain list matches item by item; `$set` and `$subsequence` declare the other two orders.
- A one-key object whose key starts with `$` is an operator; `{ "$": name }` binds a symbolic value where first met and must equal it after.
- Time is never read: a row that needs a clock gives it in `given`.

## A testee over stdio

A runner may ask another process instead of linking an implementation: one JSON request a line on its stdin, one answer a line on its stdout, each carrying the request's `id`. `hello` answers `{ format, implementation, subjects }`; `call` with `subject` and `given` answers `{ answer }`, `{ refused: { code } }` or `{ unsupported }`. `bun packages/protocol/scripts/rows-testee.ts` is the reference's testee. [SUBJECTS.md](SUBJECTS.md) says what each subject is given and answers, and [CONVERSATIONS.md](CONVERSATIONS.md) how a testee of a port, a node or a hub is driven.

## The runners

- `bun run conformance:rows [--testee "<command>"]`: the reference runner, in process or against a testee.
- `bun run conformance:go`: a runner in Go with only its standard library (`conformance-go/`), run against the reference's testee and on its own Go subjects; it shows the corpus needs no TypeScript.
- `bun run conformance:spikes [go] [rust]`: the reference runner against the Go and Rust implementations in `spikes/`; `spikes/unsupported.json` lists what is out of their scope.

## Portable share

For each role, of its protocol `must` rules: how many a check could show, and of those how many a data row or a scenario shows, how many only an exported type states, how many TypeScript alone checks, and how many nothing does. A rule no finite check can show, in any language, is `unobservable`: it says why, and counts in no share.

Overall: portable share 100.0% (rows show 1615 of 1615 observable protocol must rules); rows cite 192 of the 251 cases of those rules by key (76.5%).

The rules still owed a row are listed in `spec/owed.txt`, which only shrinks.

| role       | observable | rows | types | ts  | unchecked | unobservable | portable share |
| ---------- | ---------- | ---- | ----- | --- | --------- | ------------ | -------------- |
| access     | 6          | 6    | 0     | 0   | 0         | 0            | 100.0%         |
| adapter    | 50         | 50   | 0     | 0   | 0         | 7            | 100.0%         |
| every role | 437        | 437  | 0     | 0   | 0         | 47           | 100.0%         |
| blobs      | 21         | 21   | 0     | 0   | 0         | 1            | 100.0%         |
| client     | 1          | 1    | 0     | 0   | 0         | 0            | 100.0%         |
| crypto     | 9          | 9    | 0     | 0   | 0         | 0            | 100.0%         |
| director   | 18         | 18   | 0     | 0   | 0         | 4            | 100.0%         |
| executor   | 158        | 158  | 0     | 0   | 0         | 1            | 100.0%         |
| hub        | 192        | 192  | 0     | 0   | 0         | 6            | 100.0%         |
| inbox      | 22         | 22   | 0     | 0   | 0         | 0            | 100.0%         |
| inference  | 11         | 11   | 0     | 0   | 0         | 1            | 100.0%         |
| integrity  | 7          | 7    | 0     | 0   | 0         | 0            | 100.0%         |
| isolation  | 9          | 9    | 0     | 0   | 0         | 0            | 100.0%         |
| lease      | 24         | 24   | 0     | 0   | 0         | 0            | 100.0%         |
| log-store  | 40         | 40   | 0     | 0   | 0         | 1            | 100.0%         |
| messaging  | 6          | 6    | 0     | 0   | 0         | 0            | 100.0%         |
| node       | 302        | 302  | 0     | 0   | 0         | 7            | 100.0%         |
| operator   | 0          | 0    | 0     | 0   | 0         | 4            | -              |
| reader     | 28         | 28   | 0     | 0   | 0         | 7            | 100.0%         |
| runner     | 94         | 94   | 0     | 0   | 0         | 12           | 100.0%         |
| sdk        | 171        | 171  | 0     | 0   | 0         | 0            | 100.0%         |
| secrets    | 4          | 4    | 0     | 0   | 0         | 0            | 100.0%         |
| tools      | 5          | 5    | 0     | 0   | 0         | 0            | 100.0%         |

## Unchecked rules

Protocol `must` rules nothing checks. `bun run spec show <id>` says why.
