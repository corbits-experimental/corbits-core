# Every role: director

Generated from the rule records. Do not edit. Protocol 0.48.0.

## Contents

- [director.apply-decision](#directorapply-decision)
- [director.registry](#directorregistry)

## director.apply-decision

<a id="director.apply-decision"></a>
**director.apply-decision** · MUST · rows — `applyDecision(state, draft, at?)` folds a `DecisionDraft` into `state` as if it were appended next (a synthetic envelope at `head + 1`).

Why: so a director can see its own earlier decisions within one `decide` without building envelopes.

## director.registry

<a id="director.registry.resolves"></a>
**director.registry.resolves** · MUST · rows — `directorRegistry` resolves a run's ref and the hash it is under by `pickDirector` against `directors`, `previous` and, breadth first, every director they list, however deep (`reachable`), and `undefined` for any other.

Example `directors/registry.jsonl#held-by-ref`:

```json
{
  "given": {
    "directors": [{ "ref": "p", "hash": "p2" }],
    "previous": [{ "ref": "p", "hash": "p1" }],
    "asks": [{ "ref": "p" }]
  },
  "answer": ["p2"]
}
```
