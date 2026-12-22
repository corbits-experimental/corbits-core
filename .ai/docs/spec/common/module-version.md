# Every role: module-version

Generated from the rule records. Do not edit. Protocol 0.48.0.

## Contents

- [module-version.change](#module-versionchange)
- [module-version.event-version](#module-versionevent-version)
- [module-version.reads](#module-versionreads)

## module-version.change

<a id="module-version.change"></a>
**module-version.change** · MUST · unobservable — Any change to an event, an op, an input or what the reducer makes of them is a new version.

## module-version.event-version

<a id="module-version.event-version"></a>
**module-version.event-version** · MUST · rows — Each event the reducer is given carries the `version` it was written under (the one the latest `director.resolved` before it declares).

## module-version.reads

<a id="module-version.reads.not-recorded"></a>
**module-version.reads.not-recorded** · MUST · rows — `reads` belongs to the reader and is not recorded: `ModuleRef` stays `{ name, version }`.

Example `parse/wire-shapes.jsonl#module-ref-whole`:

```json
{
  "given": {
    "shape": "ModuleRef",
    "value": { "name": "payments", "version": 1 }
  },
  "answer": "accepted"
}
```
