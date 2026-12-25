# Every role: director-version

Generated from the rule records. Do not edit. Protocol 0.49.1.

## Contents

- [director-version.hash](#director-versionhash)
- [director-version.under](#director-versionunder)
- [director-version.parked](#director-versionparked)
- [director-version.directors](#director-versiondirectors)
- [director-version.previous](#director-versionprevious)
- [director-version.claim](#director-versionclaim)

## director-version.hash

<a id="director-version.hash"></a>
**director-version.hash** · MUST · rows — A director's `hash` names its definition; the log records it on every `director.resolved`.

## director-version.under

<a id="director-version.under"></a>
**director-version.under** · MUST · rows — The hash a run is under is the latest one recorded, or, before the first, `run.started.directorHash` when the start named one (`status.directorHash`, else `status.startHash`).

## director-version.parked

<a id="director-version.parked"></a>
**director-version.parked** · MUST · rows — An open gate parks a run while its `parked` ([gate.parked](../roles/director.md#gate.parked)) holds, as `directorHash`, the hash the run is under. `wentOnHash` is the one the run last went on under. The gate's id, type and `request` say nothing of this.

Why: the run never went on under the code that does not fit its log. A gate opened under another hash is left from before. A `request` is a value, which may be spilled or erased.

## director-version.directors

<a id="director-version.directors.one-hash"></a>
**director-version.directors.one-hash** · MUST · rows — Two hashes of one ref among `directors` throw.

Example `directors/registry.jsonl#two-hashes-of-one-ref`:

```json
{
  "given": {
    "directors": [
      { "ref": "p", "hash": "p1" },
      { "ref": "p", "hash": "p2" }
    ],
    "asks": []
  },
  "answer": { "threw": true }
}
```

## director-version.previous

<a id="director-version.previous.several"></a>
**director-version.previous.several** · MAY · ts — `previous` may hold several hashes of one ref.

## director-version.claim

<a id="director-version.claim.every-worker"></a>
**director-version.claim.every-worker** · MUST · rows — Every worker serving a ref must hold an old version for the runs under it to stay on it: one that does not takes them over.
