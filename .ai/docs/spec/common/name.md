# Every role: name

Generated from the rule records. Do not edit. Protocol 0.47.1.

## Contents

- [Procedures](#procedures)
  - [name.word.parse](#name.word.parse)
- [name.grammar](#namegrammar)
- [name.same](#namesame)
- [name.excludes](#nameexcludes)
- [name.tree](#nametree)
- [name.exported](#nameexported)
- [name.pattern](#namepattern)
- [name.holds-name](#nameholds-name)
- [name.word](#nameword)
- [name.refusal](#namerefusal)
- [name.vectors](#namevectors)

## Procedures

| procedure                           | what it does                                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------ |
| [name.word.parse](#name.word.parse) | `parseWord(word)` reads a word as `{ kind, value, pool? }` in these steps, its reasons in their order. |

### name.word.parse

<a id="name.word.parse"></a>
**name.word.parse** · MUST · rows — `parseWord(word)` reads a word as `{ kind, value, pool? }` in these steps, its reasons in their order.

1. Split at the first `:`; none is `no-kind`.

2. Judge the kind by its grammar, else `kind`.

3. For kind `director` only, split the rest at the first `@` into ref and pool; else it is the value.

4. Judge the value's reasons, by its kind.

5. Then judge the pool, as a name.

## name.grammar

<a id="name.grammar"></a>
**name.grammar** · MUST · rows — A name is segments of `[a-z0-9-]+` joined by `/`, 1 to 100 characters, with no empty segment.

Example `names/valid.jsonl#a-single-segment`:

```json
{ "given": { "grammar": "name", "value": "weather" }, "answer": "accepted" }
```

## name.same

<a id="name.same"></a>
**name.same** · MUST · rows — Two names are the same name when their bytes are.

Example `names/matches.jsonl#names-are-compared-byte-for-byte`:

```json
{
  "given": { "grammar": "name", "pattern": "weather", "value": "Weather" },
  "answer": false
}
```

## name.excludes

<a id="name.excludes"></a>
**name.excludes** · MUST · rows — A name never holds uppercase, `_`, `.`, `*`, `:` or `@`.

Example `names/refused.jsonl#uppercase-in-a-name`:

```json
{
  "given": { "grammar": "name", "value": "Weather" },
  "answer": { "refused": { "code": "uppercase" } }
}
```

Why: no case or Unicode folding decides what a name covers, and `*`, `:` and `@` are left to patterns and access words.

## name.tree

<a id="name.tree"></a>
**name.tree** · MUST · rows — `/` groups names into a tree (`billing/refund`), which a pattern can cover.

Example `names/valid.jsonl#a-name-of-segments-which-groups-into-a-tree`:

```json
{
  "given": { "grammar": "name", "value": "plugin/coder/review" },
  "answer": "accepted"
}
```

## name.exported

<a id="name.exported"></a>
**name.exported** · MUST · types

Type: [`Name`](../../EXPORTS.md), [`isName`](../../EXPORTS.md)

## name.pattern

<a id="name.pattern.every"></a>
**name.pattern.every** · MUST · rows — `*` covers every name.

Example `names/matches.jsonl#covers-a-name`:

```json
{
  "given": { "grammar": "name", "pattern": "*", "value": "weather" },
  "answer": true
}
```

<a id="name.pattern.itself"></a>
**name.pattern.itself** · MUST · rows — A name covers itself.

Example `names/matches.jsonl#a-name-covers-itself`:

```json
{
  "given": { "grammar": "name", "pattern": "weather", "value": "weather" },
  "answer": true
}
```

<a id="name.pattern.under"></a>
**name.pattern.under** · MUST · rows — `P/*` covers every name strictly under `P` (`billing/*` covers `billing/refund` and `billing/refund/eu`, never `billing` and never `billings/x`).

Example `names/matches.jsonl#p-covers-a-name-under-p`:

```json
{
  "given": {
    "grammar": "name",
    "pattern": "plugin/*",
    "value": "plugin/coder"
  },
  "answer": true
}
```

<a id="name.pattern.nothing-else"></a>
**name.pattern.nothing-else** · MUST · rows — Nothing else is a pattern: a `*` beside other characters in a segment (`coder*`) or as a segment before the last (`plugin/*/review`) is refused.

Example `names/refused.jsonl#an-in-segment-wildcard`:

```json
{
  "given": { "grammar": "pattern", "value": "coder*" },
  "answer": { "refused": { "code": "wildcard-in-segment" } }
}
```

<a id="name.pattern.tests"></a>
**name.pattern.tests** · MUST · types

Type: [`isPattern`](../../EXPORTS.md), [`matchName`](../../EXPORTS.md)

<a id="name.pattern.refused-covers-nothing"></a>
**name.pattern.refused-covers-nothing** · MUST · rows — A pattern or a name that is refused covers and is covered by nothing.

Example `names/matches.jsonl#a-refused-name-is-covered-by-nothing-not-even`:

```json
{
  "given": { "grammar": "name", "pattern": "*", "value": "Weather" },
  "answer": false
}
```

<a id="name.pattern.granted-only"></a>
**name.pattern.granted-only** · MUST · unchecked — Patterns appear only where something is granted (an access rule).

## name.holds-name

<a id="name.holds-name"></a>
**name.holds-name** · MUST · rows — A ref, a claim and a log field always hold a name.

Example `parse/refused.jsonl#a-directorref-holding-a-colon`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 1,
    "id": "e1",
    "at": "2026-11-24T10:00:00.000Z",
    "actor": { "executorId": "hub", "lease": 1 },
    "kind": "run.started",
    "data": {
      "directorRef": "agent:weather",
      "trigger": { "type": "manual", "payload": null }
    }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

## name.word

<a id="name.word.kind"></a>
**name.word.kind** · MUST · rows — The kind of an access word is `[a-z][a-z0-9-]{0,31}`.

Example `names/words.jsonl#a-kind-of-32-characters`:

```json
{
  "given": "k0000000000000000000000000000000:v",
  "answer": { "kind": "k0000000000000000000000000000000", "value": "v" }
}
```

<a id="name.word.kinds"></a>
**name.word.kinds** · MUST · rows — The kinds the protocol words are:

| kind       | value                                                           | a pattern of it                                               |
| ---------- | --------------------------------------------------------------- | ------------------------------------------------------------- |
| `agent`    | the asking agent's id, a name                                   | `agent:` and a name pattern                                   |
| `workflow` | the asking workflow's id, a name                                | `workflow:` and a name pattern                                |
| `director` | a director's ref, and its pool after `@` (`director:x@lab`)     | `director:` and a name pattern, then `@` and one for the pool |
| `run`      | a run id                                                        | `run:*` or the word                                           |
| any other  | the caller's own, such as `tool:<tool name>`: not empty, no `*` | `<kind>:*` or the word                                        |

Example `names/matches.jsonl#a-kind-s-covers-its-words`:

```json
{
  "given": {
    "grammar": "word",
    "pattern": "agent:*",
    "value": "agent:weather"
  },
  "answer": true
}
```

<a id="name.word.pattern"></a>
**name.word.pattern** · MUST · rows — A word pattern is `*` (every word) or a pattern of one of the kinds of [name.word.kinds](#name.word.kinds).

Example `names/matches.jsonl#covers-any-word`:

```json
{
  "given": { "grammar": "word", "pattern": "*", "value": "agent:weather" },
  "answer": true
}
```

<a id="name.word.pattern.pool"></a>
**name.word.pattern.pool** · MUST · rows — A director word pattern without `@` covers only words without one, `@*` every pool and `@lab/*` the pools under `lab`.

Example `names/matches.jsonl#a-pattern-without-covers-no-pooled-word`:

```json
{
  "given": {
    "grammar": "word",
    "pattern": "director:weather",
    "value": "director:weather@lab"
  },
  "answer": false
}
```

<a id="name.word.pattern-refusal"></a>
**name.word.pattern-refusal** · MUST · types

Type: [`wordPatternRefusal`](../../EXPORTS.md), [`matchWord`](../../EXPORTS.md)

<a id="name.word.malformed-uncovered"></a>
**name.word.malformed-uncovered** · MUST · rows — A request whose word is malformed is covered by no pattern.

Example `names/matches.jsonl#a-malformed-word-is-covered-by-no-pattern-not-even`:

```json
{
  "given": { "grammar": "word", "pattern": "*", "value": "weather" },
  "answer": false
}
```

## name.refusal

<a id="name.refusal.shape"></a>
**name.refusal.shape** · MUST · types

Type: [`NameRefusal`](../../EXPORTS.md), [`NameReason`](../../EXPORTS.md), [`nameRefusal`](../../EXPORTS.md), [`patternRefusal`](../../EXPORTS.md), [`wordPatternRefusal`](../../EXPORTS.md), [`parseWord`](../../EXPORTS.md)

<a id="name.refusal.name"></a>
**name.refusal.name** · MUST · rows — The first case that applies answers.

| #   | key             | when                                              | answer          | example                                        |
| --- | --------------- | ------------------------------------------------- | --------------- | ---------------------------------------------- |
| 1   | `empty`         | a name that is empty                              | `empty`         | `names/refused.jsonl#an-empty-name`            |
| 2   | `empty-segment` | a name with a leading, trailing or doubled `/`    | `empty-segment` | `names/refused.jsonl#a-doubled`                |
| 3   | `wildcard`      | a name holding a `*`                              | `wildcard`      | `names/refused.jsonl#a-in-a-name-2`            |
| 4   | `uppercase`     | a name holding an `[A-Z]`                         | `uppercase`     | `names/refused.jsonl#uppercase-in-a-name`      |
| 5   | `character`     | a name holding anything else outside `[a-z0-9-/]` | `character`     | `names/refused.jsonl#an-in-a-name`             |
| 6   | `too-long`      | a name of over 100 characters                     | `too-long`      | `names/refused.jsonl#a-name-of-101-characters` |

Example `names/refused.jsonl#an-empty-name`:

```json
{
  "given": { "grammar": "name", "value": "" },
  "answer": { "refused": { "code": "empty" } }
}
```

<a id="name.refusal.length-last"></a>
**name.refusal.length-last** · MUST · rows — `too-long` is measured last, on a string already wholly in `[a-z0-9-/]`, where characters, bytes and UTF-16 units agree.

Example `names/refused.jsonl#an-empty-segment-before-length`:

```json
{
  "given": {
    "grammar": "name",
    "value": "/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  },
  "answer": { "refused": { "code": "empty-segment" } }
}
```

Why: length is measured on a string already wholly in `[a-z0-9-/]`, where characters, bytes and UTF-16 units agree.

<a id="name.refusal.schema-verdict"></a>
**name.refusal.schema-verdict** · MUST · ts — The `Name` schema gives a verdict, only `nameRefusal` a reason.

<a id="name.refusal.pattern"></a>
**name.refusal.pattern** · MUST · rows — The first case that applies answers.

| #   | key                   | when                                                                               | answer                | example                                                  |
| --- | --------------------- | ---------------------------------------------------------------------------------- | --------------------- | -------------------------------------------------------- |
| 1   | `wildcard-in-segment` | a pattern with a `*` beside other characters in its segment                        | `wildcard-in-segment` | `names/refused.jsonl#an-in-segment-wildcard`             |
| 2   | `wildcard-not-last`   | a pattern with a `*` segment before the last                                       | `wildcard-not-last`   | `names/refused.jsonl#a-wildcard-segment-before-the-last` |
| 3   | `prefix`              | what is before a pattern's `/*`, judged as a name, `empty-segment` when nothing is | a name's reason       | `names/refused.jsonl#a-wildcard-under-nothing`           |

Example `names/refused.jsonl#an-empty-pattern`:

```json
{
  "given": { "grammar": "pattern", "value": "" },
  "answer": { "refused": { "code": "empty" } }
}
```

<a id="name.refusal.word"></a>
**name.refusal.word** · MUST · rows — The first case that applies answers.

| #   | key       | when                                                                                                                                                                                                                                                                    | answer             | example                                                          |
| --- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ---------------------------------------------------------------- |
| 1   | `no-kind` | a word or a word pattern with no `:`                                                                                                                                                                                                                                    | `no-kind`          | `names/refused.jsonl#a-word-pattern-with-no-kind`                |
| 2   | `kind`    | a word or a word pattern whose kind is not by its grammar                                                                                                                                                                                                               | `kind`             | `names/refused.jsonl#a-wildcard-kind`                            |
| 3   | `value`   | then a word's or a word pattern's value, and a director's pool, by its kind: a name's (or a pattern's) reasons, or, for a value that is no name, `empty`, `wildcard` (`wildcard-in-segment` in a pattern: a `*` other than the whole value) and, for `run`, `not-an-id` | the value's reason | `names/refused.jsonl#an-in-segment-wildcard-in-an-agent-pattern` |

Example `names/refused.jsonl#a-word-pattern-with-no-kind`:

```json
{
  "given": { "grammar": "word pattern", "value": "agent" },
  "answer": { "refused": { "code": "no-kind" } }
}
```

<a id="name.refusal.reason-protocol"></a>
**name.refusal.reason-protocol** · MUST · rows — The reason is protocol: conformance compares it.

Example `names/refused.jsonl#an-empty-name`:

```json
{
  "given": { "grammar": "name", "value": "" },
  "answer": { "refused": { "code": "empty" } }
}
```

<a id="name.refusal.message-own"></a>
**name.refusal.message-own** · MUST · unchecked — `message` is each implementation's own sentence, which no vector carries.

<a id="name.refusal.message-no-secret"></a>
**name.refusal.message-no-secret** · MUST · unchecked — A refusal's message never repeats a credential or a URL's user information.

## name.vectors

<a id="name.vectors.pairs"></a>
**name.vectors.pairs** · MUST · ts — The vectors in `names/` pin every rule, a row for each pair of reasons that can apply at once.
